/**
 * v1 ClouDNS tools: zones list; records list/get/add/modify/delete.
 * Record types in scope: A, AAAA, MX, CNAME, TXT, CAA, SRV, NS.
 * Upstream host is fixed; tools never accept a base URL.
 */
import { cloudnsPost } from '../client.js';
import { ArgumentError } from '../types.js';
import type { ToolArgs, ToolDef } from './types.js';

const RECORD_TYPES = ['A', 'AAAA', 'MX', 'CNAME', 'TXT', 'CAA', 'SRV', 'NS'] as const;
const ROWS_PER_PAGE = [10, 20, 30, 50, 100] as const;
const TTL_VALUES = [60, 300, 900, 1800, 3600, 21600, 43200, 86400, 172800, 259200, 604800, 1209600, 2592000] as const;

function requireString(args: ToolArgs, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new ArgumentError(`Missing required string argument: ${key}`);
  return value.trim();
}

function optionalString(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ArgumentError(`Argument ${key} must be a string.`);
  const trimmed = value.trim();
  return trimmed.length ? trimmed : undefined;
}

function optionalRecordString(args: ToolArgs, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ArgumentError(`Argument ${key} must be a string.`);
  return value;
}

function requireInt(args: ToolArgs, key: string, min = 1): number {
  const value = args[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new ArgumentError(`Argument ${key} must be an integer >= ${min}.`);
  }
  return value;
}

function optionalInt(args: ToolArgs, key: string, min = 0): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new ArgumentError(`Argument ${key} must be an integer >= ${min}.`);
  }
  return value;
}

function requireRowsPerPage(args: ToolArgs, key = 'rows_per_page'): number {
  const value = requireInt(args, key, 1);
  if (!(ROWS_PER_PAGE as readonly number[]).includes(value)) {
    throw new ArgumentError(`Argument ${key} must be one of: ${ROWS_PER_PAGE.join(', ')}.`);
  }
  return value;
}

function optionalRowsPerPage(args: ToolArgs, key = 'rows_per_page'): number | undefined {
  const value = optionalInt(args, key, 1);
  if (value === undefined) return undefined;
  if (!(ROWS_PER_PAGE as readonly number[]).includes(value)) {
    throw new ArgumentError(`Argument ${key} must be one of: ${ROWS_PER_PAGE.join(', ')}.`);
  }
  return value;
}

function requireTtl(args: ToolArgs): number {
  const value = requireInt(args, 'ttl', 1);
  if (!(TTL_VALUES as readonly number[]).includes(value)) {
    throw new ArgumentError(`Argument ttl must be one of: ${TTL_VALUES.join(', ')}.`);
  }
  return value;
}

function requireRecordType(args: ToolArgs, key = 'type'): string {
  const value = requireString(args, key).toUpperCase();
  if (!(RECORD_TYPES as readonly string[]).includes(value)) {
    throw new ArgumentError(`Argument ${key} must be one of: ${RECORD_TYPES.join(', ')}.`);
  }
  return value;
}

function optionalRecordType(args: ToolArgs, key = 'type'): string | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return undefined;
  const upper = value.toUpperCase();
  if (!(RECORD_TYPES as readonly string[]).includes(upper)) {
    throw new ArgumentError(`Argument ${key} must be one of: ${RECORD_TYPES.join(', ')}.`);
  }
  return upper;
}

const closedObject = (properties: Record<string, object>, required: string[] = []) => ({
  type: 'object' as const,
  additionalProperties: false,
  properties,
  ...(required.length ? { required } : {}),
});

export const ALL_TOOL_DEFS: readonly ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'cloudns_list_zones',
      description:
        'List ClouDNS DNS zones accessible with the current API credentials. Pagination is required (page + rows_per_page). Optional search filters by zone name keyword.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: closedObject(
        {
          page: { type: 'integer', minimum: 1, description: 'Page number (1-based).' },
          rows_per_page: { type: 'integer', enum: [...ROWS_PER_PAGE], description: 'Results per page (10, 20, 30, 50, or 100).' },
          search: { type: 'string', description: 'Optional domain name, reverse zone, or keyword to search for.' },
          group_id: { type: 'integer', description: 'Optional zone group ID to filter by.' },
        },
        ['page', 'rows_per_page'],
      ),
    },
    handler: async (args) =>
      cloudnsPost('/dns/list-zones.json', {
        page: requireInt(args, 'page', 1),
        'rows-per-page': requireRowsPerPage(args),
        search: optionalString(args, 'search'),
        'group-id': optionalInt(args, 'group_id', 0),
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'cloudns_list_records',
      description:
        'List DNS records in a ClouDNS master zone. Supports optional host/type filters and pagination. Record types in scope: A, AAAA, MX, CNAME, TXT, CAA, SRV, NS.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: closedObject(
        {
          domain_name: { type: 'string', description: 'Zone domain name (or reverse zone).' },
          host: { type: 'string', description: 'Optional exact host/subdomain filter.' },
          host_like: { type: 'string', description: 'Optional non-exact host search (overrides host when set).' },
          type: { type: 'string', enum: [...RECORD_TYPES], description: 'Optional record type filter.' },
          page: { type: 'integer', minimum: 1, description: 'Optional page number (1-based).' },
          rows_per_page: { type: 'integer', enum: [...ROWS_PER_PAGE], description: 'Optional results per page.' },
          order_by: { type: 'string', enum: ['host', 'points-to'], description: 'Optional sort field.' },
          include_notes: { type: 'integer', enum: [0, 1], description: '1 to include record notes; 0 to omit.' },
        },
        ['domain_name'],
      ),
    },
    handler: async (args) => {
      const orderBy = optionalString(args, 'order_by');
      if (orderBy !== undefined && orderBy !== 'host' && orderBy !== 'points-to') {
        throw new ArgumentError('Argument order_by must be "host" or "points-to".');
      }
      const includeNotes = optionalInt(args, 'include_notes', 0);
      if (includeNotes !== undefined && includeNotes !== 0 && includeNotes !== 1) {
        throw new ArgumentError('Argument include_notes must be 0 or 1.');
      }
      return cloudnsPost('/dns/records.json', {
        'domain-name': requireString(args, 'domain_name'),
        host: optionalString(args, 'host'),
        'host-like': optionalString(args, 'host_like'),
        type: optionalRecordType(args, 'type'),
        page: optionalInt(args, 'page', 1),
        'rows-per-page': optionalRowsPerPage(args),
        'order-by': orderBy,
        'include-notes': includeNotes,
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'cloudns_get_record',
      description: 'Get details for one DNS record by zone domain name and record ID.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: closedObject(
        {
          domain_name: { type: 'string', description: 'Zone domain name (or reverse zone).' },
          record_id: { type: 'integer', minimum: 1, description: 'ClouDNS record ID (from list records).' },
        },
        ['domain_name', 'record_id'],
      ),
    },
    handler: async (args) =>
      cloudnsPost('/dns/get-record.json', {
        'domain-name': requireString(args, 'domain_name'),
        'record-id': requireInt(args, 'record_id', 1),
      }),
  },
  {
    tier: 'write',
    tool: {
      name: 'cloudns_add_record',
      description:
        'Add a DNS record to a ClouDNS master zone. Supported types: A, AAAA, MX, CNAME, TXT, CAA, SRV, NS. TTL must be a ClouDNS-supported value.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: closedObject(
        {
          domain_name: { type: 'string', description: 'Zone domain name (or reverse zone).' },
          type: { type: 'string', enum: [...RECORD_TYPES], description: 'Record type.' },
          host: { type: 'string', description: 'Host/subdomain (use @ for the zone apex).' },
          record: { type: 'string', description: 'Record value (IP, hostname, TXT content, etc.).' },
          ttl: { type: 'integer', enum: [...TTL_VALUES], description: 'TTL in seconds (ClouDNS allowlist).' },
          priority: { type: 'integer', minimum: 0, description: 'Priority for MX or SRV.' },
          weight: { type: 'integer', minimum: 0, description: 'Weight for SRV.' },
          port: { type: 'integer', minimum: 0, description: 'Port for SRV.' },
          caa_flag: { type: 'integer', enum: [0, 128], description: 'CAA flag: 0 non-critical or 128 critical.' },
          caa_type: {
            type: 'string',
            enum: ['issue', 'issuewild', 'iodef', 'issuemail', 'issuevmc', 'contactemail', 'contactphone'],
            description: 'CAA type.',
          },
          caa_value: { type: 'string', description: 'CAA value.' },
        },
        ['domain_name', 'type', 'host', 'ttl'],
      ),
    },
    handler: async (args) =>
      cloudnsPost('/dns/add-record.json', {
        'domain-name': requireString(args, 'domain_name'),
        'record-type': requireRecordType(args, 'type'),
        host: requireString(args, 'host'),
        record: optionalRecordString(args, 'record'),
        ttl: requireTtl(args),
        priority: optionalInt(args, 'priority', 0),
        weight: optionalInt(args, 'weight', 0),
        port: optionalInt(args, 'port', 0),
        caa_flag: optionalInt(args, 'caa_flag', 0),
        caa_type: optionalString(args, 'caa_type'),
        caa_value: optionalString(args, 'caa_value'),
      }),
  },
  {
    tier: 'write',
    tool: {
      name: 'cloudns_modify_record',
      description:
        'Modify an existing DNS record in a ClouDNS master zone. Record type cannot be changed. Requires domain_name, record_id, host, and ttl.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: closedObject(
        {
          domain_name: { type: 'string', description: 'Zone domain name (or reverse zone).' },
          record_id: { type: 'integer', minimum: 1, description: 'ClouDNS record ID.' },
          host: { type: 'string', description: 'Host/subdomain (use @ for the zone apex).' },
          record: { type: 'string', description: 'Updated record value.' },
          ttl: { type: 'integer', enum: [...TTL_VALUES], description: 'TTL in seconds (ClouDNS allowlist).' },
          priority: { type: 'integer', minimum: 0, description: 'Priority for MX or SRV.' },
          weight: { type: 'integer', minimum: 0, description: 'Weight for SRV.' },
          port: { type: 'integer', minimum: 0, description: 'Port for SRV.' },
          caa_flag: { type: 'integer', enum: [0, 128], description: 'CAA flag: 0 non-critical or 128 critical.' },
          caa_type: {
            type: 'string',
            enum: ['issue', 'issuewild', 'iodef', 'issuemail', 'issuevmc', 'contactemail', 'contactphone'],
            description: 'CAA type.',
          },
          caa_value: { type: 'string', description: 'CAA value.' },
        },
        ['domain_name', 'record_id', 'host', 'ttl'],
      ),
    },
    handler: async (args) =>
      cloudnsPost('/dns/mod-record.json', {
        'domain-name': requireString(args, 'domain_name'),
        'record-id': requireInt(args, 'record_id', 1),
        host: requireString(args, 'host'),
        record: optionalRecordString(args, 'record'),
        ttl: requireTtl(args),
        priority: optionalInt(args, 'priority', 0),
        weight: optionalInt(args, 'weight', 0),
        port: optionalInt(args, 'port', 0),
        caa_flag: optionalInt(args, 'caa_flag', 0),
        caa_type: optionalString(args, 'caa_type'),
        caa_value: optionalString(args, 'caa_value'),
      }),
  },
  {
    tier: 'write',
    tool: {
      name: 'cloudns_delete_record',
      description: 'Delete a DNS record from a ClouDNS master zone by domain name and record ID.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: closedObject(
        {
          domain_name: { type: 'string', description: 'Zone domain name (or reverse zone).' },
          record_id: { type: 'integer', minimum: 1, description: 'ClouDNS record ID to delete.' },
        },
        ['domain_name', 'record_id'],
      ),
    },
    handler: async (args) =>
      cloudnsPost('/dns/delete-record.json', {
        'domain-name': requireString(args, 'domain_name'),
        'record-id': requireInt(args, 'record_id', 1),
      }),
  },
];
