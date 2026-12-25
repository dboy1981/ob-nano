// Stands in front of OB-Nano and writes one line per tool call, so any agent can be measured the same way.
//   node record.js <log.jsonl> mcp                      a stdio MCP server
//   node record.js <log.jsonl> call <tool> <args|->     the command line
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleRpcMessage } from '../../src/mcp-server.js';
import { attachStdioTransport } from '../../src/stdio.js';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'ob-nano.js');
const [log, mode, ...rest] = process.argv.slice(2);

function note(tool, args, started, reply, error) {
  let pending = false;
  try { pending = JSON.parse(reply)?.pending === true; } catch {}
  fs.appendFileSync(log, JSON.stringify({
    tool, args: crypto.createHash('sha1').update(args).digest('hex').slice(0, 12), bytesIn: Buffer.byteLength(args), bytesOut: Buffer.byteLength(reply || error || ''),
    ms: Date.now() - started, ...(pending && { pending }), ...(error && { error: error.slice(0, 300) })
  }) + '\n');
}

if (mode === 'mcp') {
  attachStdioTransport({
    onMessage: async msg => {
      const started = Date.now();
      const reply = await handleRpcMessage(msg);
      if (msg?.method === 'tools/call') {
        const text = reply.result?.content?.[0]?.text ?? '';
        const failed = reply.error || reply.result?.isError;
        note(msg.params?.name, JSON.stringify(msg.params?.arguments ?? {}), started, failed ? '' : text, failed ? reply.error?.message || text : '');
      }
      return reply;
    }
  });
} else if (mode === 'call' && rest.length >= 2) {
  const [tool, file, ...flags] = rest;
  const args = fs.readFileSync(file === '-' ? 0 : file, 'utf8');
  const started = Date.now();
  const child = spawn(process.execPath, ['--no-warnings', BIN, 'call', tool, '-', ...flags], { stdio: ['pipe', 'pipe', 'pipe'] });
  const out = [];
  const err = [];
  child.stdout.on('data', d => { out.push(d); process.stdout.write(d); });
  child.stderr.on('data', d => { err.push(d); process.stderr.write(d); });
  child.stdin.on('error', () => {});
  child.stdin.end(args);
  child.on('close', code => {
    const reply = Buffer.concat(out).toString('utf8').trim();
    // Exit code 1 with a reply means "found problems", which is an answer.
    note(tool, args.trim(), started, reply, reply ? '' : Buffer.concat(err).toString('utf8').trim() || `exit ${code}`);
    process.exitCode = code ?? 1;
  });
} else {
  console.error('用法：record.js <log.jsonl> mcp | call <tool> <args.json|-> [--finish]');
  process.exitCode = 1;
}
