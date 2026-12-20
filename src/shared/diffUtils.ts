import { diffLines } from 'diff';
import type { DiffLine, DiffSummary } from './types';

export function computeLineDiff(original: string, corrected: string): DiffSummary {
  const normalizedOriginal = original.replace(/\r\n/g, '\n');
  const normalizedCorrected = corrected.replace(/\r\n/g, '\n');

  if (normalizedOriginal === normalizedCorrected) {
    const lines = normalizedOriginal.split('\n').map((content, idx) => ({
      type: 'context' as const,
      content,
      oldLineNumber: idx + 1,
      newLineNumber: idx + 1,
    }));
    return {
      lines,
      additions: 0,
      deletions: 0,
      hasChanges: false,
    };
  }

  const parts = diffLines(normalizedOriginal, normalizedCorrected);
  const result: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;

  for (const part of parts) {
    const rawLines = part.value.split('\n');
    // Remove trailing empty entry created by trailing newline
    if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
      rawLines.pop();
    }

    for (const content of rawLines) {
      if (part.added) {
        result.push({
          type: 'add',
          content,
          oldLineNumber: null,
          newLineNumber: newLine,
        });
        newLine += 1;
        additions += 1;
      } else if (part.removed) {
        result.push({
          type: 'remove',
          content,
          oldLineNumber: oldLine,
          newLineNumber: null,
        });
        oldLine += 1;
        deletions += 1;
      } else {
        result.push({
          type: 'context',
          content,
          oldLineNumber: oldLine,
          newLineNumber: newLine,
        });
        oldLine += 1;
        newLine += 1;
      }
    }
  }

  return {
    lines: result,
    additions,
    deletions,
    hasChanges: additions > 0 || deletions > 0,
  };
}
