import type { RedactionReport } from './types';

interface SecretPattern {
  label: string;
  regex: RegExp;
  replace: (...args: string[]) => string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    label: 'Private key block',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => '[REDACTED_PRIVATE_KEY]',
  },
  {
    label: 'OpenAI-style API key',
    regex: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    replace: () => '[REDACTED_API_KEY]',
  },
  {
    label: 'Google API key',
    regex: /\bAIza[0-9A-Za-z\-_]{30,}\b/g,
    replace: () => '[REDACTED_GOOGLE_API_KEY]',
  },
  {
    label: 'GitHub token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{25,}\b/g,
    replace: () => '[REDACTED_GITHUB_TOKEN]',
  },
  {
    label: 'AWS access key ID',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replace: () => '[REDACTED_AWS_KEY_ID]',
  },
  {
    label: 'Slack token',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
    replace: () => '[REDACTED_SLACK_TOKEN]',
  },
  {
    label: 'Bearer JWT token',
    regex: /\b(Bearer\s+)(eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/gi,
    replace: (_m, prefix) => `${prefix}[REDACTED_JWT]`,
  },
  {
    label: 'Database URL credentials',
    regex: /\b((?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:)([^@\s]+)(@)/gi,
    replace: (_m, prefix, _secret, suffix) => `${prefix}[REDACTED_PASSWORD]${suffix}`,
  },
  {
    label: 'Hardcoded credential assignment',
    regex: /((?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|db[_-]?pass|jwt[_-]?secret)\s*[:=]\s*["'])([^"'\r\n]{8,})(["'])/gi,
    replace: (match, prefix, value, quote) => {
      const lower = value.toLowerCase();
      if (
        lower.includes('your_') ||
        lower.includes('my_') ||
        lower.includes('example') ||
        lower.includes('placeholder') ||
        lower.includes('redacted') ||
        lower.startsWith('process.env') ||
        lower.startsWith('${')
      ) {
        return match;
      }
      return `${prefix}[REDACTED_CREDENTIAL]${quote}`;
    },
  },
];

function getLineNumber(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

export function redactSecrets(input: string): RedactionReport {
  if (!input) {
    return { redactedText: '', count: 0, findings: [] };
  }

  let output = input;
  let count = 0;
  const findings: Array<{ label: string; line: number }> = [];

  for (const pattern of SECRET_PATTERNS) {
    pattern.regex.lastIndex = 0;
    const passSource = output;
    output = passSource.replace(pattern.regex, (...args) => {
      const fullMatch = args[0] as string;
      const offset = args[args.length - 2] as number;
      const replaced = pattern.replace(...(args.slice(0, -2) as string[]));
      if (replaced !== fullMatch) {
        count += 1;
        findings.push({
          label: pattern.label,
          line: getLineNumber(passSource, offset),
        });
      }
      return replaced;
    });
  }

  return {
    redactedText: output,
    count,
    findings,
  };
}
