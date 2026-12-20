import type { AnalysisComparison, AnalysisResult, CodeIssue } from './types';

function issueSignature(issue: CodeIssue): string {
  const file = issue.fileName.toLowerCase().trim();
  const titleKey = issue.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .slice(0, 64);
  return `${file}|${issue.category}|${titleKey}`;
}

export function compareAnalysisResults(
  baseline: AnalysisResult,
  current: AnalysisResult
): AnalysisComparison {
  const baseMap = new Map<string, CodeIssue>();
  for (const issue of baseline.issues) {
    baseMap.set(issueSignature(issue), issue);
  }

  const currentMap = new Map<string, CodeIssue>();
  for (const issue of current.issues) {
    currentMap.set(issueSignature(issue), issue);
  }

  const fixedIssues: CodeIssue[] = [];
  const remainingIssues: CodeIssue[] = [];
  const newIssues: CodeIssue[] = [];

  for (const [sig, baseIssue] of baseMap.entries()) {
    if (currentMap.has(sig)) {
      remainingIssues.push(currentMap.get(sig)!);
    } else {
      fixedIssues.push(baseIssue);
    }
  }

  for (const [sig, currIssue] of currentMap.entries()) {
    if (!baseMap.has(sig)) {
      newIssues.push(currIssue);
    }
  }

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
