import { createHmac } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetGatewayLock } from '../config.js';
import {
  AUTH_ID_HEADER,
  AUTH_PASSWORD_HEADER,
  resolveHttpConfig,
  s2sSecretProblem,
  startHttpServer,
  StartupError,
  SUB_AUTH_ID_HEADER,
} from '../http.js';
import { S2S_HEADER } from '../s2s-verify.js';
import { resetToolsets } from '../tools/index.js';
import { always, FAKE_AUTH_ID, FAKE_PASSWORD, FAKE_S2S_SECRET, jsonResponse, mintS2sHeader, mockCloudns } from './helpers.js';

const servers: Server[] = [];

async function listen(): Promise<{ server: Server; port: number }> {
  resetToolsets();
  resetGatewayLock();
  const server = await startHttpServer({
    s2sSecret: FAKE_S2S_SECRET,
    host: '127.0.0.1',
    port: 0,
    authMode: 'gateway',
    allowedHosts: null,
  });
  servers.push(server);
  const addr = server.address() as AddressInfo;
  return { server, port: addr.port };
}

function post(
  port: number,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path: '/mcp',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'content-length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = text;
          try {
            json = JSON.parse(text);
          } catch {
            /* keep text */
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function gatewayHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    [S2S_HEADER]: mintS2sHeader(FAKE_S2S_SECRET),
    [AUTH_ID_HEADER]: FAKE_AUTH_ID,
    [AUTH_PASSWORD_HEADER]: FAKE_PASSWORD,
    ...extra,
  };
}

beforeEach(() => {
  resetToolsets();
  resetGatewayLock();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  resetToolsets();
  resetGatewayLock();
  while (servers.length) {
    const s = servers.pop();
    await new Promise<void>((resolve) => s!.close(() => resolve()));
  }
  for (const k of [
    'CONDUIT_S2S_SECRET',
    'AUTH_MODE',
    'MCP_ALLOW_INSECURE_DEV',
    'MCP_HTTP_HOST',
    'MCP_HTTP_PORT',
    'CLOUDNS_AUTH_ID',
    'CLOUDNS_AUTH_PASSWORD',
    'CLOUDNS_TOOL_TIERS',
  ]) {
    delete process.env[k];
  }
});

describe('HTTP startup fail-closed', () => {
  it('refuses empty CONDUIT_S2S_SECRET without insecure-dev', () => {
    delete process.env.CONDUIT_S2S_SECRET;
    expect(() => resolveHttpConfig()).toThrow(StartupError);
    expect(() => resolveHttpConfig()).toThrow(/CONDUIT_S2S_SECRET is empty/);
  });

  it('refuses known placeholder secrets', () => {
    process.env.CONDUIT_S2S_SECRET = 'replace-with-a-real-secret';
    expect(s2sSecretProblem(process.env.CONDUIT_S2S_SECRET)).toMatch(/placeholder/);
    expect(() => resolveHttpConfig()).toThrow(/placeholder/);
  });

  it('allows insecure-dev with empty secret only on loopback', () => {
    delete process.env.CONDUIT_S2S_SECRET;
    process.env.MCP_ALLOW_INSECURE_DEV = '1';
    process.env.MCP_HTTP_HOST = '0.0.0.0';
    process.env.AUTH_MODE = 'gateway';
    const cfg = resolveHttpConfig();
    expect(cfg.s2sSecret).toBe('');
    expect(cfg.host).toBe('127.0.0.1');
  });
});

describe('HTTP /health and /mcp auth', () => {
  it('serves unauthenticated /health', async () => {
    const { port, server } = await listen();
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({ hostname: '127.0.0.1', port, path: '/health' }, (res) => resolve(res.statusCode ?? 0));
      req.on('error', reject);
      req.end();
    });
    expect(status).toBe(200);
    void server;
  });

  it('rejects /mcp without X-Gateway-S2S', async () => {
    const { port } = await listen();
    const res = await post(port, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, {
      [AUTH_ID_HEADER]: FAKE_AUTH_ID,
      [AUTH_PASSWORD_HEADER]: FAKE_PASSWORD,
    });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.json)).toMatch(/X-Gateway-S2S/);
  });

  it('rejects /mcp with S2S but missing credential headers', async () => {
    const { port } = await listen();
    const res = await post(port, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, {
      [S2S_HEADER]: mintS2sHeader(FAKE_S2S_SECRET),
    });
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.json)).toMatch(/X-ClouDNS-Auth-Password/);
  });

  it('lists tools when S2S + gateway credentials are valid', async () => {
    mockCloudns([always(() => jsonResponse([]))]);
    const { port } = await listen();
    const res = await post(
      port,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      gatewayHeaders(),
    );
    expect(res.status).toBe(200);
    const body = res.json as { result?: { tools?: Array<{ name: string }> } };
    const names = body.result?.tools?.map((t) => t.name) ?? [];
    expect(names).toContain('cloudns_list_zones');
    expect(names).toContain('cloudns_delete_record');
  });

  it('does not fall back to env credentials in gateway mode', async () => {
    process.env.CLOUDNS_AUTH_ID = FAKE_AUTH_ID;
    process.env.CLOUDNS_AUTH_PASSWORD = FAKE_PASSWORD;
    const { port } = await listen();
    const res = await post(port, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, {
      [S2S_HEADER]: mintS2sHeader(FAKE_S2S_SECRET),
      // password missing on purpose
      [AUTH_ID_HEADER]: FAKE_AUTH_ID,
    });
    expect(res.status).toBe(401);
  });

  it('accepts sub-auth-id credentials', async () => {
    const { port } = await listen();
    const res = await post(
      port,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      {
        [S2S_HEADER]: mintS2sHeader(FAKE_S2S_SECRET),
        [SUB_AUTH_ID_HEADER]: '2002',
        [AUTH_PASSWORD_HEADER]: FAKE_PASSWORD,
      },
    );
    expect(res.status).toBe(200);
  });

  it('X-Conduit-Tool-Tiers can only narrow', async () => {
    const { port } = await listen();
    const narrowed = await post(
      port,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      gatewayHeaders({ 'x-conduit-tool-tiers': 'read' }),
    );
    const names = ((narrowed.json as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? []).map((t) => t.name);
    expect(names).toContain('cloudns_list_zones');
    expect(names).not.toContain('cloudns_delete_record');

    const empty = await post(
      port,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      gatewayHeaders({ 'x-conduit-tool-tiers': '' }),
    );
    expect(empty.status).toBe(200);
    expect((empty.json as { result?: { tools?: unknown[] } }).result?.tools).toEqual([]);
  });
});

describe('mint helper sanity', () => {
  it('HMAC format matches verify expectations', () => {
    const t = Math.floor(Date.now() / 1000);
    const hex = createHmac('sha256', FAKE_S2S_SECRET).update(`t=${t}`).digest('hex');
    expect(mintS2sHeader(FAKE_S2S_SECRET, t)).toBe(`t=${t},v1=${hex}`);
  });
});
