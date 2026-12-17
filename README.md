# cloudns-mcp

WYRE MCP sidecar for the [ClouDNS DNS API](https://www.cloudns.net/wiki/article/42/).

Manages DNS zones and records for Conduit (customer: Zouling). There is no first-party ClouDNS MCP; third-party hosted MCPs are out of scope.

## Tools (v1)

| Tool | Sidecar filter tier | Notes |
| --- | --- | --- |
| `cloudns_list_zones` | read | Requires `page` + `rows_per_page` |
| `cloudns_list_records` | read | Optional host/type filters |
| `cloudns_get_record` | read | By `domain_name` + `record_id` |
| `cloudns_add_record` | write | A, AAAA, MX, CNAME, TXT, CAA, SRV, NS |
| `cloudns_modify_record` | write | Type cannot be changed |
| `cloudns_delete_record` | write | By `domain_name` + `record_id` |

Conduit catalog tiers come from TypeSafe **Jev** (`jev-latest`, 2026-12-16) in `tiers/jev-tiers.json`. Sidecar `CLOUDNS_TOOL_TIERS` filtering matches those ratings (`read` / `write`; delete is write, not admin).

## Auth

- API user: `auth-id` + `auth-password`
- Sub-user: `sub-auth-id` **or** `sub-auth-user` + `auth-password`
- Validate: `POST https://api.cloudns.net/login/login.json`
- Upstream host is fixed at `https://api.cloudns.net` (no base-URL header)

### Gateway mode (`AUTH_MODE=gateway`)

Per-request headers (no env fallback):

- `X-ClouDNS-Auth-Password` (required)
- exactly one of `X-ClouDNS-Auth-Id`, `X-ClouDNS-Sub-Auth-Id`, `X-ClouDNS-Sub-Auth-User`
- `X-Gateway-S2S` HMAC (required when `CONDUIT_S2S_SECRET` is set)

## HTTP

- `POST /mcp` — Streamable HTTP MCP (stateless JSON)
- `GET /health` — liveness only (unauthenticated)

Startup refuses an empty or placeholder `CONDUIT_S2S_SECRET` unless `MCP_ALLOW_INSECURE_DEV=1` (loopback only).

## Develop

```bash
npm ci
npm test
npm run build
MCP_ALLOW_INSECURE_DEV=1 AUTH_MODE=env CLOUDNS_AUTH_ID=… CLOUDNS_AUTH_PASSWORD=… npm run start:http
```

Never commit credentials, keys, or customer data.
