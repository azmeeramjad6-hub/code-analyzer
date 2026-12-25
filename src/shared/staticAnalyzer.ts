import { redactSecrets } from './redactor.ts';
import type { CodeIssue, ProjectFile } from './types.ts';

interface StaticRule {
  id: string;
  languages: string[] | 'all';
  title: string;
  category: CodeIssue['category'];
  severity: CodeIssue['severity'];
  confidence: CodeIssue['confidence'];
  regex: RegExp;
  rootCause: string;
  explanation: string;
  recommendedSolution: string;
  skipCommentLine?: boolean;
  suggest?: (line: string) => string;
}

const STATIC_RULES: StaticRule[] = [
  {
    id: 'sql-string-interpolation',
    languages: ['javascript', 'typescript', 'python', 'php', 'java', 'csharp', 'go'],
    title: 'Potential SQL injection via string interpolation',
    category: 'security',
    severity: 'critical',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /\b(?:SELECT\s+(?:\*|[a-zA-Z_][\w.,\s*]*)\s+FROM|INSERT\s+INTO\s+\w+|UPDATE\s+\w+\s+SET|DELETE\s+FROM\s+\w+)\b[^\n;]*(?:\$\{|f["']|\+\s*[a-zA-Z_]\w*|'\s*\+\s*|\.\s*format\()/i,
    rootCause: 'Dynamic variable interpolation or concatenation inside a SQL statement string.',
    explanation:
      'Building SQL queries by interpolating user-supplied values lets an attacker alter query logic to read, modify, or delete unintended rows.',
    recommendedSolution: 'Use parameterized query placeholders ($1, ?, or named parameters) and pass values separately.',
  },
  {
    id: 'unsafe-eval',
    languages: ['javascript', 'typescript', 'python', 'php'],
    title: 'Unsafe dynamic code execution detected',
    category: 'security',
    severity: 'critical',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\b(?:eval|exec)\s*\(|new\s+Function\s*\(/,
    rootCause: 'Dynamic evaluation executes arbitrary strings as code at runtime.',
    explanation:
      'If untrusted input reaches eval(), exec(), or new Function(), attackers can run arbitrary code inside your process.',
    recommendedSolution: 'Replace dynamic evaluation with safe data parsing (JSON.parse, ast.literal_eval) or explicit dispatch maps.',
  },
  {
    id: 'xss-raw-html',
    languages: ['javascript', 'typescript', 'html'],
    title: 'Unsafe raw HTML injection sink',
    category: 'security',
    severity: 'high',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\b(?:dangerouslySetInnerHTML|innerHTML\s*=|outerHTML\s*=|document\.write\s*\()/,
    rootCause: 'Unescaped HTML content written directly into the DOM.',
    explanation:
      'Rendering untrusted strings as raw HTML enables cross-site scripting (XSS), allowing attackers to execute scripts in users’ browsers.',
    recommendedSolution: 'Use safe framework text bindings or sanitize strictly with a trusted sanitizer before rendering HTML.',
  },
  {
    id: 'shell-true',
    languages: ['python'],
    title: 'Shell command injection risk (shell=True)',
    category: 'security',
    severity: 'critical',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /\bsubprocess\.\w+\([^)]*shell\s*=\s*True/,
    rootCause: 'subprocess invoked with shell=True passes command strings through a shell interpreter.',
    explanation:
      'With shell=True, special shell metacharacters in dynamic arguments can execute unintended OS commands.',
    recommendedSolution: 'Pass the command as a list of arguments and set shell=False.',
  },
  {
    id: 'assignment-in-if',
    languages: ['javascript', 'typescript', 'java', 'c', 'cpp', 'csharp', 'php'],
    title: 'Assignment operator inside conditional expression',
    category: 'logic',
    severity: 'high',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /\bif\s*\(\s*[\w$.[\]]+\s*=\s*(?!=)[^)]+\)/,
    rootCause: 'Single "=" assigns a value instead of comparing values inside an if() condition.',
    explanation:
      'This overwrites the variable and makes the branch depend on the assigned value rather than checking equality.',
    recommendedSolution: 'Replace "=" with strict equality ("===" in JS/TS/PHP or "==" in Java/C/C++/C#).',
    suggest: (line) => line.replace(/(\bif\s*\(\s*[\w$.[\]]+)\s*=\s*(?!=)/, '$1 === '),
  },
  {
    id: 'js-loose-equality',
    languages: ['javascript', 'typescript'],
    title: 'Loose equality comparison may coerce types',
    category: 'logic',
    severity: 'medium',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /[^=!]==[^=]|[^!]!=[^=]/,
    rootCause: 'Using == or != triggers implicit JavaScript type coercion.',
    explanation:
      'Loose equality treats values like 0 == "" or null == undefined as true, which can introduce subtle logic bugs.',
    recommendedSolution: 'Use strict equality (=== or !==) unless nullish coercion is explicitly intended.',
    suggest: (line) => line.replace(/([^=!])==([^=])/g, '$1===$2').replace(/([^!])!=([^=])/g, '$1!==$2'),
  },
  {
    id: 'js-off-by-one-loop',
    languages: ['javascript', 'typescript', 'java', 'c', 'cpp', 'csharp'],
    title: 'Possible off-by-one loop boundary (<= length)',
    category: 'runtime',
    severity: 'high',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\bfor\s*\([^;]*;\s*\w+\s*<=\s*[\w.]+\.(?:length|size\(\)|Length|Count)\s*;/,
    rootCause: 'Loop condition uses <= length instead of < length on a 0-indexed collection.',
    explanation:
      'The final iteration reads index [length], which is out of bounds (undefined in JS/TS or an exception/crash in other languages).',
    recommendedSolution: 'Use strict "<" instead of "<=" when iterating from index 0.',
    suggest: (line) => line.replace(/<=\s*([\w.]+\.(?:length|size\(\)|Length|Count))/, '< $1'),
  },
  {
    id: 'python-mutable-default',
    languages: ['python'],
    title: 'Mutable default argument in function definition',
    category: 'logic',
    severity: 'high',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /^\s*(?:async\s+)?def\s+\w+\([^)]*=\s*(?:\[\]|\{\}|set\(\))/,
    rootCause: 'Python evaluates default argument objects once at function definition time.',
    explanation:
      'Every call that omits this argument shares the exact same list/dict/set instance, leaking data across calls.',
    recommendedSolution: 'Default to None and initialize a fresh list/dict/set inside the function body.',
  },
  {
    id: 'python-bare-except',
    languages: ['python'],
    title: 'Bare except clause swallows all exceptions',
    category: 'maintainability',
    severity: 'high',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /^\s*except\s*:\s*$/,
    rootCause: 'Catching without an exception type intercepts KeyboardInterrupt, SystemExit, and coding bugs.',
    explanation:
      'Silent bare except blocks hide the real cause of failures and make debugging much harder.',
    recommendedSolution: 'Catch specific exception types (e.g., except KeyError as exc:) and handle or log them properly.',
  },
  {
    id: 'empty-catch-block',
    languages: ['javascript', 'typescript', 'java', 'csharp', 'php'],
    title: 'Empty catch block silently discards errors',
    category: 'maintainability',
    severity: 'medium',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    rootCause: 'Caught exception is ignored without logging, recovery, or rethrowing.',
    explanation:
      'Silently swallowing errors hides real runtime failures and produces confusing downstream bugs.',
    recommendedSolution: 'Log context safely, return an explicit error state, or rethrow when recovery is not possible.',
  },
  {
    id: 'sql-select-star',
    languages: ['sql'],
    title: 'SELECT * may fetch unnecessary columns',
    category: 'performance',
    severity: 'informational',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\bSELECT\s+\*\s+FROM\b/i,
    rootCause: 'Selecting all columns transfers extra data and can break callers when table schemas evolve.',
    explanation:
      'Explicit column lists reduce network/memory overhead, improve index-only scan chances, and clarify data contracts.',
    recommendedSolution: 'List only the columns required by the query.',
  },
  {
    id: 'sql-non-sargable-year',
    languages: ['sql'],
    title: 'Function call on indexed date column prevents index seek',
    category: 'performance',
    severity: 'medium',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\bWHERE\b[^\n;]*\b(?:YEAR|MONTH|DATE|LOWER|UPPER)\s*\(\s*[\w.]+\s*\)\s*=/i,
    rootCause: 'Wrapping a column inside a function in WHERE prevents standard B-tree index usage.',
    explanation:
      'Databases typically have to scan every row to evaluate YEAR(created_at) = 2026 rather than jumping directly to a date range.',
    recommendedSolution: 'Rewrite as a range predicate (e.g., created_at >= \'2026-01-01\' AND created_at < \'2027-01-01\').',
  },
  {
    id: 'js-unawaited-db-hint',
    languages: ['javascript', 'typescript'],
    title: 'Async database query may be missing await',
    category: 'async',
    severity: 'high',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /=\s*(?!await\b)(?:db|pool|client|knex|prisma)\.\w+\(/,
    rootCause: 'Calling an asynchronous database method without await assigns a Promise instead of query results.',
    explanation:
      'Accessing properties like user.balance on an unresolved Promise returns undefined and causes silent logic or runtime failures.',
    recommendedSolution: 'Add await before the async database call (inside an async function) and handle rejections.',
    suggest: (line) => line.replace(/=\s*((?:db|pool|client|knex|prisma)\.\w+\()/, '= await $1'),
  },
  {
    id: 'hardcoded-credential-marker',
    languages: 'all',
    title: 'Possible hardcoded credential or API key',
    category: 'security',
    severity: 'critical',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|password|passwd|jwt[_-]?secret)\s*[:=]\s*["'][^"'\r\n]{8,}["']/i,
    rootCause: 'Credential-like value is embedded directly in source code.',
    explanation:
      'Hardcoded secrets committed to source repositories can be leaked to anyone with read access to code or build artifacts.',
    recommendedSolution: 'Load credentials from server-side environment variables or a managed secret store and rotate any exposed key.',
  },
  {
    id: 'literal-division-by-zero',
    languages: ['javascript', 'typescript', 'java', 'c', 'cpp', 'csharp', 'php', 'go', 'rust'],
    title: 'Literal division or modulo by zero',
    category: 'runtime',
    severity: 'critical',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /(?<!\/)\/(?!\/|\*)\s*0(?:\.0+)?(?![\d.xXbBoO])|%\s*0(?:\.0+)?(?![\d.])/,
    rootCause: 'Expression divides or takes modulo by the constant literal 0.',
    explanation: 'Dividing by zero yields Infinity/NaN in JavaScript or throws/panics at runtime in compiled languages.',
    recommendedSolution: 'Replace the zero divisor or guard the denominator before dividing.',
  },
  {
    id: 'unguarded-average-empty-collection',
    languages: ['python', 'javascript', 'typescript'],
    title: 'Possible division by zero on empty collection',
    category: 'runtime',
    severity: 'high',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\bsum\s*\([^)]+\)\s*\/\s*len\s*\([^)]+\)|\/\s*[\w.]+\.length\b/,
    rootCause: 'Divides by collection length without an obvious preceding empty-input guard.',
    explanation:
      'If an empty list or array is passed in, Python raises ZeroDivisionError and JavaScript/TypeScript produces NaN or Infinity.',
    recommendedSolution: 'Check whether the collection is empty first (e.g., if not items: return 0) or handle empty input explicitly.',
  },
  {
    id: 'business-logic-discount-ambiguity',
    languages: ['python', 'javascript', 'typescript', 'java', 'csharp', 'php', 'go', 'rust'],
    title: 'Ambiguous discount calculation (flat amount vs percentage)',
    category: 'logic',
    severity: 'medium',
    confidence: 'possible',
    skipCommentLine: true,
    regex: /\b(?:price|subtotal|total|amount|cost)\s*-\s*(?:discount|disc|markdown|percent(?:age)?|rate)\b/i,
    rootCause:
      'Formula subtracts discount directly as a flat currency amount without clarifying whether the parameter is a percentage (e.g., 20 for 20%) or a fixed amount.',
    explanation:
      'If discount represents a percentage (e.g., 20 on price 1000), subtracting it directly yields 980 instead of 800 (price * (1 - discount / 100)). If it represents a flat currency amount, the subtraction is intentional.',
    recommendedSolution:
      'Confirm the intended unit. Rename the parameter clearly (e.g., discount_percent vs discount_amount), document it, and use price * (1 - discount / 100) if percentage is intended.',
  },
  {
    id: 'password-weak-hash',
    languages: ['python', 'javascript', 'typescript', 'php', 'java', 'csharp', 'go', 'rust'],
    title: 'Insecure fast hash used for password storage (SHA-256 / SHA-1 / MD5)',
    category: 'security',
    severity: 'critical',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /(?:hashlib\.(?:md5|sha1|sha256)|createHash\s*\(\s*["'](?:md5|sha1|sha256)["']|\b(?:md5|sha1)\s*\()[^\n]*(?:pass|pwd|secret|cred)/i,
    rootCause: 'Fast cryptographic hashes (SHA-256, SHA-1, MD5) are vulnerable to high-speed GPU brute-force and rainbow-table attacks when used for passwords.',
    explanation:
      'Plain SHA-256/MD5/SHA-1—even with a salt—are unsuitable for password storage. Both registration hashing and login verification should use a memory-hard password KDF such as Argon2id or bcrypt with a unique per-password salt.',
    recommendedSolution:
      'Use Argon2id (argon2-cffi / argon2) or bcrypt for registration and login verification. For existing legacy hashes, verify once on login and transparently re-hash with Argon2id/bcrypt.',
  },
  {
    id: 'password-static-salt',
    languages: ['python', 'javascript', 'typescript', 'php', 'java', 'csharp', 'go'],
    title: 'Static or hardcoded salt used in hashing logic',
    category: 'security',
    severity: 'critical',
    confidence: 'confirmed',
    skipCommentLine: true,
    regex: /\b(?:salt|SALT|password_salt|STATIC_SALT)\s*=\s*(?:b?["'][^"'\r\n]+["'])/,
    rootCause: 'Reusing a static hardcoded salt makes identical passwords produce identical hashes and enables precomputed attacks.',
    explanation:
      'A password salt must be cryptographically random and unique per user/password. Libraries like Argon2id and bcrypt generate and store unique salts automatically inside the hash string.',
    recommendedSolution:
      'Remove the static salt and migrate password hashing and verification to Argon2id or bcrypt (which generate unique per-password salts automatically).',
  },
];

function isCommentLine(line: string, language: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (['python', 'bash', 'yaml'].includes(language) && trimmed.startsWith('#')) return true;
  if (language === 'sql' && trimmed.startsWith('--')) return true;
  if (['python', 'bash', 'yaml', 'sql'].includes(language)) return false;
  if (trimmed.startsWith('//') || trimmed.startsWith('/*') || /^\*(?:\s|$|\/)/.test(trimmed)) return true;
  return false;
}

function stripInlineStringLiterals(line: string): string {
  return line
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, '``');
}

function hasNearbyEmptyGuard(lines: string[], idx: number): boolean {
  const minBound = Math.max(0, idx - 20);
  let start = idx;
  for (let i = idx - 1; i >= minBound; i -= 1) {
    start = i;
    if (/^\s*(?:async\s+)?def\s+|^\s*(?:export\s+)?(?:async\s+)?function\b/.test(lines[i])) {
      break;
    }
  }
  const windowText = lines.slice(start, idx + 1).join('\n');
  return /\b(?:if\s+not\s+[A-Za-z_]\w*|len\s*\([^)]+\)\s*(?:==|!=|>|>=)\s*\d+|len\s*\([^)]+\)\s*(?:<|<=)\s*[1-9]\d*|\.length\s*(?:===|!==|>|>=)\s*\d+|\.length\s*(?:<|<=)\s*[1-9]\d*|\bor\s+1\b|try\s*:|ZeroDivisionError|if\s+[A-Za-z_]\w*\s+else)\b/i.test(
    windowText
  );
}

function hasDiscountUnitHint(lines: string[], idx: number): boolean {
  const start = Math.max(0, idx - 5);
  const end = Math.min(lines.length, idx + 2);
  const windowText = lines.slice(start, end).join('\n');
  return /\b(?:flat|fixed|currency|dollar|usd|amount|cents|coupon_amount|discount_amount)\b/i.test(windowText);
}

function runFileLevelSafetyChecks(file: ProjectFile, startCounter: number): CodeIssue[] {
  const out: CodeIssue[] = [];
  let c = startCounter;
  const content = file.content;
  const lines = content.split('\n');

  const findLine = (re: RegExp): number | null => {
    for (let i = 0; i < lines.length; i += 1) {
      if (isCommentLine(lines[i], file.language)) continue;
      if (re.test(lines[i])) return i + 1;
    }
    return null;
  };

  // 1. Weak password hashing when password variable and sha256/md5/sha1 are on adjacent lines
  if (['python', 'javascript', 'typescript', 'php', 'java', 'csharp', 'go'].includes(file.language)) {
    const hashLine = findLine(/(?:hashlib\.(?:md5|sha1|sha256)|createHash\s*\(\s*["'](?:md5|sha1|sha256)["'])/i);
    if (
      hashLine !== null &&
      /\b(?:password|passwd|pwd|hash_password|verify_password|register|login)\b/i.test(content) &&
      !/\b(?:argon2|bcrypt|scrypt|pbkdf2_hmac)\b/i.test(content)
    ) {
      c += 1;
      out.push({
        id: `static-password-kdf-${c}`,
        title: 'Weak password hashing algorithm (missing Argon2id / bcrypt)',
        category: 'security',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: hashLine,
        endLineNumber: hashLine,
        problematicCode: (lines[hashLine - 1] ?? '').trim(),
        rootCause: 'Password-related code uses a fast general-purpose hash (SHA-256/SHA-1/MD5) instead of a slow, salted password KDF.',
        explanation:
          'Fast hashes allow attackers to crack leaked password hashes rapidly. Both registration and login verification must use Argon2id or bcrypt with unique per-password salts, plus a migration path for existing legacy hashes.',
        recommendedSolution:
          'Use Argon2id (e.g., argon2-cffi PasswordHasher) or bcrypt for both hashing on registration and verifying on login. Migrate legacy hashes on successful login.',
        correctedCode: '',
      });
    }
  }

  // 2. Database connection resource cleanup check
  const dbConnectLine = findLine(
    /\b(?:sqlite3\.connect|psycopg2\.connect|mysql\.connector\.connect|pymysql\.connect|createConnection)\s*\(/
  );
  if (dbConnectLine !== null) {
    const hasSafeCleanup =
      /\bwith\s+[\w.]+\.connect\s*\(/.test(content) ||
      /\bwith\s+conn\b/.test(content) ||
      /\bfinally\s*:[\s\S]{0,200}\.close\s*\(/.test(content) ||
      /\bfinally\s*\{[\s\S]{0,200}\.(?:close|end|release)\s*\(/.test(content);
    if (!hasSafeCleanup) {
      c += 1;
      out.push({
        id: `static-db-cleanup-${c}`,
        title: 'Database connection may not be closed safely on error',
        category: 'runtime',
        severity: 'high',
        confidence: 'possible',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: dbConnectLine,
        endLineNumber: dbConnectLine,
        problematicCode: (lines[dbConnectLine - 1] ?? '').trim(),
        rootCause: 'Database connection is opened without a visible context manager (with ...) or finally block calling close().',
        explanation: 'If a query throws an exception before close() executes, the connection leaks and can exhaust database pools or locks.',
        recommendedSolution: 'Wrap the connection in a context manager (with conn:) or close it inside a try/finally block.',
        correctedCode: '',
      });
    }
  }

  // 3. Database transaction & rollback safety for mutations (e.g., stock update + order insert)
  const hasStockOrBalanceUpdate = /\bUPDATE\b[^\n;]*(?:stock|inventory|balance|quantity|credits)/i.test(content);
  const hasOrderInsert = /\bINSERT\s+INTO\b[^\n;]*(?:order|purchase|transaction|payment|invoice)/i.test(content);
  const hasDbMutation = hasStockOrBalanceUpdate || hasOrderInsert;
  if (hasDbMutation) {
    const mutationLine = findLine(/\b(?:UPDATE|INSERT\s+INTO)\b/i);
    const hasRollback = /\brollback\s*\(/i.test(content) || /\bROLLBACK\b/.test(content);
    const hasTransactionCtx =
      /\b(?:BEGIN|START\s+TRANSACTION|\.transaction\s*\(|with\s+conn\s*:|with\s+session\.begin|conn\.autocommit\s*=\s*False)\b/i.test(
        content
      );
    if (hasStockOrBalanceUpdate && hasOrderInsert && (!hasRollback || !hasTransactionCtx)) {
      c += 1;
      out.push({
        id: `static-db-transaction-${c}`,
        title: 'Missing transaction / rollback handling across stock update and order insert',
        category: 'database',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: mutationLine,
        endLineNumber: mutationLine,
        problematicCode: mutationLine ? (lines[mutationLine - 1] ?? '').trim() : '',
        rootCause: 'Multiple dependent writes (inventory/balance update and order insertion) lack explicit transaction and rollback error handling.',
        explanation:
          'If inserting the order fails after decrementing stock (or vice versa), the database is left in an inconsistent state with missing stock or phantom orders.',
        recommendedSolution:
          'Execute both writes inside one atomic transaction (BEGIN / with conn:), catch database exceptions, call rollback() on failure, and ensure the connection closes in finally.',
        correctedCode: '',
      });
    } else if (!hasRollback && /\bcommit\s*\(/.test(content)) {
      c += 1;
      out.push({
        id: `static-db-rollback-${c}`,
        title: 'Database commit without rollback / exception handling',
        category: 'database',
        severity: 'high',
        confidence: 'possible',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: mutationLine,
        endLineNumber: mutationLine,
        problematicCode: mutationLine ? (lines[mutationLine - 1] ?? '').trim() : '',
        rootCause: 'Write operation commits changes without a visible try/except (or try/catch) rollback handler.',
        explanation: 'Uncaught database errors can leave open failed transactions or partial writes.',
        recommendedSolution: 'Wrap database writes in try/except, roll back on error, and close/release connections safely.',
        correctedCode: '',
      });
    }
  }

  // 4. SQL CREATE TABLE missing integrity constraints on monetary/inventory columns
  if (/\bCREATE\s+TABLE\b/i.test(content) && /\b(?:price|stock|quantity|discount)\b/i.test(content)) {
    const createLine = findLine(/\bCREATE\s+TABLE\b/i);
    if (!/\bCHECK\s*\(/i.test(content)) {
      c += 1;
      out.push({
        id: `static-sql-check-constraint-${c}`,
        title: 'Missing CHECK constraints for price / stock / quantity / discount columns',
        category: 'database',
        severity: 'medium',
        confidence: 'recommendation',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: createLine,
        endLineNumber: createLine,
        problematicCode: createLine ? (lines[createLine - 1] ?? '').trim() : '',
        rootCause: 'Table schema defines numeric commerce fields without database-level CHECK constraints.',
        explanation: 'Without CHECK constraints, negative prices, negative stock counts, or invalid quantities/discounts can be inserted directly.',
        recommendedSolution: 'Add constraints such as CHECK (price >= 0), CHECK (stock >= 0), CHECK (quantity > 0), and appropriate discount bounds.',
        correctedCode: '',
      });
    }
  }

  // 5. Missing input validation in purchase / order functions
  const purchaseDefLine = findLine(
    /\b(?:def|function)\s+(?:create_order|place_order|purchase|buy_product|checkout|process_order|calculate_discount)\s*\([^)]*(?:qty|quantity|price|discount|user_id|product_id)/i
  );
  if (purchaseDefLine !== null) {
    const hasValidation =
      /\b(?:ValueError|TypeError|InvalidInput|throw\s+new\s+(?:Error|RangeError|TypeError)|isinstance\s*\(|Number\.isInteger|<=?\s*0|<\s*0|>\s*100)\b/.test(
        content
      );
    if (!hasValidation) {
      c += 1;
      out.push({
        id: `static-input-validation-${c}`,
        title: 'Missing input validation for order / pricing parameters',
        category: 'logic',
        severity: 'high',
        confidence: 'possible',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: purchaseDefLine,
        endLineNumber: purchaseDefLine,
        problematicCode: (lines[purchaseDefLine - 1] ?? '').trim(),
        rootCause: 'Function accepts quantity, price, discount, user_id, or product_id without explicit type or range checks.',
        explanation:
          'Negative quantities, negative prices, discounts over 100% (or > price), invalid IDs, booleans/strings, or None can corrupt calculations and database records.',
        recommendedSolution:
          'Validate positive integer quantities (reject bool in Python), non-negative finite prices, valid discount bounds, and valid positive user_id/product_id values.',
        correctedCode: '',
      });
    }
  }

  // Helper: slice approximate function body from a def/function line until next sibling definition
  const extractFunctionSlice = (startLineIdx: number, lang: string): string => {
    const startLine = lines[startLineIdx] ?? '';
    const baseIndent = startLine.match(/^(\s*)/)?.[1].length ?? 0;
    const collected: string[] = [startLine];
    for (let i = startLineIdx + 1; i < lines.length && i < startLineIdx + 120; i += 1) {
      const l = lines[i];
      const trimmed = l.trim();
      if (lang === 'python') {
        const indent = l.match(/^(\s*)/)?.[1].length ?? 0;
        if (trimmed && indent <= baseIndent && /^(?:def|async\s+def|class)\s+/.test(trimmed)) break;
      } else {
        if (trimmed && /^\s*(?:export\s+)?(?:async\s+)?function\s+/.test(l)) break;
      }
      collected.push(l);
    }
    return collected.join('\n');
  };

  const findAllLines = (re: RegExp): number[] => {
    const hits: number[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (isCommentLine(lines[i], file.language)) continue;
      if (re.test(lines[i])) hits.push(i);
    }
    return hits;
  };

  // 6. Duplicate username registration / overwriting existing account (per-function)
  const registerLines = findAllLines(
    /\b(?:def|function|async\s+function)\s+(?:register(?:_user)?|signup|sign_up|create_user|add_user|create_account)\s*\(/i
  );
  for (const regIdx of registerLines) {
    const fnBody = extractFunctionSlice(regIdx, file.language);
    const fnLineOffset = fnBody.split('\n').findIndex((l) =>
      /\b(?:users|accounts|user_db|members|registry)\s*\[\s*(?:username|user|email|account_id)\s*\]\s*=/.test(l)
    );
    const hasDuplicateCheck =
      /\b(?:in\s+(?:users|accounts|user_db|members|registry)|\.get\s*\(|\.has\s*\(|\bhasOwn\b|in\s+self\.|UNIQUE\b|IntegrityError|already\s+exists|duplicate)/i.test(
        fnBody
      );
    if (fnLineOffset !== -1 && !hasDuplicateCheck) {
      const lineNo = regIdx + fnLineOffset + 1;
      c += 1;
      out.push({
        id: `static-duplicate-user-overwrite-${c}`,
        title: 'Duplicate username registration can overwrite existing account',
        category: 'security',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: lineNo,
        endLineNumber: lineNo,
        problematicCode: (lines[lineNo - 1] ?? '').trim(),
        rootCause: 'Registration assigns directly into user map/dictionary without checking if the username already exists.',
        explanation:
          'Anyone registering with an existing username silently overwrites the existing account’s password hash, balance, or permissions — enabling full account takeover.',
        recommendedSolution:
          'Check whether the normalized username already exists before writing (and enforce a UNIQUE constraint at the database layer), rejecting duplicates with a clear error.',
        correctedCode: '',
      });
    }

    const sqlReplaceOffset = fnBody.split('\n').findIndex((l) =>
      /\bINSERT\s+OR\s+REPLACE\s+INTO\s+(?:users|accounts)\b/i.test(l)
    );
    if (sqlReplaceOffset !== -1) {
      const lineNo = regIdx + sqlReplaceOffset + 1;
      c += 1;
      out.push({
        id: `static-sql-overwrite-user-${c}`,
        title: 'INSERT OR REPLACE INTO users can overwrite existing accounts',
        category: 'security',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: lineNo,
        endLineNumber: lineNo,
        problematicCode: (lines[lineNo - 1] ?? '').trim(),
        rootCause: 'INSERT OR REPLACE deletes and replaces conflicting user rows on UNIQUE collision.',
        explanation: 'Registering an existing username or email would overwrite the victim account.',
        recommendedSolution: 'Use standard INSERT INTO with a UNIQUE constraint and handle IntegrityError / conflict errors explicitly.',
        correctedCode: '',
      });
    }
  }

  // 7. Argon2 verify() missing safe exception handling (VerifyMismatchError / VerificationError / InvalidHash)
  const argonVerifyLines = findAllLines(/\b(?:ph|hasher|password_hasher|argon2)\s*\.\s*verify\s*\(|argon2Verify\s*\(/);
  for (const avIdx of argonVerifyLines) {
    const start = Math.max(0, avIdx - 8);
    const end = Math.min(lines.length, avIdx + 12);
    const windowText = lines.slice(start, end).join('\n');
    const handlesVerifyException =
      /\b(?:VerifyMismatchError|VerificationError|InvalidHash(?:Error)?|Argon2Error|except\s+Exception|catch\s*\()/i.test(
        windowText
      );
    if (!handlesVerifyException) {
      c += 1;
      out.push({
        id: `static-argon2-exception-${c}`,
        title: 'Argon2 verification lacks safe exception handling',
        category: 'runtime',
        severity: 'high',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: avIdx + 1,
        endLineNumber: avIdx + 1,
        problematicCode: (lines[avIdx] ?? '').trim(),
        rootCause: 'argon2 PasswordHasher.verify() raises VerifyMismatchError, VerificationError, or InvalidHash on wrong passwords or malformed hashes.',
        explanation:
          'Without catching verification exceptions explicitly, wrong-password login attempts crash with unhandled exceptions or leak internal hash details.',
        recommendedSolution:
          'Wrap verify() in try/except catching VerifyMismatchError, VerificationError, and InvalidHashError, returning False or a generic authentication failure without exposing hash details.',
        correctedCode: '',
      });
    }
  }

  // 8. Sensitive credential/hash exposure in print, log, or return payload (report all matching lines)
  const exposureHits = findAllLines(
    /(?:return\s+\{[^}\n]*["']?(?:password|password_hash|hashed_password|passwordHash|api_key|apiKey|secret_key|secretKey)["']?\s*:|res\.(?:json|send)\s*\([^)\n]*(?:password|password_hash|passwordHash|hashed_password|api_key|secret_key)|(?:print|console\.log|logger\.\w+)\s*\([^)\n]*(?:password_hash|hashed_password|passwordHash|raw_password|api_key|secret_key)\b)/i
  );
  for (const expIdx of exposureHits) {
    c += 1;
    out.push({
      id: `static-sensitive-exposure-${c}`,
      title: 'Potential exposure of password, hash, or secret in output/logs',
      category: 'security',
      severity: 'high',
      confidence: 'possible',
      source: 'static-rule',
      fileName: file.path,
      lineNumber: expIdx + 1,
      endLineNumber: expIdx + 1,
      problematicCode: redactSecrets((lines[expIdx] ?? '').trim()).redactedText,
      rootCause: 'Sensitive fields such as password, password_hash, or api_key appear in a return dictionary, HTTP response, or log/print statement.',
      explanation: 'Returning or logging credentials or password hashes violates least-exposure principles and risks credential leakage.',
      recommendedSolution: 'Strip password/hash/secret fields from returned objects, HTTP responses, and logs; return only safe public user identifiers.',
      correctedCode: '',
    });
  }

  // 9. Temporary in-memory storage vs persistence misidentification
  const inMemoryStoreLine = findLine(
    /^(?:[ \t]*(?:const|let|var)\s+)?(?:users|accounts|user_db|balances|orders|ledger|sessions_db)\s*=\s*(?:\{\}|new\s+Map\s*\(\)|\[\])/
  );
  if (inMemoryStoreLine !== null) {
    const claimsPersistent =
      /(?:#|\/\/|"""|''').*\b(?:permanent(?:ly)?|persistent(?:ly)?|saved\s+to\s+disk|durable\s+storage|database\s+backed)\b/i.test(
        content
      );
    if (claimsPersistent) {
      c += 1;
      out.push({
        id: `static-temp-storage-claim-${c}`,
        title: 'In-memory dictionary/map misidentified as persistent storage',
        category: 'architecture',
        severity: 'high',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: inMemoryStoreLine,
        endLineNumber: inMemoryStoreLine,
        problematicCode: (lines[inMemoryStoreLine - 1] ?? '').trim(),
        rootCause: 'Data is stored in a process-local in-memory dictionary/object/Map, which is volatile and lost on restart.',
        explanation:
          'Comments or documentation describe this store as permanent/persistent, but an in-memory dictionary is temporary storage only.',
        recommendedSolution:
          'Document clearly that this store is temporary/in-memory, or migrate persistence to a real database (SQLite/PostgreSQL) with atomic transactions.',
        correctedCode: '',
      });
    }
  }

  // 10. Financial validation (per-function: negative/zero/non-numeric amounts, bool trap, insufficient funds)
  const financeLines = findAllLines(
    /\b(?:def|function|async\s+function)\s+(?:deposit|withdraw|transfer|pay|charge|refund|debit|credit|process_payment|update_balance|send_money)\s*\([^)]*(?:amount|amt|value|funds|balance)/i
  );
  for (const finIdx of financeLines) {
    const fnHeader = lines[finIdx] ?? '';
    const fnBody = extractFunctionSlice(finIdx, file.language);

    const hasAmountGuard =
      /\bamount\s*<=?\s*0|\bamount\s*<\s*0|amt\s*<=?\s*0|\bnot\s+isinstance\s*\(\s*amount|\bNumber\.isFinite\s*\(\s*amount|\bmath\.isfinite/i.test(
        fnBody
      );
    if (!hasAmountGuard) {
      c += 1;
      out.push({
        id: `static-finance-negative-amount-${c}`,
        title: 'Missing validation for negative, zero, or non-numeric transaction amount',
        category: 'logic',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: finIdx + 1,
        endLineNumber: finIdx + 1,
        problematicCode: fnHeader.trim(),
        rootCause: 'Financial function accepts amount without checking for <= 0, NaN/Infinity, boolean, or non-numeric types.',
        explanation:
          'Passing a negative amount into withdraw() or transfer() can invert the operation and credit an attacker’s balance instead of debiting it.',
        recommendedSolution:
          'Validate that amount is a real finite numeric value (excluding booleans in Python) strictly greater than 0 before mutating balances.',
        correctedCode: '',
      });
    } else if (
      file.language === 'python' &&
      /isinstance\s*\(\s*amount\s*,\s*\(\s*int\s*,\s*float/.test(fnBody) &&
      !/isinstance\s*\(\s*amount\s*,\s*bool\s*\)/.test(fnBody)
    ) {
      c += 1;
      out.push({
        id: `static-finance-bool-trap-${c}`,
        title: 'Boolean values accepted as numeric amount in Python',
        category: 'type',
        severity: 'medium',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: finIdx + 1,
        endLineNumber: finIdx + 1,
        problematicCode: fnHeader.trim(),
        rootCause: 'In Python, bool is a subclass of int, so isinstance(True, (int, float)) evaluates to True.',
        explanation: 'Passing True or False as a transaction amount passes isinstance(amount, (int, float)) and is treated as 1 or 0.',
        recommendedSolution: 'Explicitly reject booleans: if isinstance(amount, bool) or not isinstance(amount, (int, float, Decimal)): raise ValueError(...).',
        correctedCode: '',
      });
    }

    const isDebitOperation =
      /\b(?:def|function|async\s+function)\s+(?:withdraw|transfer|pay|charge|debit|send_money|process_payment)\s*\(/i.test(
        fnHeader
      );
    const hasInsufficientFundsCheck =
      /(?:amount\s*>\s*(?:balance|funds|available)|(?:balance|funds|available)\s*<\s*amount|(?:balance|funds)\s*-\s*amount\s*<\s*0|insufficient\s+funds)/i.test(
        fnBody
      );
    if (isDebitOperation && !hasInsufficientFundsCheck) {
      c += 1;
      out.push({
        id: `static-finance-insufficient-funds-${c}`,
        title: 'Missing insufficient-funds check before balance deduction',
        category: 'logic',
        severity: 'critical',
        confidence: 'confirmed',
        source: 'static-rule',
        fileName: file.path,
        lineNumber: finIdx + 1,
        endLineNumber: finIdx + 1,
        problematicCode: fnHeader.trim(),
        rootCause: 'Debit/withdrawal/transfer logic does not verify available balance before subtracting the transaction amount.',
        explanation: 'Users can overdraw accounts into negative balances or execute unauthorized transfers beyond available funds.',
        recommendedSolution: 'Verify amount <= balance before deducting and reject transactions with insufficient funds.',
        correctedCode: '',
      });
    }
  }

  return out;
}

export function runLocalStaticRules(files: ProjectFile[]): CodeIssue[] {
  const issues: CodeIssue[] = [];
  let counter = 0;

  for (const file of files) {
    const lines = file.content.split('\n');

    lines.forEach((rawLine, idx) => {
      const lineNum = idx + 1;
      for (const rule of STATIC_RULES) {
        if (rule.languages !== 'all' && !rule.languages.includes(file.language)) continue;
        if (rule.skipCommentLine && isCommentLine(rawLine, file.language)) continue;

        rule.regex.lastIndex = 0;
        const targetLine = rule.id === 'js-loose-equality' ? stripInlineStringLiterals(rawLine) : rawLine;
        if (!rule.regex.test(targetLine)) continue;

        // Avoid flagging explicit placeholders for hardcoded credentials rule
        if (rule.id === 'hardcoded-credential-marker') {
          const lower = rawLine.toLowerCase();
          if (
            lower.includes('process.env') ||
            lower.includes('os.environ') ||
            lower.includes('your_') ||
            lower.includes('example') ||
            lower.includes('placeholder') ||
            lower.includes('redacted')
          ) {
            continue;
          }
        }

        // Skip empty-collection warning if guarded right above or on the same line
        if (rule.id === 'unguarded-average-empty-collection' && hasNearbyEmptyGuard(lines, idx)) {
          continue;
        }

        // Skip flat-vs-percentage ambiguity if code explicitly documents flat/fixed/amount
        if (rule.id === 'business-logic-discount-ambiguity' && hasDiscountUnitHint(lines, idx)) {
          continue;
        }

        counter += 1;
        const redactedSnippet = redactSecrets(rawLine.trim()).redactedText;
        const suggested = rule.suggest ? redactSecrets(rule.suggest(rawLine.trim())).redactedText : '';

        issues.push({
          id: `static-${rule.id}-${counter}`,
          title: rule.title,
          category: rule.category,
          severity: rule.severity,
          confidence: rule.confidence,
          source: 'static-rule',
          fileName: file.path,
          lineNumber: lineNum,
          endLineNumber: lineNum,
          problematicCode: redactedSnippet,
          rootCause: rule.rootCause,
          explanation: rule.explanation,
          recommendedSolution: rule.recommendedSolution,
          correctedCode: suggested,
        });
      }
    });

    const fileLevelIssues = runFileLevelSafetyChecks(file, counter);
    counter += fileLevelIssues.length;
    issues.push(...fileLevelIssues);
  }

  return issues;
}
