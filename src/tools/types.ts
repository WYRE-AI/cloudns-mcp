import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolTier } from '../config.js';
import type { CloudnsCredentials } from '../types.js';

export type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type ToolArgs = Record<string, unknown>;

export interface ToolDef {
  /** Sidecar filter tier (CLOUDNS_TOOL_TIERS); must match jev_tier in tiers/jev-tiers.json. */
  tier: ToolTier;
  tool: Tool;
  handler: (args: ToolArgs, creds: CloudnsCredentials) => Promise<unknown>;
}
