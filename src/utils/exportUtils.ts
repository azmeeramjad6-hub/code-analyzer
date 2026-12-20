import JSZip from 'jszip';
import type { CorrectedFileOutput, ProjectFile } from '../shared/types';

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function downloadTextFile(content: string, filename: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  triggerDownload(blob, filename);
}

export async function downloadRepairedZip(
  files: ProjectFile[],
  correctedFiles: CorrectedFileOutput[],
  archiveName = 'code-analyzer-repaired-project.zip'
): Promise<void> {
  const zip = new JSZip();
  const correctedMap = new Map(correctedFiles.map((f) => [f.path, f.content]));

  for (const file of files) {
    const nextContent = correctedMap.get(file.path) ?? file.content;
    zip.file(file.path, nextContent);
  }

  const blob = await zip.generateAsync({ type: 'blob' });
  triggerDownload(blob, archiveName);
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Failed to read file contents.'));
        return;
      }
      const commaIndex = result.indexOf(',');
      resolve(commaIndex >= 0 ? result.slice(commaIndex + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsText(file);
  });
}
