import type { AnalysisResult, CodeIssue, ReportMetrics } from './types.ts';
import { normalizeConfidence, normalizeSeverity } from './types.ts';

export function computeHealthScore(issues: CodeIssue[]): number {
  let score = 100;
  for (const issue of issues) {
    const conf = normalizeConfidence(issue.confidence);
    const sev = normalizeSeverity(issue.severity);
    const factor = conf === 'confirmed' ? 1 : conf === 'possible' ? 0.6 : 0.25;
    if (sev === 'critical') score -= Math.round(22 * factor);
    else if (sev === 'high') score -= Math.round(12 * factor);
    else if (sev === 'medium') score -= Math.round(6 * factor);
    else if (sev === 'low') score -= Math.round(3 * factor);
    else score -= 1;
  }
  return Math.max(0, Math.min(100, score));
}

export function getHealthLabel(score: number | null): string {
  if (score === null) return 'Not Analyzed';
  if (score >= 90) return 'Strong';
  if (score >= 70) return 'Fair';
  if (score >= 45) return 'Needs Attention';
  return 'At Risk';
}

export function computeReportMetrics(result: AnalysisResult | null): ReportMetrics | null {
  if (!result) return null;

  let critical = 0;
  let high = 0;
  let medium = 0;
  let low = 0;
  let informational = 0;
  let confirmed = 0;
  let possible = 0;
  let recommendations = 0;
  let securityCount = 0;
  let performanceCount = 0;
  const filesSet = new Set<string>();
  const categoryMap = new Map<string, number>();

  for (const issue of result.issues) {
    const sev = normalizeSeverity(issue.severity);
    const conf = normalizeConfidence(issue.confidence);

    if (sev === 'critical') critical += 1;
    else if (sev === 'high') high += 1;
    else if (sev === 'medium') medium += 1;
    else if (sev === 'low') low += 1;
    else informational += 1;

    if (conf === 'confirmed') confirmed += 1;
    else if (conf === 'recommendation') recommendations += 1;
    else possible += 1;

    if (issue.category === 'security') securityCount += 1;
    if (issue.category === 'performance' || issue.category === 'memory') performanceCount += 1;
    if (issue.fileName) filesSet.add(issue.fileName);

    categoryMap.set(issue.category, (categoryMap.get(issue.category) ?? 0) + 1);
  }

  const healthScore = result.healthScore ?? computeHealthScore(result.issues);
  const byCategory = Array.from(categoryMap.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count);

  return {
    totalIssues: result.issues.length,
    critical,
    high,
    medium,
    low,
    informational,
    confirmed,
    possible,
    recommendations,
    securityCount,
    performanceCount,
    filesWithIssues: filesSet.size,
    healthScore,
    healthLabel: getHealthLabel(healthScore),
    byCategory,
  };
}

export function formatReportMarkdown(result: AnalysisResult): string {
  const metrics = computeReportMetrics(result);
  const lines: string[] = [];

  lines.push(`# Code Analyzer — Analysis Report`);
  lines.push('');
  lines.push(`- **Mode:** ${result.mode}`);
  lines.push(`- **Timestamp:** ${result.timestamp}`);
  if (result.providerLabel || result.modelUsed) {
    lines.push(`- **Engine:** ${result.providerLabel ?? 'AI'}${result.modelUsed ? ` (${result.modelUsed})` : ''}`);
  }
  lines.push(`- **Languages:** ${result.languagesDetected.join(', ') || 'Unknown'}`);
  lines.push(`- **Files Inspected:** ${result.filesInspected.join(', ')}`);
  if (metrics) {
    lines.push(`- **Code Quality Score:** ${metrics.healthScore}/100 (${metrics.healthLabel})`);
    lines.push(
      `- **Findings:** ${metrics.totalIssues} total (${metrics.critical} critical, ${metrics.high} high, ${metrics.medium} medium, ${metrics.low} low, ${metrics.informational} info)`
    );
    lines.push(
      `- **Classification:** ${metrics.confirmed} confirmed, ${metrics.possible} possible, ${metrics.recommendations} recommendation(s)`
    );
  }
  lines.push(`- **Secrets Redacted:** ${result.redactedSecretsCount}`);
  lines.push('');
  lines.push(`## Summary`);
  lines.push('');
  lines.push(result.summary);
  lines.push('');
  lines.push(`## Testing & Verification Status`);
  lines.push('');
  lines.push(`- **Executed:** ${result.testingStatus.executed ? 'Yes (isolated check)' : 'No dynamic execution performed'}`);
  lines.push(`- **Environment:** ${result.testingStatus.environment}`);
  lines.push(`- **Details:** ${result.testingStatus.summary}`);
  lines.push('');
  lines.push(`## Detected Findings (${result.issues.length})`);
  lines.push('');

  result.issues.forEach((issue, idx) => {
    lines.push(`### ${idx + 1}. [${normalizeSeverity(issue.severity).toUpperCase()}] ${issue.title}`);
    lines.push(`- **Category:** ${issue.category} | **Classification:** ${normalizeConfidence(issue.confidence)}`);
    lines.push(`- **Location:** ${issue.fileName}${issue.lineNumber ? `:${issue.lineNumber}` : ''}`);
    lines.push(`- **Root Cause:** ${issue.rootCause}`);
    lines.push(`- **Why It Occurs:** ${issue.explanation}`);
    lines.push(`- **Recommended Solution:** ${issue.recommendedSolution}`);
    if (issue.problematicCode) {
      lines.push('');
      lines.push('Problematic code:');
      lines.push('```');
      lines.push(issue.problematicCode);
      lines.push('```');
    }
    if (issue.correctedCode) {
      lines.push('');
      lines.push('Suggested fix:');
      lines.push('```');
      lines.push(issue.correctedCode);
      lines.push('```');
    }
    lines.push('');
  });

  if (result.fixValidation) {
    const fv = result.fixValidation;
    lines.push(`## Fix Validation Report`);
    lines.push('');
    lines.push(`- **Final Fix Confidence:** ${fv.finalFixConfidence}`);
    lines.push(`- **Confidence Reason:** ${fv.confidenceReason}`);
    lines.push(`- **Re-Analysis Engine:** ${fv.reanalysisEngine === 'ai+static' ? 'AI + Static Re-Analysis' : 'Static Re-Analysis Only'} (${fv.reanalysisAttempts} attempt(s), ${fv.repairRetriesUsed} repair retry/retries)`);
    lines.push(`- **Original Issues Detected:** ${fv.originalIssuesDetected.length}`);
    lines.push(`- **Issues Successfully Resolved:** ${fv.issuesResolved.length}`);
    for (const item of fv.issuesResolved) {
      lines.push(`  - ${item.fileName}${item.lineNumber ? `:${item.lineNumber}` : ''} — ${item.title}`);
    }
    lines.push(`- **Issues Still Remaining:** ${fv.issuesRemaining.length}`);
    for (const item of fv.issuesRemaining) {
      lines.push(`  - ${item.fileName}${item.lineNumber ? `:${item.lineNumber}` : ''} — ${item.title}`);
    }
    lines.push(`- **New Issues Introduced:** ${fv.newIssuesIntroduced.length}`);
    for (const item of fv.newIssuesIntroduced) {
      lines.push(`  - ${item.fileName}${item.lineNumber ? `:${item.lineNumber}` : ''} — ${item.title}`);
    }
    lines.push(`- **Code Integrity Status:** ${fv.codeIntegrityStatus.status.toUpperCase()} — ${fv.codeIntegrityStatus.summary}`);
    lines.push(`- **Security Validation Status:** ${fv.securityValidationStatus.status.toUpperCase()} — ${fv.securityValidationStatus.summary}`);
    for (const w of fv.securityValidationStatus.warnings) {
      lines.push(`  - Warning: ${w}`);
    }
    lines.push(`- **Original Behavior Preservation:** ${fv.originalBehaviorPreservation.status.toUpperCase()} — ${fv.originalBehaviorPreservation.summary}`);
    if (fv.originalBehaviorPreservation.missingFunctions.length > 0) {
      lines.push(`  - Missing symbols: ${fv.originalBehaviorPreservation.missingFunctions.join(', ')}`);
    }
    for (const sc of fv.originalBehaviorPreservation.signatureChanges) {
      lines.push(`  - Signature change (${sc.filePath}): ${sc.original} -> ${sc.corrected}`);
    }
    lines.push(`- **Static Analysis Results:** ${fv.staticAnalysisResults.syntaxPassedCount} syntax passed, ${fv.staticAnalysisResults.syntaxFailedCount} failed, ${fv.staticAnalysisResults.syntaxUnsupportedCount} unsupported (static findings: ${fv.staticAnalysisResults.originalStaticCount} -> ${fv.staticAnalysisResults.correctedStaticCount})`);
    lines.push(`- **Runtime Tests Performed:** ${fv.runtimeTestsPerformed.summary}`);
    if (fv.runtimeTestsPerformed.tests.length > 0) {
      for (const rt of fv.runtimeTestsPerformed.tests) {
        lines.push(`  - [${rt.status.toUpperCase()}] ${rt.name}: ${rt.details}`);
      }
    }
    lines.push('');
  }

  if (result.unifiedAudit) {
    const ua = result.unifiedAudit;
    lines.push(`## One-Pass Audit Coverage & Readiness`);
    lines.push('');
    lines.push(`- **Security Assessment:** ${ua.overallSecurityAssessment}`);
    lines.push(`- **Production Readiness:** ${ua.productionReadiness.toUpperCase()} — ${ua.productionReadinessReason}`);
    lines.push(`- **Files Inspected:** ${ua.filesInspectedCount}`);
    lines.push(`- **Files Skipped:** ${ua.filesSkipped.length}${ua.filesSkipped.length > 0 ? ` (${ua.filesSkipped.map((f) => `${f.path}: ${f.reason}`).join('; ')})` : ''}`);
    lines.push(`- **Duplicates Removed:** ${ua.duplicatesRemoved}`);
    lines.push(`- **False-Positive Assessment:** ${ua.falsePositiveAssessment}`);
    lines.push(`- **Fix Readiness:** ${ua.fixReadinessNote}`);
    lines.push(`- **Categories Completed (${ua.categoriesCompleted.length}):** ${ua.categoriesCompleted.join(', ')}`);
    if (ua.categoriesUnavailable.length > 0) {
      lines.push(`- **Categories Unavailable / Limited (${ua.categoriesUnavailable.length}):** ${ua.categoriesUnavailable.join(', ')}`);
    }
    lines.push('');
  }

  if (result.projectGraph) {
    if (result.projectGraph.unresolvedImports.length > 0 || result.projectGraph.circularDependencies.length > 0) {
      lines.push(`## Project Dependencies & Graph`);
      lines.push('');
      for (const u of result.projectGraph.unresolvedImports) {
        lines.push(`- Unresolved import: \`${u.fromFile}:${u.line}\` -> \`${u.specifier}\``);
      }
      for (const cyc of result.projectGraph.circularDependencies) {
        lines.push(`- Circular dependency: \`${cyc.join(' -> ')}\``);
      }
      lines.push('');
    }
  }

  if (result.comparison) {
    lines.push(`## Before & After Comparison`);
    lines.push('');
    lines.push(`- **Fixed:** ${result.comparison.fixedIssues.length}`);
    lines.push(`- **Remaining:** ${result.comparison.remainingIssues.length}`);
    lines.push(`- **Newly Introduced:** ${result.comparison.newIssues.length}`);
    lines.push('');
  }

  return lines.join('\n');
}
