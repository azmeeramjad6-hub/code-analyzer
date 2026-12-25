import type { AnalysisComparison, AnalysisResult, CodeIssue } from './types';

function normalizeTitleTokens(title: string): Set<string> {
  const stop = new Set(['the', 'in', 'of', 'to', 'a', 'an', 'for', 'and', 'or', 'on', 'at', 'with', 'is', 'may', 'be', 'missing', 'potential', 'possible']);
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 1 && !stop.has(t));
  return new Set(tokens);
}

function tokenOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) {
    if (b.has(t)) shared += 1;
  }
  return shared / Math.max(a.size, b.size);
}

function exactIssueKey(issue: CodeIssue): string {
  const file = issue.fileName.toLowerCase().trim();
  const titleKey = issue.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 64);
  const lineKey = issue.lineNumber ?? 'na';
  return `${file}|${issue.category}|${lineKey}|${titleKey}`;
}

export function compareAnalysisResults(
  baseline: AnalysisResult,
  current: AnalysisResult
): AnalysisComparison {
  const fixedIssues: CodeIssue[] = [];
  const remainingIssues: CodeIssue[] = [];
  const newIssues: CodeIssue[] = [];

  const matchedCurrentIdx = new Set<number>();
  const matchedBaseIdx = new Set<number>();

  // Pass 1: exact file + category + line + title matches
  const currByExact = new Map<string, number[]>();
  current.issues.forEach((issue, idx) => {
    const key = exactIssueKey(issue);
    const list = currByExact.get(key) ?? [];
    list.push(idx);
    currByExact.set(key, list);
  });

  baseline.issues.forEach((baseIssue, bIdx) => {
    const list = currByExact.get(exactIssueKey(baseIssue));
    if (list && list.length > 0) {
      const cIdx = list.shift()!;
      matchedBaseIdx.add(bIdx);
      matchedCurrentIdx.add(cIdx);
      remainingIssues.push(current.issues[cIdx]);
    }
  });

  // Pass 2: fuzzy match same file + category (nearby lines or high title token overlap)
  baseline.issues.forEach((baseIssue, bIdx) => {
    if (matchedBaseIdx.has(bIdx)) return;
    const baseFile = baseIssue.fileName.toLowerCase().trim();
    const baseTokens = normalizeTitleTokens(baseIssue.title);
    let bestIdx = -1;
    let bestScore = 0;

    current.issues.forEach((currIssue, cIdx) => {
      if (matchedCurrentIdx.has(cIdx)) return;
      if (currIssue.fileName.toLowerCase().trim() !== baseFile) return;
      if (currIssue.category !== baseIssue.category) return;
      const overlap = tokenOverlap(baseTokens, normalizeTitleTokens(currIssue.title));
      const sameTitle =
        currIssue.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 64) ===
        baseIssue.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 64);
      const lineDist =
        baseIssue.lineNumber !== null && currIssue.lineNumber !== null
          ? Math.abs(baseIssue.lineNumber - currIssue.lineNumber)
          : 999;

      let score = 0;
      if (sameTitle) score = 0.95 - Math.min(0.2, lineDist * 0.005);
      else if (overlap >= 0.6) score = overlap;
      else if (overlap >= 0.45 && lineDist <= 4) score = overlap + 0.2;

      if (score > bestScore && score >= 0.6) {
        bestScore = score;
        bestIdx = cIdx;
      }
    });

    if (bestIdx !== -1) {
      matchedBaseIdx.add(bIdx);
      matchedCurrentIdx.add(bestIdx);
      remainingIssues.push(current.issues[bestIdx]);
    } else {
      fixedIssues.push(baseIssue);
    }
  });

  current.issues.forEach((currIssue, cIdx) => {
    if (!matchedCurrentIdx.has(cIdx)) {
      newIssues.push(currIssue);
    }
  });

  const verifiedSyntaxFiles = current.testingStatus.staticChecks
    .filter((c) => c.status === 'passed')
    .map((c) => c.filePath);

  return {
    baselineTimestamp: baseline.timestamp,
    baselineIssueCount: baseline.issues.length,
    currentIssueCount: current.issues.length,
    fixedIssues,
    remainingIssues,
    newIssues,
    verifiedSyntaxFiles,
  };
}
