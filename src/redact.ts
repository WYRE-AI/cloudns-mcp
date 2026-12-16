/**
 * Output hygiene for anything returned to the model or written to logs.
 * Redact credentials by key name and by exact match of known secret values,
 * then truncate.
 */

export const REDACTED = '[REDACTED]';

const CREDENTIAL_KEYS = new Set([
  'authorization',
  'password',
  'authpassword',
  'auth-password',
  'secret',
  'apikey',
  'authtoken',
  'token',
  'xcloudnsauthpassword',
  'x-cloudns-auth-password',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-\s]/g, '');
}

function redactValue(value: unknown, secrets: readonly (string | undefined)[]): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    let out = value;
    for (const secret of secrets) {
      if (secret && secret.length > 0 && out.includes(secret)) {
        out = out.split(secret).join(REDACTED);
      }
    }
    return out;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, secrets));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (CREDENTIAL_KEYS.has(normalizeKey(key))) {
        out[key] = REDACTED;
      } else {
        out[key] = redactValue(child, secrets);
      }
    }
    return out;
  }
  return String(value);
}

export function redactText(text: string, secrets: readonly (string | undefined)[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0 && out.includes(secret)) {
      out = out.split(secret).join(REDACTED);
    }
  }
  return out;
}

/** Redact secrets, then truncate to maxChars. */
export function renderSafe(value: unknown, maxChars: number, secrets: readonly (string | undefined)[] = []): string {
  const redacted = redactValue(value, secrets);
  const text = typeof redacted === 'string' ? redacted : JSON.stringify(redacted, null, 2);
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…[truncated ${text.length - maxChars} chars]`;
}
