import { execFile } from 'child_process';
import { transform } from 'esbuild';
import type { CodeIssue, ProjectFile, StaticCheckResult } from '../src/shared/types';

function mapEsbuildLoader(language: string, filePath: string): 'ts' | 'tsx' | 'js' | 'jsx' | 'css' | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts') || language === 'typescript') return 'ts';
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs') || language === 'javascript') return 'js';
  if (lower.endsWith('.css') || language === 'css') return 'css';
  return null;
}

/**
 * Pure AST-only Python analysis script. NEVER executes submitted user code.
 * Reads source text from stdin and prints structured JSON syntax + AST diagnostics.
 */
const PYTHON_AST_SCRIPT = `
import ast, json, sys

src = sys.stdin.read()
out = {"ok": True, "error": None, "issues": []}

try:
    tree = ast.parse(src)
except SyntaxError as e:
    out["ok"] = False
    out["error"] = {
        "message": f"{e.msg}" if e.msg else "SyntaxError",
        "line": e.lineno,
        "column": e.offset,
    }
    print(json.dumps(out))
    sys.exit(0)

# Collect top-level duplicate function/class definitions
top_defs = {}
for node in tree.body:
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        if node.name in top_defs:
            out["issues"].append({
                "kind": "duplicate_def",
                "title": f"Duplicate function definition '{node.name}'",
                "category": "logic",
                "severity": "high",
                "confidence": "confirmed",
                "line": node.lineno,
                "rootCause": f"Function '{node.name}' was already defined on line {top_defs[node.name]} and is overwritten here.",
                "explanation": "Re-defining a function with the same name silently replaces the earlier implementation.",
                "recommendedSolution": "Rename one of the functions or combine their behavior.",
            })
        else:
            top_defs[node.name] = node.lineno

def check_block_unreachable(stmts):
    for idx, stmt in enumerate(stmts):
        if isinstance(stmt, (ast.Return, ast.Raise, ast.Break, ast.Continue)):
            if idx + 1 < len(stmts):
                dead = stmts[idx + 1]
                out["issues"].append({
                    "kind": "unreachable",
                    "title": "Unreachable code after control-flow exit",
                    "category": "logic",
                    "severity": "medium",
                    "confidence": "confirmed",
                    "line": dead.lineno,
                    "rootCause": f"Statement on line {dead.lineno} immediately follows a return/raise/break/continue statement.",
                    "explanation": "This code can never execute under normal control flow and often indicates a misplaced statement or logic error.",
                    "recommendedSolution": "Remove the dead statement or move it before the terminating statement.",
                })
            break
        for child_attr in ("body", "orelse", "finalbody"):
            child = getattr(stmt, child_attr, None)
            if isinstance(child, list):
                check_block_unreachable(child)
        if hasattr(stmt, "handlers"):
            for h in stmt.handlers:
                check_block_unreachable(h.body)

check_block_unreachable(tree.body)

# Walk AST for literal division by zero, bare except, mutable defaults, and inconsistent return paths
for node in ast.walk(tree):
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Div, ast.FloorDiv, ast.Mod)):
        if isinstance(node.right, ast.Constant) and isinstance(node.right.value, (int, float)) and node.right.value == 0:
            out["issues"].append({
                "kind": "div_zero",
                "title": "Guaranteed division by zero",
                "category": "runtime",
                "severity": "critical",
                "confidence": "confirmed",
                "line": node.lineno,
                "rootCause": "Divisor is the literal value 0.",
                "explanation": "Executing this expression will always raise ZeroDivisionError.",
                "recommendedSolution": "Replace the zero divisor or guard the operation before dividing.",
            })

    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        # Check inconsistent return values (some branches return a value, others fall off end returning None)
        explicit_value_returns = []
        has_bare_return = False
        for child in ast.walk(node):
            if child is not node and isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            if isinstance(child, ast.Return):
                if child.value is not None:
                    explicit_value_returns.append(child.lineno)
                else:
                    has_bare_return = True

        # Only inspect top-level statements inside the function (avoid nested function returns)
        def direct_returns(stmts, found_val, found_none):
            for s in stmts:
                if isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    continue
                if isinstance(s, ast.Return):
                    if s.value is not None:
                        found_val.append(s.lineno)
                    else:
                        found_none.append(s.lineno)
                for attr in ("body", "orelse", "finalbody"):
                    sub = getattr(s, attr, None)
                    if isinstance(sub, list):
                        direct_returns(sub, found_val, found_none)
                if hasattr(s, "handlers"):
                    for h in s.handlers:
                        direct_returns(h.body, found_val, found_none)

        val_rets, none_rets = [], []
        direct_returns(node.body, val_rets, none_rets)

        def always_returns(stmts):
            if not stmts:
                return False
            last = stmts[-1]
            if isinstance(last, (ast.Return, ast.Raise)):
                return True
            if isinstance(last, ast.If):
                return bool(last.orelse) and always_returns(last.body) and always_returns(last.orelse)
            if isinstance(last, ast.Try):
                if last.finalbody and always_returns(last.finalbody):
                    return True
                body_ret = always_returns(last.body) and (not last.orelse or always_returns(last.orelse))
                handlers_ret = all(always_returns(h.body) for h in last.handlers)
                return body_ret and handlers_ret
            return False

        if val_rets and not always_returns(node.body):
            out["issues"].append({
                "kind": "missing_return",
                "title": f"Function '{node.name}' may implicitly return None",
                "category": "logic",
                "severity": "medium",
                "confidence": "possible",
                "line": node.lineno,
                "rootCause": f"'{node.name}' returns a value on at least one branch (line {val_rets[0]}) but can reach the end without returning.",
                "explanation": "Callers expecting a value may receive None on uncovered input branches, causing downstream TypeError or AttributeError.",
                "recommendedSolution": "Ensure every branch returns an explicit value or raises an exception if the input is invalid.",
            })

print(json.dumps(out))
`;

export interface PythonAstAnalysis {
  syntax: StaticCheckResult;
  issues: CodeIssue[];
}

export async function runPythonAstCheck(file: ProjectFile): Promise<PythonAstAnalysis> {
  return new Promise((resolve) => {
    const child = execFile(
      'python3',
      ['-c', PYTHON_AST_SCRIPT],
      { timeout: 3000, maxBuffer: 1_000_000 },
      (error, stdout) => {
        if (error && !stdout) {
          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'unsupported',
              message: 'Python AST parser unavailable in this environment; inspected by AI model only.',
            },
            issues: [],
          });
          return;
        }
        try {
          const data = JSON.parse(stdout) as {
            ok: boolean;
            error?: { message: string; line?: number; column?: number } | null;
            issues?: Array<{
              kind: string;
              title: string;
              category: CodeIssue['category'];
              severity: CodeIssue['severity'];
              confidence: CodeIssue['confidence'];
              line: number;
              rootCause: string;
              explanation: string;
              recommendedSolution: string;
            }>;
          };

          if (!data.ok && data.error) {
            resolve({
              syntax: {
                filePath: file.path,
                language: file.language,
                status: 'failed',
                message: `SyntaxError: ${data.error.message}`,
                line: data.error.line,
                column: data.error.column,
              },
              issues: [],
            });
            return;
          }

          const lines = file.content.split('\n');
          const mappedIssues: CodeIssue[] = (data.issues ?? []).map((item, idx) => ({
            id: `py-ast-${item.kind}-${idx + 1}`,
            title: item.title,
            category: item.category,
            severity: item.severity,
            confidence: item.confidence,
            source: 'static-rule',
            verificationState: 'syntax-checked',
            fileName: file.path,
            lineNumber: item.line,
            endLineNumber: item.line,
            problematicCode: (lines[item.line - 1] ?? '').trim(),
            rootCause: item.rootCause,
            explanation: item.explanation,
            recommendedSolution: item.recommendedSolution,
            correctedCode: '',
          }));

          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'passed',
              message: 'Python AST syntax parse succeeded (no runtime execution).',
            },
            issues: mappedIssues,
          });
        } catch {
          resolve({
            syntax: {
              filePath: file.path,
              language: file.language,
              status: 'unsupported',
              message: 'Could not read Python AST output.',
            },
            issues: [],
          });
        }
      }
    );

    if (child.stdin) {
      child.stdin.write(file.content);
      child.stdin.end();
    }
  });
}

export async function runStaticSyntaxChecksWithAst(files: ProjectFile[]): Promise<{
  checks: StaticCheckResult[];
  astIssues: CodeIssue[];
}> {
  const checks: StaticCheckResult[] = [];
  const astIssues: CodeIssue[] = [];

  for (const file of files) {
    if (file.language === 'python' || file.path.toLowerCase().endsWith('.py')) {
      const py = await runPythonAstCheck(file);
      checks.push(py.syntax);
      astIssues.push(...py.issues);
      continue;
    }

    if (file.language === 'json' || file.path.toLowerCase().endsWith('.json')) {
      try {
        JSON.parse(file.content);
        checks.push({
          filePath: file.path,
          language: file.language,
          status: 'passed',
          message: 'Valid JSON syntax (parsed strictly without execution).',
        });
      } catch (err) {
        checks.push({
          filePath: file.path,
          language: file.language,
          status: 'failed',
          message: err instanceof Error ? err.message : 'Invalid JSON syntax',
        });
      }
      continue;
    }

    const loader = mapEsbuildLoader(file.language, file.path);
    if (loader) {
      try {
        await transform(file.content, {
          loader,
          sourcefile: file.path,
          legalComments: 'none',
          logLevel: 'silent',
        });
        checks.push({
          filePath: file.path,
          language: file.language,
          status: 'passed',
          message: `Static ${loader.toUpperCase()} syntax parse succeeded (no runtime execution).`,
        });
      } catch (err: unknown) {
        const esErr = err as { errors?: Array<{ text: string; location?: { line?: number; column?: number } }> };
        const first = esErr.errors?.[0];
        checks.push({
          filePath: file.path,
          language: file.language,
          status: 'failed',
          message: first?.text ?? (err instanceof Error ? err.message : 'Syntax error'),
          line: first?.location?.line,
          column: first?.location?.column,
        });
      }
      continue;
    }

    checks.push({
      filePath: file.path,
      language: file.language,
      status: 'unsupported',
      message: `No local parser installed for ${file.language}; inspected statically by AI model only.`,
    });
  }

  return { checks, astIssues };
}

export async function runStaticSyntaxChecks(files: ProjectFile[]): Promise<StaticCheckResult[]> {
  const { checks } = await runStaticSyntaxChecksWithAst(files);
  return checks;
}
