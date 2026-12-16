import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_TIERS, parseToolTiers, type ToolTier } from '../config.js';
import { ALL_TOOL_DEFS, buildToolset, pickDeclaredArgs, resetToolsets } from '../tools/index.js';
import { always, FAKE_AUTH_ID, FAKE_PASSWORD, jsonResponse, mockCloudns, textOf, TOOL_COUNT } from './helpers.js';

const JEV_TIERS_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tiers', 'jev-tiers.json');

beforeEach(() => {
  process.env.CLOUDNS_AUTH_ID = FAKE_AUTH_ID;
  process.env.CLOUDNS_AUTH_PASSWORD = FAKE_PASSWORD;
  resetToolsets();
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetToolsets();
  for (const k of ['CLOUDNS_AUTH_ID', 'CLOUDNS_AUTH_PASSWORD', 'CLOUDNS_TOOL_TIERS', 'AUTH_MODE']) delete process.env[k];
});

describe('tool catalog', () => {
  it(`exposes exactly ${TOOL_COUNT} tools with closed schemas`, () => {
    expect(ALL_TOOL_DEFS).toHaveLength(TOOL_COUNT);
    const names = ALL_TOOL_DEFS.map((d) => d.tool.name);
    expect(new Set(names).size).toBe(TOOL_COUNT);
    expect(names).toEqual([
      'cloudns_list_zones',
      'cloudns_list_records',
      'cloudns_get_record',
      'cloudns_add_record',
      'cloudns_modify_record',
      'cloudns_delete_record',
    ]);
    for (const d of ALL_TOOL_DEFS) {
      expect(d.tool.inputSchema.additionalProperties, d.tool.name).toBe(false);
      expect(d.tool.name.startsWith('cloudns_')).toBe(true);
    }
  });

  it('read tools are annotated read-only; write tools are not', () => {
    for (const d of ALL_TOOL_DEFS.filter((x) => x.tier === 'read')) {
      expect(d.tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    for (const d of ALL_TOOL_DEFS.filter((x) => x.tier === 'write')) {
      expect(d.tool.annotations?.readOnlyHint).toBe(false);
    }
  });

  it('defaults to read+write and rejects unknown / admin tiers loudly', () => {
    expect([...parseToolTiers(undefined)].sort()).toEqual(['read', 'write']);
    expect(() => parseToolTiers('read,admin')).toThrow(/Invalid CLOUDNS_TOOL_TIERS/);
  });

  it('runtime tool tiers match classified Jev ratings', () => {
    const doc = JSON.parse(readFileSync(JEV_TIERS_PATH, 'utf8')) as {
      status: string;
      jev_model: string;
      run_at: string;
      tools: Array<{ name: string; jev_status: string; jev_tier: ToolTier; sidecar_filter_tier: ToolTier }>;
    };
    expect(doc.status).toBe('classified-jev');
    expect(doc.jev_model).toBe('jev-latest');
    expect(doc.run_at).toBe('2026-12-16');
    expect(doc.tools).toHaveLength(TOOL_COUNT);
    for (const row of doc.tools) {
      expect(row.jev_status, row.name).toBe('classified-jev');
      expect(row.sidecar_filter_tier, row.name).toBe(row.jev_tier);
      const def = ALL_TOOL_DEFS.find((d) => d.tool.name === row.name);
      expect(def, row.name).toBeDefined();
      expect(def!.tier, row.name).toBe(row.jev_tier);
    }
  });

  it('pickDeclaredArgs drops undeclared fields including baseUrl', () => {
    const tool = ALL_TOOL_DEFS.find((d) => d.tool.name === 'cloudns_list_zones')!.tool;
    expect(pickDeclaredArgs(tool, { page: 1, rows_per_page: 10, baseUrl: 'https://evil.example' })).toEqual({
      page: 1,
      rows_per_page: 10,
    });
  });
});

describe('tool dispatch with mocked upstream', () => {
  it('list zones posts required pagination params', async () => {
    const { calls } = mockCloudns([always(() => jsonResponse([{ name: 'example.com', type: 'master' }]))]);
    const res = await buildToolset(new Set(ALL_TIERS)).dispatch('cloudns_list_zones', { page: 1, rows_per_page: 10 });
    expect(res.isError, textOf(res)).toBeFalsy();
    expect(calls[0].url.pathname).toBe('/dns/list-zones.json');
    expect(calls[0].form.get('page')).toBe('1');
    expect(calls[0].form.get('rows-per-page')).toBe('10');
  });

  it('list/get/add/modify/delete records hit the expected endpoints', async () => {
    const { calls } = mockCloudns([always(() => jsonResponse({ status: 'Success', statusDescription: 'ok' }))]);
    const ts = buildToolset(new Set(ALL_TIERS));

    await ts.dispatch('cloudns_list_records', { domain_name: 'example.com', type: 'A' });
    await ts.dispatch('cloudns_get_record', { domain_name: 'example.com', record_id: 42 });
    await ts.dispatch('cloudns_add_record', {
      domain_name: 'example.com',
      type: 'A',
      host: 'www',
      record: '203.0.113.10',
      ttl: 3600,
    });
    await ts.dispatch('cloudns_modify_record', {
      domain_name: 'example.com',
      record_id: 42,
      host: 'www',
      record: '203.0.113.11',
      ttl: 3600,
    });
    await ts.dispatch('cloudns_delete_record', { domain_name: 'example.com', record_id: 42 });

    expect(calls.map((c) => c.url.pathname)).toEqual([
      '/dns/records.json',
      '/dns/get-record.json',
      '/dns/add-record.json',
      '/dns/mod-record.json',
      '/dns/delete-record.json',
    ]);
    expect(calls[2].form.get('record-type')).toBe('A');
    expect(calls[3].form.get('record-id')).toBe('42');
    expect(calls[4].form.get('record-id')).toBe('42');
  });

  it('narrowing to read hides write tools', async () => {
    const ts = buildToolset(new Set(['read'] as const));
    expect(ts.tools.map((t) => t.name)).toEqual(['cloudns_list_zones', 'cloudns_list_records', 'cloudns_get_record']);
    const res = await ts.dispatch('cloudns_delete_record', { domain_name: 'example.com', record_id: 1 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Unknown tool/);
  });

  it('rejects invalid TTL / record type without calling upstream', async () => {
    const { calls } = mockCloudns([always(() => jsonResponse({}))]);
    const ts = buildToolset(new Set(ALL_TIERS));
    const badTtl = await ts.dispatch('cloudns_add_record', {
      domain_name: 'example.com',
      type: 'A',
      host: 'www',
      record: '1.2.3.4',
      ttl: 123,
    });
    expect(badTtl.isError).toBe(true);
    expect(textOf(badTtl)).toMatch(/ttl/);
    expect(calls).toHaveLength(0);
  });
});
