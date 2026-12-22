// Thin Cindy mcp-stdio worker delegating directly to the shared OB-Nano MCP server.
'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const runtime = path.join(__dirname, 'ob-nano');
const load = rel => import(pathToFileURL(path.join(runtime, rel)).href);

(async () => {
  const [{ handleRpcMessage }, { attachStdioTransport }] = await Promise.all([
    load('src/mcp-server.js'),
    load('src/stdio.js')
  ]);
  attachStdioTransport({ input: process.stdin, output: process.stdout, onMessage: handleRpcMessage });
})().catch(err => {
  process.stderr.write('[ob-nano] worker failed: ' + String(err && err.stack || err) + '\n');
  process.exit(1);
});
