/**
 * The only path to the ClouDNS API. The host is a compile-time constant
 * (https://api.cloudns.net); there is no base-URL header and no host allowlist
 * for callers to override. Requests are POST with application/x-www-form-
 * urlencoded so auth-password is never placed in a query string.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  AUTH_ID_ENV,
  AUTH_PASSWORD_ENV,
  isGatewayMode,
  maxUpstreamBytes,
  requestTimeoutMs,
  SUB_AUTH_ID_ENV,
  SUB_AUTH_USER_ENV,
} from './config.js';
import { ArgumentError, CloudnsApiError, CredentialError, type CloudnsCredentials } from './types.js';
import { VERSION } from './version.js';

export const CLOUDNS_API_BASE = 'https://api.cloudns.net';

const credentialStore = new AsyncLocalStorage<CloudnsCredentials>();
const callerSignal = new AsyncLocalStorage<AbortSignal>();

/** Runs fn with per-request credentials (gateway mode). */
export function runWithCredentials<T>(creds: CloudnsCredentials, fn: () => T): T {
  return credentialStore.run(creds, fn);
}

/** The per-request auth password in scope, if any. Used by the logger to redact it. */
export function scopedAuthPassword(): string | undefined {
  return credentialStore.getStore()?.authPassword.trim() || undefined;
}

export function runWithAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  return signal ? callerSignal.run(signal, fn) : fn();
}

function requestSignal(): AbortSignal {
  const timeout = AbortSignal.timeout(requestTimeoutMs());
  const caller = callerSignal.getStore();
  return caller ? AbortSignal.any([timeout, caller]) : timeout;
}

/** Counts which identity fields are non-empty. Exactly one is required. */
export function identityFieldCount(creds: Pick<CloudnsCredentials, 'authId' | 'subAuthId' | 'subAuthUser'>): number {
  return [creds.authId, creds.subAuthId, creds.subAuthUser].filter((v) => typeof v === 'string' && v.trim().length > 0).length;
}

/**
 * Validates credential shape. Messages never include the password or identity values.
 * Exactly one of auth-id / sub-auth-id / sub-auth-user, plus auth-password.
 */
export function validateCredentials(creds: CloudnsCredentials): CloudnsCredentials {
  const authPassword = creds.authPassword?.trim() ?? '';
  if (!authPassword) throw new CredentialError('Missing ClouDNS auth-password.');
  if (authPassword.length > 512) throw new CredentialError('ClouDNS auth-password is too long.');
  if (/[\r\n]/.test(authPassword)) throw new CredentialError('ClouDNS auth-password contains invalid characters.');

  const authId = creds.authId?.trim() || undefined;
  const subAuthId = creds.subAuthId?.trim() || undefined;
  const subAuthUser = creds.subAuthUser?.trim() || undefined;
  const count = identityFieldCount({ authId, subAuthId, subAuthUser });
  if (count === 0) {
    throw new CredentialError('Missing ClouDNS identity: provide auth-id, or sub-auth-id, or sub-auth-user.');
  }
  if (count > 1) {
    throw new CredentialError('Provide exactly one of auth-id, sub-auth-id, or sub-auth-user (not multiple).');
  }
  for (const [label, value] of [
    ['auth-id', authId],
    ['sub-auth-id', subAuthId],
    ['sub-auth-user', subAuthUser],
  ] as const) {
    if (!value) continue;
    if (value.length > 256) throw new CredentialError(`ClouDNS ${label} is too long.`);
    if (/[\r\n]/.test(value)) throw new CredentialError(`ClouDNS ${label} contains invalid characters.`);
  }
  return { authId, subAuthId, subAuthUser, authPassword };
}

/** Per-request credentials if in scope; otherwise CLOUDNS_* env, except in gateway mode. */
export function resolveCredentials(): CloudnsCredentials {
  const scoped = credentialStore.getStore();
  if (scoped) return validateCredentials(scoped);
  if (isGatewayMode()) {
    throw new CredentialError(
      'No ClouDNS credentials on this request. Gateway mode requires X-ClouDNS-Auth-Password and one of X-ClouDNS-Auth-Id, X-ClouDNS-Sub-Auth-Id, or X-ClouDNS-Sub-Auth-User.',
    );
  }
  return validateCredentials({
    authId: process.env[AUTH_ID_ENV],
    subAuthId: process.env[SUB_AUTH_ID_ENV],
    subAuthUser: process.env[SUB_AUTH_USER_ENV],
    authPassword: process.env[AUTH_PASSWORD_ENV] ?? '',
  });
}

/** Allowed JSON API paths under https://api.cloudns.net (leading slash, no host). */
const ALLOWED_PATHS = new Set([
  '/login/login.json',
  '/dns/list-zones.json',
  '/dns/records.json',
  '/dns/get-record.json',
  '/dns/add-record.json',
  '/dns/mod-record.json',
  '/dns/delete-record.json',
]);

export function buildUrl(path: string): URL {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://') || path.includes('..')) {
    throw new ArgumentError('Refusing to call a path outside the ClouDNS API.');
  }
  if (!ALLOWED_PATHS.has(path)) {
    throw new ArgumentError('Refusing to call an undeclared ClouDNS API path.');
  }
  const url = new URL(path, CLOUDNS_API_BASE);
  if (url.origin !== CLOUDNS_API_BASE || url.pathname !== path) {
    throw new ArgumentError('Refusing to call a path outside the ClouDNS API.');
  }
  return url;
}

function authFormFields(creds: CloudnsCredentials): Record<string, string> {
  const v = validateCredentials(creds);
  const fields: Record<string, string> = { 'auth-password': v.authPassword };
  if (v.authId) fields['auth-id'] = v.authId;
  else if (v.subAuthId) fields['sub-auth-id'] = v.subAuthId;
  else if (v.subAuthUser) fields['sub-auth-user'] = v.subAuthUser;
  return fields;
}

export type FormFields = Record<string, string | number | undefined>;

function encodeForm(fields: FormFields): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    params.set(key, String(value));
  }
  return params.toString();
}

function isFailedStatus(body: unknown): body is { status: string; statusDescription?: string } {
  return (
    !!body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    typeof (body as { status?: unknown }).status === 'string' &&
    (body as { status: string }).status.toLowerCase() === 'failed'
  );
}

async function readBody(res: Response): Promise<unknown> {
  const max = maxUpstreamBytes();
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new CloudnsApiError('ClouDNS response body exceeds the configured size limit.', res.status);
  }
  const reader = res.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        throw new CloudnsApiError('ClouDNS response body exceeds the configured size limit.', res.status);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof CloudnsApiError) throw error;
    throw new CloudnsApiError('ClouDNS response body could not be read.', res.status);
  }
  const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CloudnsApiError('ClouDNS returned a non-JSON response.', res.status);
  }
}

/**
 * POST to a fixed ClouDNS JSON endpoint with form-encoded auth + params.
 * Never accepts a caller-supplied base URL.
 */
export async function cloudnsPost(path: string, fields: FormFields = {}, creds: CloudnsCredentials = resolveCredentials()): Promise<unknown> {
  const url = buildUrl(path);
  const body = encodeForm({ ...authFormFields(creds), ...fields });
  const signal = requestSignal();
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': `cloudns-mcp/${VERSION}`,
      },
      body,
      redirect: 'manual',
      signal,
    });
  } catch (err) {
    const aborted = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw aborted
      ? new CloudnsApiError('The ClouDNS API request timed out or was cancelled.')
      : new CloudnsApiError('Could not reach the ClouDNS API (network error).');
  }

  if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
    await res.body?.cancel().catch(() => undefined);
    throw new CloudnsApiError('ClouDNS returned an unexpected redirect.', res.status);
  }

  const parsed = await readBody(res);

  if (!res.ok) {
    const desc =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof (parsed as { statusDescription?: unknown }).statusDescription === 'string'
        ? (parsed as { statusDescription: string }).statusDescription
        : `ClouDNS API HTTP ${res.status}`;
    throw new CloudnsApiError(desc, res.status);
  }

  if (isFailedStatus(parsed)) {
    throw new CloudnsApiError(parsed.statusDescription || 'ClouDNS API request failed.', res.status);
  }

  return parsed;
}

/** Validate credentials with POST /login/login.json. */
export async function validateLogin(creds: CloudnsCredentials = resolveCredentials()): Promise<unknown> {
  return cloudnsPost('/login/login.json', {}, creds);
}

/** Test-only: clear ALS state helpers if needed later. */
export function __testOnlyAllowedPaths(): ReadonlySet<string> {
  return ALLOWED_PATHS;
}
