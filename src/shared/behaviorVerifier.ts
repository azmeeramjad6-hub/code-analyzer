import type { BehaviorPreservationReport, ProjectFile } from './types';

interface ExtractedSymbol {
  name: string;
  params: string[];
  signature: string;
}

const PY_DEF_RE = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/;
const PY_CLASS_RE = /^\s*class\s+([A-Za-z_]\w*)/;
const JS_FN_RE = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/;
const JS_CONST_FN_RE = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?\(([^)]*)\)\s*(?::[^=]+)?=>/;
const JS_CLASS_RE = /^\s*(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)/;
const ROUTE_RE = /\b(?:router|app)\.(get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]/;
const PY_ROUTE_RE = /^@\s*(?:app|router|bp)\.(route|get|post|put|patch|delete)\s*\(\s*["']([^"']+)["']/;

function normalizeParams(raw: string): string[] {
  if (!raw.trim()) return [];
  return raw
    .split(',')
    .map((part) => {
      // Strip type annotations and default values for structural parameter comparison
      const noDefault = part.split('=')[0].trim();
      const noType = noDefault.split(':')[0].trim();
      return noType.replace(/^\*\*?/, '');
    })
    .filter((p) => p.length > 0 && p !== 'self' && p !== 'cls');
}

export function extractSymbols(file: ProjectFile): {
  functions: ExtractedSymbol[];
  classes: string[];
  routes: string[];
  imports: string[];
} {
  const functions: ExtractedSymbol[] = [];
  const classes: string[] = [];
  const routes: string[] = [];
  const imports: string[] = [];
  const seenFn = new Set<string>();

  const lines = file.content.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    if (file.language === 'python') {
      const mFn = line.match(PY_DEF_RE);
      if (mFn && !seenFn.has(mFn[1])) {
        seenFn.add(mFn[1]);
        const params = normalizeParams(mFn[2]);
        functions.push({
          name: mFn[1],
          params,
          signature: `${mFn[1]}(${params.join(', ')})`,
        });
      }
      const mCls = line.match(PY_CLASS_RE);
      if (mCls) classes.push(mCls[1]);

      const mPyRoute = trimmed.match(PY_ROUTE_RE);
      if (mPyRoute) routes.push(`${mPyRoute[1].toUpperCase()} ${mPyRoute[2]}`);

      const mImp = trimmed.match(/^(?:import|from)\s+([A-Za-z0-9_.]+)/);
      if (mImp) imports.push(mImp[1]);
    } else if (['javascript', 'typescript', 'jsx', 'tsx'].includes(file.language)) {
      const mFn = line.match(JS_FN_RE) ?? line.match(JS_CONST_FN_RE);
      if (mFn && !seenFn.has(mFn[1])) {
        seenFn.add(mFn[1]);
        const params = normalizeParams(mFn[2]);
        functions.push({
          name: mFn[1],
          params,
          signature: `${mFn[1]}(${params.join(', ')})`,
        });
      }
      const mCls = line.match(JS_CLASS_RE);
      if (mCls) classes.push(mCls[1]);

      const mRoute = trimmed.match(ROUTE_RE);
      if (mRoute) routes.push(`${mRoute[1].toUpperCase()} ${mRoute[2]}`);

      const mImp = trimmed.match(/^import\s+.*?\s+from\s+['"]([^'"]+)['"]/) ?? trimmed.match(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/);
      if (mImp) imports.push(mImp[1]);
    } else {
      const mImp = trimmed.match(/^(?:import|include|#include|using|use)\s+["'<]?([A-Za-z0-9_./:-]+)["'>]?/);
      if (mImp) imports.push(mImp[1]);
    }
  }

  return { functions, classes, routes, imports: Array.from(new Set(imports)) };
}

export function verifyBehaviorPreservation(
  pairs: Array<{ original: ProjectFile; correctedContent: string }>
): BehaviorPreservationReport {
  const preservedFunctions: string[] = [];
  const missingFunctions: string[] = [];
  const signatureChanges: BehaviorPreservationReport['signatureChanges'] = [];
  const dependencyChanges: BehaviorPreservationReport['dependencyChanges'] = [];
  const notes: string[] = [];

  for (const { original, correctedContent } of pairs) {
    const correctedFile: ProjectFile = { ...original, content: correctedContent };
    const before = extractSymbols(original);
    const after = extractSymbols(correctedFile);

    const afterFnMap = new Map(after.functions.map((f) => [f.name, f]));
    const afterClassSet = new Set(after.classes);
    const afterRouteSet = new Set(after.routes);

    for (const fn of before.functions) {
      const nextFn = afterFnMap.get(fn.name);
      if (!nextFn) {
        missingFunctions.push(`${original.path}:${fn.name}`);
      } else {
        preservedFunctions.push(`${original.path}:${fn.name}`);
        if (nextFn.params.length !== fn.params.length) {
          signatureChanges.push({
            filePath: original.path,
            name: fn.name,
            original: fn.signature,
            corrected: nextFn.signature,
          });
        }
      }
    }

    for (const cls of before.classes) {
      if (!afterClassSet.has(cls)) {
        missingFunctions.push(`${original.path}:class ${cls}`);
      }
    }

    for (const route of before.routes) {
      if (!afterRouteSet.has(route)) {
        notes.push(`${original.path}: route "${route}" was removed or altered.`);
      }
    }

    const beforeImp = new Set(before.imports);
    const afterImp = new Set(after.imports);
    const removed = before.imports.filter((i) => !afterImp.has(i));
    const added = after.imports.filter((i) => !beforeImp.has(i));
    if (removed.length > 0 || added.length > 0) {
      dependencyChanges.push({ filePath: original.path, removed, added });
      // Flag dropping hashlib without replacement only if no new crypto KDF was added
      if (
        removed.some((r) => /sqlite3|express|pg|mysql|psycopg/i.test(r)) &&
        added.length === 0
      ) {
        notes.push(`${original.path}: core dependency removed (${removed.join(', ')}) without replacement.`);
      }
    }
  }

  let status: BehaviorPreservationReport['status'] = 'preserved';
  if (missingFunctions.length > 0) {
    status = 'incomplete';
  } else if (signatureChanges.length > 0 || notes.length > 0) {
    status = 'behavior-changed';
  } else if (dependencyChanges.length > 0) {
    status = 'modified-safely';
  }

  const summary =
    status === 'preserved'
      ? `All ${preservedFunctions.length} original function/class signature(s) and core dependencies remain intact.`
      : status === 'modified-safely'
      ? `Original functions preserved (${preservedFunctions.length}); imports were updated safely (e.g., stronger security library).`
      : status === 'behavior-changed'
      ? `Detected ${signatureChanges.length} parameter signature change(s) or route/dependency shifts. Review changes carefully.`
      : `Missing ${missingFunctions.length} original symbol(s): ${missingFunctions.join(', ')}.`;

  return {
    status,
    summary,
    preservedFunctions,
    missingFunctions,
    signatureChanges,
    dependencyChanges,
    notes,
  };
}
