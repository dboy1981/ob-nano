import { fileURLToPath } from 'node:url';

export const name = 'ob-nano';
export const inject = ['mcpManager'];

export function apply(ctx) {
  // Thin adapter: registers the exact same stateless cross-platform stdio MCP server.
  ctx.mcpManager.register('ob-nano', {
    transport: 'stdio',
    command: process.execPath,
    args: ['--no-warnings', fileURLToPath(new URL('../../bin/ob-nano.js', import.meta.url)), 'mcp'],
    env: { ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}), OB_CALL_LIMIT_SEC: '300' },
    toolCallTimeoutMs: 300_000
  });
}
