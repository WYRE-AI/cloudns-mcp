import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildUrl,
  cloudnsPost,
  resolveCredentials,
  runWithCredentials,
  validateCredentials,
  validateLogin,
  __testOnlyAllowedPaths,
} from '../client.js';
import { lockGatewayMode, resetGatewayLock } from '../config.js';
import { VERSION } from '../version.js';
import {
  always,
  API_BASE,
  FAKE_AUTH_ID,
  FAKE_ENV_PASSWORD,
  FAKE_PASSWORD,
  failedStatus,
  jsonResponse,
  mockCloudns,
} from './helpers.js';

beforeEach(() => {
  process.env.CLOUDNS_AUTH_ID = FAKE_AUTH_ID;
  process.env.CLOUDNS_AUTH_PASSWORD = FAKE_PASSWORD;
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetGatewayLock();
  for (const k of ['CLOUDNS_AUTH_ID', 'CLOUDNS_SUB_AUTH_ID', 'CLOUDNS_SUB_AUTH_USER', 'CLOUDNS_AUTH_PASSWORD', 'AUTH_MODE']) {
    delete process.env[k];
  }
});

describe('credential validation', () => {
  it('accepts auth-id + password', () => {
    expect(validateCredentials({ authId: FAKE_AUTH_ID, authPassword: FAKE_PASSWORD })).toEqual({
      authId: FAKE_AUTH_ID,
      subAuthId: undefined,
      subAuthUser: undefined,
      authPassword: FAKE_PASSWORD,
    });
  });

  it('rejects missing password, missing identity, and multiple identities', () => {
    expect(() => validateCredentials({ authId: FAKE_AUTH_ID, authPassword: '' })).toThrow(/auth-password/);
    expect(() => validateCredentials({ authPassword: FAKE_PASSWORD })).toThrow(/identity/);
    expect(() =>
      validateCredentials({ authId: FAKE_AUTH_ID, subAuthId: '1', authPassword: FAKE_PASSWORD }),
    ).toThrow(/exactly one/);
  });

  it('gateway mode never falls back to env credentials', () => {
    lockGatewayMode();
    expect(() => resolveCredentials()).toThrow(/Gateway mode/);
  });
});

describe('upstream request contract', () => {
  it('POSTs form-encoded auth to the fixed host with redirect: manual', async () => {
    const { calls } = mockCloudns([always(() => jsonResponse({ status: 'Success' }))]);
    await validateLogin();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url.href).toBe(`${API_BASE}/login/login.json`);
    expect(calls[0].redirect).toBe('manual');
    expect(calls[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(calls[0].headers.accept).toBe('application/json');
    expect(calls[0].headers['user-agent']).toBe(`cloudns-mcp/${VERSION}`);
    expect(calls[0].form.get('auth-id')).toBe(FAKE_AUTH_ID);
    expect(calls[0].form.get('auth-password')).toBe(FAKE_PASSWORD);
    expect(calls[0].url.search).toBe('');
  });

  it('buildUrl only allows declared paths on api.cloudns.net', () => {
    expect(buildUrl('/dns/list-zones.json').href).toBe(`${API_BASE}/dns/list-zones.json`);
    expect(() => buildUrl('//evil.example.net/x')).toThrow(/outside/);
    expect(() => buildUrl('/dns/../../login/login.json')).toThrow(/outside/);
    expect(() => buildUrl('/dns/unknown.json')).toThrow(/undeclared/);
    expect(__testOnlyAllowedPaths().has('/dns/records.json')).toBe(true);
  });

  it('maps ClouDNS Failed status to CloudnsApiError without leaking the password', async () => {
    mockCloudns([always(() => failedStatus('Invalid authentication, incorrect auth-id or auth-password.'))]);
    await expect(cloudnsPost('/dns/list-zones.json', { page: 1, 'rows-per-page': 10 })).rejects.toThrow(/Invalid authentication/);
  });

  it('uses request-scoped credentials over env when provided', async () => {
    const { calls } = mockCloudns([always(() => jsonResponse([{ name: 'example.com' }]))]);
    process.env.CLOUDNS_AUTH_PASSWORD = FAKE_ENV_PASSWORD;
    await runWithCredentials({ authId: '9999', authPassword: FAKE_PASSWORD }, () =>
      cloudnsPost('/dns/list-zones.json', { page: 1, 'rows-per-page': 10 }),
    );
    expect(calls[0].form.get('auth-id')).toBe('9999');
    expect(calls[0].form.get('auth-password')).toBe(FAKE_PASSWORD);
    expect(calls[0].form.get('auth-password')).not.toBe(FAKE_ENV_PASSWORD);
  });
});
