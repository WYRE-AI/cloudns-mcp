import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import type { CallToolResult } from '../tools/types.js';

export const FAKE_AUTH_ID = '1001';
export const FAKE_SUB_AUTH_ID = '2002';
export const FAKE_SUB_AUTH_USER = 'sub-user-test';
export const FAKE_PASSWORD = 'cloudns-test-password-not-real-xyz';
export const FAKE_ENV_PASSWORD = 'cloudns-env-password-must-not-be-used';
export const FAKE_S2S_SECRET = 'test-s2s-7Hq2Lw9Zr4Kx8Mv3Nb6Pc1Td5Fg0Yj';

export const API_BASE = 'https://api.cloudns.net';
export const TOOL_COUNT = 6;

export function textOf(result: CallToolResult): string {
  const block = result.content?.[0];
  if (!block || block.type !== 'text') throw new Error(`Expected text content, got ${JSON.stringify(block)}`);
  return block.text;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export function failedStatus(description: string): Response {
  return jsonResponse({ status: 'Failed', statusDescription: description });
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  redirect: RequestRedirect | undefined;
  body: string | undefined;
  form: URLSearchParams;
}

export type Route = (call: RecordedCall) => Response | undefined | Promise<Response | undefined>;

export function mockCloudns(routes: Route[] = []) {
  const calls: RecordedCall[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const call: RecordedCall = {
      method: init?.method ?? 'GET',
      url,
      headers,
      redirect: init?.redirect,
      body,
      form: new URLSearchParams(body ?? ''),
    };
    calls.push(call);
    for (const route of routes) {
      const response = await route(call);
      if (response) return response;
    }
    return new Response(`unmatched ${call.method} ${url.pathname}`, { status: 599 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function always(respond: (call: RecordedCall) => Response): Route {
  return (call) => respond(call);
}

export function mintS2sHeader(secret: string, unixSeconds = Math.floor(Date.now() / 1000)): string {
  const message = `t=${unixSeconds}`;
  const hex = createHmac('sha256', secret).update(message).digest('hex');
  return `${message},v1=${hex}`;
}
