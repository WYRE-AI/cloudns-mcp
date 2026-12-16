import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { resolveCredentials, runWithAbortSignal, scopedAuthPassword } from '../client.js';
import { ALL_TIERS, maxResponseChars, parseToolTiers, TOOL_TIERS_ENV, type ToolTier } from '../config.js';
import { renderSafe } from '../redact.js';
import { ArgumentError, CloudnsApiError, CredentialError } from '../types.js';
import { logger } from '../utils/logger.js';
import { ALL_TOOL_DEFS } from './catalog.js';
import type { CallToolResult, ToolArgs, ToolDef } from './types.js';

export { ALL_TOOL_DEFS } from './catalog.js';

export interface Toolset {
  tiers: ReadonlySet<ToolTier>;
  tools: Tool[];
  dispatch: (name: string, args: unknown, signal?: AbortSignal) => Promise<CallToolResult>;
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

/** Keeps only arguments declared in the tool's input schema. */
export function pickDeclaredArgs(tool: Tool, args: unknown): ToolArgs {
  const declared = Object.keys(tool.inputSchema.properties ?? {});
  const source = args && typeof args === 'object' && !Array.isArray(args) ? (args as ToolArgs) : {};
  const out: ToolArgs = {};
  for (const key of declared) {
    if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

function isKnownError(err: unknown): err is Error {
  return err instanceof ArgumentError || err instanceof CredentialError || err instanceof CloudnsApiError;
}

function describeError(err: unknown): string {
  if (err instanceof CloudnsApiError) {
    return err.status ? `${err.message} (HTTP ${err.status})` : err.message;
  }
  if (isKnownError(err)) return err.message;
  return 'Unexpected internal error while calling the ClouDNS API.';
}

export function buildToolset(tiers: ReadonlySet<ToolTier>): Toolset {
  const enabled = ALL_TOOL_DEFS.filter((d) => tiers.has(d.tier));
  const byName = new Map(enabled.map((d) => [d.tool.name, d]));
  const tools = enabled.map((d) => d.tool);

  async function dispatch(name: string, rawArgs: unknown, signal?: AbortSignal): Promise<CallToolResult> {
    const def = byName.get(name);
    if (!def || !tiers.has(def.tier)) return errorResult(`Unknown tool: ${name}`);

    const started = Date.now();
    let password: string | undefined;
    try {
      const creds = resolveCredentials();
      password = creds.authPassword;
      const value = await runWithAbortSignal(signal, () => def.handler(pickDeclaredArgs(def.tool, rawArgs), creds));
      logger.info('Tool call succeeded', { tool: name, ms: Date.now() - started });
      return { content: [{ type: 'text', text: renderSafe(value, maxResponseChars(), [password, scopedAuthPassword()]) }] };
    } catch (err) {
      logger.warn('Tool call failed', {
        tool: name,
        ms: Date.now() - started,
        status: err instanceof CloudnsApiError ? err.status : undefined,
        errorType: err instanceof Error ? err.constructor.name : typeof err,
      });
      if (!isKnownError(err)) {
        logger.error('Unexpected tool error', { tool: name, error: renderSafe(String(err), 500, [password, scopedAuthPassword()]) });
      }
      return errorResult(renderSafe(describeError(err), 4000, [password, scopedAuthPassword()]));
    }
  }

  return { tiers, tools, dispatch };
}

let defaultToolset: Toolset | undefined;
const toolsetCache = new Map<string, Toolset>();

export function getDefaultToolset(): Toolset {
  defaultToolset ??= buildToolset(parseToolTiers(process.env[TOOL_TIERS_ENV]));
  return defaultToolset;
}

export function toolsetForTiers(requested: ReadonlySet<ToolTier>): Toolset {
  const base = getDefaultToolset();
  const tiers = ALL_TIERS.filter((t) => base.tiers.has(t) && requested.has(t));
  if (tiers.length === base.tiers.size) return base;
  const key = tiers.join(',');
  let toolset = toolsetCache.get(key);
  if (!toolset) {
    toolset = buildToolset(new Set(tiers));
    toolsetCache.set(key, toolset);
  }
  return toolset;
}

/** Test-only. */
export function resetToolsets(): void {
  defaultToolset = undefined;
  toolsetCache.clear();
}

export type { ToolDef };
