// Never let a developer's real credentials or mode leak into the suite.
for (const key of [
  'CLOUDNS_AUTH_ID',
  'CLOUDNS_SUB_AUTH_ID',
  'CLOUDNS_SUB_AUTH_USER',
  'CLOUDNS_AUTH_PASSWORD',
  'AUTH_MODE',
  'CLOUDNS_TOOL_TIERS',
  'CONDUIT_S2S_SECRET',
  'MCP_ALLOW_INSECURE_DEV',
  'MCP_HTTP_HOST',
  'MCP_HTTP_PORT',
]) {
  delete process.env[key];
}
