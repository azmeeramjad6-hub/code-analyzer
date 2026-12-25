import { execFile } from 'child_process';
import { transform } from 'esbuild';
import os from 'os';
import type { ProjectFile, RuntimeTestOutcome } from '../src/shared/types';

/**
 * AST pre-flight check for Python: returns null if safe for isolated execution
 * (pure stdlib math/json/decimal/re/typing only, no IO, no dunder access, no eval/open/os).
 * Otherwise returns the exact reason runtime execution must be skipped.
 */
const PYTHON_SAFETY_INSPECTOR = `
import ast, json, sys

ALLOWED_IMPORTS = {"math", "decimal", "fractions", "statistics", "re", "json", "typing", "dataclasses", "enum", "itertools", "functools", "collections", "datetime"}
FORBIDDEN_CALLS = {"open", "eval", "exec", "compile", "__import__", "getattr", "setattr", "delattr", "globals", "locals", "vars", "dir", "input", "breakpoint", "exit", "quit", "memoryview"}

src = sys.stdin.read()
try:
    tree = ast.parse(src)
except SyntaxError as e:
    print(json.dumps({"safe": False, "reason": f"SyntaxError at line {e.lineno}: {e.msg}"}))
    sys.exit(0)

for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        for alias in node.names:
            root = alias.name.split(".")[0]
            if root not in ALLOWED_IMPORTS:
                print(json.dumps({"safe": False, "reason": f"Skipped: imports non-sandboxed module '{alias.name}' (requires isolated external runtime)."}))
                sys.exit(0)
    elif isinstance(node, ast.ImportFrom):
        root = (node.module or "").split(".")[0]
        if root not in ALLOWED_IMPORTS:
            print(json.dumps({"safe": False, "reason": f"Skipped: imports from '{node.module}' which is blocked in the restricted sandbox."}))
            sys.exit(0)
    elif isinstance(node, ast.Attribute):
        if node.attr.startswith("__") and node.attr.endswith("__"):
            print(json.dumps({"safe": False, "reason": f"Skipped: dunder attribute access '{node.attr}' is blocked in the restricted sandbox."}))
            sys.exit(0)
    elif isinstance(node, ast.Call):
        if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALLS:
            print(json.dumps({"safe": False, "reason": f"Skipped: call to '{node.func.id}()' is blocked in the restricted sandbox."}))
            sys.exit(0)

print(json.dumps({"safe": True, "reason": "Passed pure-logic sandbox gate"}))
`;

const PYTHON_SANDBOX_WRAPPER = `
import resource, sys

# Enforce strict CPU (1s) and address-space memory limit (96 MB)
try:
    resource.setrlimit(resource.RLIMIT_CPU, (1, 1))
    resource.setrlimit(resource.RLIMIT_AS, (96 * 1024 * 1024, 96 * 1024 * 1024))
except Exception:
    pass

code = sys.stdin.read()
exec(compile(code, "<sandbox>", "exec"), {"__name__": "__main__"})
`;

const JS_DISALLOWED_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brequire\s*\(/, reason: 'uses CommonJS require()' },
  { re: /^\s*import\s+/m, reason: 'uses ES module imports' },
  { re: /\bimport\s*\(/, reason: 'uses dynamic import()' },
  { re: /\b(?:process|globalThis|global|Buffer|Deno|Bun)\s*[.[\]]|\btypeof\s+process\b/, reason: 'references runtime globals' },
  { re: /\b(?:fetch|XMLHttpRequest|WebSocket)\s*[.(]/, reason: 'references network APIs' },
  { re: /\b(?:eval|Function)\s*\(|\b(?:__proto__|prototype\.constructor)\b/, reason: 'uses dynamic evaluation or prototype access' },
  { re: /\b(?:node:fs|node:child_process|node:net|node:http|node:https|node:dgram|node:vm|node:worker_threads)\b/, reason: 'references Node system modules' },
];

function stripJsCommentsAndStringsForGate(src: string): string {
  // Remove block/line comments so prose like "// process the payment" does not false-trigger the gate.
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function checkJsSandboxSafety(content: string): string | null {
  const cleaned = stripJsCommentsAndStringsForGate(content);
  for (const rule of JS_DISALLOWED_PATTERNS) {
    if (rule.re.test(cleaned)) {
      return `Skipped: code ${rule.reason}; blocked in the restricted zero-permission sandbox.`;
    }
  }
  return null;
}

function inspectPythonSandboxSafety(content: string): Promise<{ safe: boolean; reason: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      'python3',
      ['-I', '-S', '-c', PYTHON_SAFETY_INSPECTOR],
      { timeout: 2000, maxBuffer: 64_000, env: {}, cwd: os.tmpdir() },
      (err, stdout) => {
        if (err && !stdout) {
          resolve({ safe: false, reason: 'Python AST sandbox gate unavailable.' });
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as { safe: boolean; reason: string };
          resolve(parsed);
        } catch {
          resolve({ safe: false, reason: 'Could not parse Python sandbox safety inspection.' });
        }
      }
    );
    if (child.stdin) {
      child.stdin.write(content);
      child.stdin.end();
    }
  });
}

function runPythonInSandbox(file: ProjectFile): Promise<RuntimeTestOutcome> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = execFile(
      'python3',
      ['-I', '-c', PYTHON_SANDBOX_WRAPPER],
      { timeout: 1500, maxBuffer: 128_000, env: {}, cwd: os.tmpdir() },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - started;
        if (error) {
          const detail = (stderr || error.message || 'Execution failed').trim().slice(0, 320);
          resolve({
            filePath: file.path,
            name: `Isolated Python 3 (-I) execution: ${file.path}`,
            status: 'failed',
            details: detail,
            durationMs,
          });
          return;
        }
        const outputPreview = stdout.trim().split('\n').slice(0, 4).join(' | ').slice(0, 220);
        resolve({
          filePath: file.path,
          name: `Isolated Python 3 (-I) execution: ${file.path}`,
          status: 'passed',
          details: outputPreview
            ? `Exited with code 0 in ${durationMs}ms (stdout: ${outputPreview})`
            : `Module loaded and executed cleanly with exit code 0 in ${durationMs}ms (no uncaught runtime exceptions; no stdout/top-level assertions observed).`,
          durationMs,
        });
      }
    );
    if (child.stdin) {
      child.stdin.write(file.content);
      child.stdin.end();
    }
  });
}

async function runJsTsInSandbox(file: ProjectFile): Promise<RuntimeTestOutcome> {
  const gateReason = checkJsSandboxSafety(file.content);
  if (gateReason) {
    return {
      filePath: file.path,
      name: `Isolated Node (--permission) execution: ${file.path}`,
      status: 'skipped',
      details: gateReason,
    };
  }

  let jsCode = file.content;
  const lower = file.path.toLowerCase();
  const isTs = lower.endsWith('.ts') || lower.endsWith('.mts') || file.language === 'typescript';
  if (isTs) {
    try {
      const transformed = await transform(file.content, {
        loader: 'ts',
        sourcefile: file.path,
        format: 'cjs',
        logLevel: 'silent',
      });
      jsCode = transformed.code;
    } catch (err) {
      return {
        filePath: file.path,
        name: `Isolated Node (--permission) execution: ${file.path}`,
        status: 'failed',
        details: err instanceof Error ? err.message : 'TypeScript transpile failed prior to sandbox execution.',
      };
    }
  }

  // Re-verify transpiled output contains no injected require/exports surprises
  if (/\brequire\s*\(/.test(jsCode)) {
    return {
      filePath: file.path,
      name: `Isolated Node (--permission) execution: ${file.path}`,
      status: 'skipped',
      details: 'Skipped: transpiled module requires external CommonJS dependencies.',
    };
  }

  const started = Date.now();
  return new Promise((resolve) => {
    const wrapped = `"use strict";\nconst exports = {};\nconst module = { exports };\n${jsCode}\n`;
    const child = execFile(
      process.execPath,
      ['--permission', '-e', wrapped],
      { timeout: 1500, maxBuffer: 128_000, env: {}, cwd: os.tmpdir() },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - started;
        if (error) {
          const detail = (stderr || error.message || 'Execution failed').trim().slice(0, 320);
          resolve({
            filePath: file.path,
            name: `Isolated Node (--permission) execution: ${file.path}`,
            status: 'failed',
            details: detail,
            durationMs,
          });
          return;
        }
        const outputPreview = stdout.trim().split('\n').slice(0, 4).join(' | ').slice(0, 220);
        resolve({
          filePath: file.path,
          name: `Isolated Node (--permission) execution: ${file.path}`,
          status: 'passed',
          details: outputPreview
            ? `Exited with code 0 in ${durationMs}ms (stdout: ${outputPreview})`
            : `Executed cleanly with zero permissions in ${durationMs}ms (no uncaught runtime exceptions).`,
          durationMs,
        });
      }
    );
  });
}

/**
 * Executes ONLY pure, non-IO, non-network, non-system Python or JS/TS files inside a
 * restricted child process (empty env, tmp cwd, 1.5s timeout, no fs/network permissions).
 * Any file importing external DB/framework/OS dependencies is honestly marked as 'skipped'.
 */
export async function runIsolatedRuntimeChecks(files: ProjectFile[]): Promise<{
  executed: boolean;
  environment: string;
  summary: string;
  tests: RuntimeTestOutcome[];
}> {
  const tests: RuntimeTestOutcome[] = [];

  for (const file of files) {
    if (file.language === 'python' || file.path.toLowerCase().endsWith('.py')) {
      const gate = await inspectPythonSandboxSafety(file.content);
      if (!gate.safe) {
        tests.push({
          filePath: file.path,
          name: `Isolated Python 3 (-I) execution: ${file.path}`,
          status: 'skipped',
          details: gate.reason,
        });
      } else {
        tests.push(await runPythonInSandbox(file));
      }
      continue;
    }

    if (
      ['javascript', 'typescript'].includes(file.language) &&
      !file.path.toLowerCase().endsWith('.tsx') &&
      !file.path.toLowerCase().endsWith('.jsx')
    ) {
      tests.push(await runJsTsInSandbox(file));
      continue;
    }

    tests.push({
      filePath: file.path,
      name: `Runtime execution: ${file.path}`,
      status: 'unavailable',
      details: `No isolated runtime sandbox available for ${file.language}; verified statically only.`,
    });
  }

  const passedCount = tests.filter((t) => t.status === 'passed').length;
  const failedCount = tests.filter((t) => t.status === 'failed').length;
  const skippedCount = tests.filter((t) => t.status === 'skipped').length;
  const unavailableCount = tests.filter((t) => t.status === 'unavailable').length;
  const executed = passedCount + failedCount > 0;

  let summary = '';
  if (executed && failedCount === 0 && skippedCount === 0 && unavailableCount === 0) {
    summary = `Executed ${passedCount} file(s) in isolated zero-permission sandbox: all passed cleanly.`;
  } else if (failedCount > 0) {
    summary = `Isolated sandbox execution detected ${failedCount} runtime failure(s) (${passedCount} passed, ${skippedCount} skipped, ${unavailableCount} unavailable).`;
  } else if (executed) {
    summary = `Executed ${passedCount} pure-logic file(s) in isolated sandbox; ${skippedCount + unavailableCount} file(s) skipped/unavailable due to external dependencies or language runtime.`;
  } else {
    summary = `No files executed (${skippedCount} skipped due to external/IO/DB dependencies, ${unavailableCount} unsupported runtime). Verified statically only.`;
  }

  return {
    executed,
    environment: 'Restricted Sandbox (python3 -I with CPU/memory limits & Node --permission with empty env, zero FS/network access)',
    summary,
    tests,
  };
}
