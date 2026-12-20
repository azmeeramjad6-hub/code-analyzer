import type { CodeIssue, ProjectFile } from './types';

/**
 * Fast, deterministic non-cryptographic content fingerprint used solely
 * to detect if a user modified an editor file after analysis ran.
 */
export function hashContent(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function hasFileChangedSinceAnalysis(currentContent: string, baseHash?: string): boolean {
  if (!baseHash) return false;
  return hashContent(currentContent) !== baseHash;
}

const TRUNCATION_PATTERNS = [
  /^\s*(?:\/\/|#|\/\*|\*)\s*\.{3}\s*(?:rest|remaining|existing|unchanged|omitted|other|more)/im,
  /^\s*(?:\/\/|#)\s*(?:rest of (?:the )?(?:code|file)|existing code unchanged|unchanged code)\b/im,
  /^\s*\.{3}\s*$/m,
];

export interface CorrectedFileValidation {
  valid: boolean;
  warnings: string[];
  rejectedReason?: string;
}

export function validateCorrectedFileCandidate(
  original: ProjectFile,
  candidateContent: string
): CorrectedFileValidation {
  const warnings: string[] = [];
  const trimmedCandidate = candidateContent.trim();
  const trimmedOriginal = original.content.trim();

  if (!trimmedCandidate) {
    return { valid: false, warnings, rejectedReason: 'Generated corrected file was empty.' };
  }

  // Only flag truncation markers if they were NOT already present in the original file.
  for (const pattern of TRUNCATION_PATTERNS) {
    if (pattern.test(candidateContent) && !pattern.test(original.content)) {
      return {
        valid: false,
        warnings,
        rejectedReason: 'Generated file contains truncation placeholder comments instead of complete code.',
      };
    }
  }

  const origLines = trimmedOriginal.split('\n').length;
  const candLines = trimmedCandidate.split('\n').length;
  if (origLines >= 15 && candLines < origLines * 0.45) {
    warnings.push(
      `Generated fix is noticeably shorter than original (${candLines} vs ${origLines} lines). Review carefully before applying.`
    );
  }

  return { valid: true, warnings };
}

/**
 * Security audit specifically for AI-generated correctedFiles.
 * Flags insecure replacements such as plain SHA-256/MD5/static-salt password hashing,
 * newly introduced injection sinks, or removed database rollback/cleanup logic.
 */
export function auditGeneratedFixSecurity(original: ProjectFile, candidateContent: string): string[] {
  const warnings: string[] = [];
  const hasPasswordContext = /\b(?:password|passwd|pwd|hash_password|verify_password|register|login)\b/i.test(
    candidateContent
  );
  const usesWeakHash =
    /\b(?:hashlib\.(?:md5|sha1|sha256)|createHash\s*\(\s*["'](?:md5|sha1|sha256)["'])/i.test(candidateContent);
  const usesStrongKdf = /\b(?:argon2|PasswordHasher|bcrypt|scrypt|pbkdf2_hmac)\b/i.test(candidateContent);

  if (hasPasswordContext && usesWeakHash && !usesStrongKdf) {
    warnings.push(
      'SECURITY WARNING: Proposed fix still uses plain SHA-256/SHA-1/MD5 for passwords. Replace with Argon2id or bcrypt using unique per-user salts and update both registration and login verification.'
    );
  }

  if (
    hasPasswordContext &&
    /\b(?:salt|SALT|password_salt|STATIC_SALT)\s*=\s*(?:b?["'][^"'\r\n]+["'])/.test(candidateContent)
  ) {
    warnings.push(
      'SECURITY WARNING: Proposed fix contains a static/hardcoded password salt. Use Argon2id or bcrypt so every password gets a unique cryptographic salt.'
    );
  }

  if (
    /\bsubprocess\.\w+\([^)]*shell\s*=\s*True/.test(candidateContent) &&
    !/\bsubprocess\.\w+\([^)]*shell\s*=\s*True/.test(original.content)
  ) {
    warnings.push('SECURITY WARNING: Proposed fix introduced shell=True command execution risk.');
  }

  if (
    /\b(?:eval|exec)\s*\(|new\s+Function\s*\(/.test(candidateContent) &&
    !/\b(?:eval|exec)\s*\(|new\s+Function\s*\(/.test(original.content)
  ) {
    warnings.push('SECURITY WARNING: Proposed fix introduced dynamic eval/exec execution risk.');
  }

  const sqlInterpRe =
    /(?:f["'][^\n"']*\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^\n"']*\{|\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^\n;]*(?:\$\{|f["']|\.\s*format\())/i;
  if (sqlInterpRe.test(candidateContent) && !sqlInterpRe.test(original.content)) {
    warnings.push('SECURITY WARNING: Proposed fix introduced interpolated SQL (SQL injection risk). Use parameterized queries.');
  }

  // Flag accidental removal of existing DB rollback or safe close/with cleanup
  if (/\brollback\s*\(/i.test(original.content) && !/\brollback\s*\(/i.test(candidateContent)) {
    warnings.push('SAFETY WARNING: Proposed fix removed existing rollback() handling from database code.');
  }
  if (
    (/\bfinally\s*:[\s\S]{0,200}\.close\s*\(/.test(original.content) || /\bwith\s+[\w.]+\.connect\s*\(/.test(original.content)) &&
    !(/\bfinally\s*:[\s\S]{0,200}\.close\s*\(/.test(candidateContent) || /\bwith\s+[\w.]+\.connect\s*\(/.test(candidateContent) || /\bwith\s+conn\b/.test(candidateContent))
  ) {
    warnings.push('SAFETY WARNING: Proposed fix removed safe database connection cleanup (with/finally close).');
  }

  return warnings;
}

function findMatchingLine(fileLines: string[], snippet: string, hintedLine: number | null): number | null {
  const firstSnippetLine = snippet
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length >= 3);

  if (!firstSnippetLine) {
    if (hintedLine !== null && hintedLine >= 1 && hintedLine <= fileLines.length) return hintedLine;
    return null;
  }

  // If the hinted line already matches the snippet, keep it verbatim.
  if (hintedLine !== null && hintedLine >= 1 && hintedLine <= fileLines.length) {
    if (fileLines[hintedLine - 1].trim().includes(firstSnippetLine)) {
      return hintedLine;
    }
  }

  // Search nearest occurrence to the hinted line (or first occurrence).
  const matches: number[] = [];
  for (let i = 0; i < fileLines.length; i += 1) {
    if (fileLines[i].trim().includes(firstSnippetLine)) {
      matches.push(i + 1);
    }
  }

  if (matches.length === 0) {
    if (hintedLine !== null && hintedLine >= 1 && hintedLine <= fileLines.length) return hintedLine;
    return null;
  }

  if (hintedLine === null) return matches[0];
  let best = matches[0];
  let bestDist = Math.abs(best - hintedLine);
  for (const m of matches) {
    const d = Math.abs(m - hintedLine);
    if (d < bestDist) {
      best = m;
      bestDist = d;
    }
  }
  return best;
}

/**
 * Grounds AI-reported issues against actual source files:
 * - Drops hallucinated file names not present in the submitted workspace
 * - Corrects slightly shifted line numbers when problematicCode matches verbatim
 * - Nulls out impossible line numbers (> file length or < 1)
 * - Deduplicates identical findings on the same file + line
 */
export function groundAndValidateIssues(issues: CodeIssue[], files: ProjectFile[]): {
  grounded: CodeIssue[];
  droppedCount: number;
  adjustedLineCount: number;
} {
  const byPath = new Map<string, ProjectFile>();
  const byBaseName = new Map<string, ProjectFile>();
  for (const f of files) {
    byPath.set(f.path, f);
    if (!byBaseName.has(f.name)) byBaseName.set(f.name, f);
  }

  const seenKeys = new Set<string>();
  const grounded: CodeIssue[] = [];
  let droppedCount = 0;
  let adjustedLineCount = 0;

  for (const issue of issues) {
    const matchedFile = byPath.get(issue.fileName) ?? byBaseName.get(issue.fileName);
    if (!matchedFile) {
      droppedCount += 1;
      continue;
    }

    const fileLines = matchedFile.content.split('\n');
    const rawLine =
      typeof issue.lineNumber === 'number' && Number.isFinite(issue.lineNumber)
        ? Math.round(issue.lineNumber)
        : null;
    const groundedLine = findMatchingLine(fileLines, issue.problematicCode || '', rawLine);
    if (groundedLine !== rawLine) {
      adjustedLineCount += 1;
    }

    const endRaw =
      typeof issue.endLineNumber === 'number' && Number.isFinite(issue.endLineNumber)
        ? Math.round(issue.endLineNumber)
        : null;
    const groundedEndLine =
      groundedLine !== null
        ? endRaw !== null && endRaw >= groundedLine && endRaw <= fileLines.length
          ? endRaw
          : groundedLine
        : null;

    const dedupeKey = `${matchedFile.path}|${groundedLine ?? 'na'}|${issue.title.toLowerCase().replace(/\s+/g, ' ').trim()}`;
    if (seenKeys.has(dedupeKey)) {
      droppedCount += 1;
      continue;
    }
    seenKeys.add(dedupeKey);

    grounded.push({
      ...issue,
      fileName: matchedFile.path,
      lineNumber: groundedLine,
      endLineNumber: groundedEndLine,
    });
  }

  return { grounded, droppedCount, adjustedLineCount };
}

/**
 * Merges local deterministic findings with AI findings without duplicating
 * issues already reported for the exact same file, line, and category.
 */
export function mergeUniqueIssues(primary: CodeIssue[], secondary: CodeIssue[]): CodeIssue[] {
  const merged = [...primary];
  const seen = new Set(
    primary.map((i) => `${i.fileName}|${i.lineNumber ?? 'na'}|${i.category}`)
  );

  for (const item of secondary) {
    const key = `${item.fileName}|${item.lineNumber ?? 'na'}|${item.category}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}
