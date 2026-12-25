// Dual-framing MCP JSON-RPC 2.0 stdio transport (auto-detects newline-delimited JSON vs Content-Length headers).
// Guarantees stdout carries ONLY protocol messages; diagnostics go strictly to stderr.

import { runCancellable, stopOnSignals } from './cancel.js';

export function attachStdioTransport({ input = process.stdin, output = process.stdout, onMessage }) {
  let buffer = Buffer.alloc(0);
  let framing = 'newline'; // Switches automatically to 'content-length' if header framing is received.
  let chain = Promise.resolve();
  const calls = new Map(); // tool calls that run or wait for their turn: id -> AbortController

  const send = message => {
    const json = JSON.stringify(message);
    if (framing === 'content-length') {
      const len = Buffer.byteLength(json, 'utf8');
      output.write(`Content-Length: ${len}\r\n\r\n${json}`);
    } else {
      output.write(json + '\n');
    }
  };

  const dispatch = rawText => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    // Calls run one after another. These two cannot wait: a long render would leave the client without an answer.
    if (parsed?.method === 'notifications/cancelled') {
      calls.get(parsed.params?.requestId)?.abort();
      return;
    }
    if (parsed?.method === 'ping') {
      answer(parsed);
      return;
    }
    const call = new AbortController();
    if (parsed?.method === 'tools/call') calls.set(parsed.id, call);
    chain = chain.then(async () => {
      if (!call.signal.aborted) await answer(parsed, call.signal);
      if (calls.get(parsed?.id) === call) calls.delete(parsed.id);
    });
  };

  const answer = async (parsed, signal) => {
    try {
      const reply = await runCancellable(signal, () => onMessage(parsed));
      // The client has stopped waiting for a cancelled call.
      if (reply !== undefined && reply !== null && !signal?.aborted) send(reply);
    } catch (err) {
      if (parsed && parsed.id !== undefined && !signal?.aborted) {
        send({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32603, message: String(err?.message || err) }
        });
      }
    }
  };

  const pump = () => {
    while (buffer.length > 0) {
      // Skip leading blank CR/LF bytes between frames.
      let leading = 0;
      while (leading < buffer.length && (buffer[leading] === 0x0d || buffer[leading] === 0x0a)) leading++;
      if (leading > 0) buffer = buffer.subarray(leading);
      if (buffer.length === 0) break;

      // Detect Content-Length header framing.
      const headPreview = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
      if (/^content-length\s*:/i.test(headPreview)) {
        framing = 'content-length';
        const sepIdx = buffer.indexOf('\r\n\r\n');
        const altSep = sepIdx >= 0 ? sepIdx : buffer.indexOf('\n\n');
        const sepLen = sepIdx >= 0 ? 4 : 2;
        if (altSep < 0) break;
        const headers = buffer.subarray(0, altSep).toString('ascii');
        const m = /content-length\s*:\s*(\d+)/i.exec(headers);
        if (!m) {
          buffer = buffer.subarray(altSep + sepLen);
          continue;
        }
        const bodyLen = Number(m[1]);
        const frameEnd = altSep + sepLen + bodyLen;
        if (buffer.length < frameEnd) break;
        const payload = buffer.subarray(altSep + sepLen, frameEnd).toString('utf8');
        buffer = buffer.subarray(frameEnd);
        dispatch(payload);
        continue;
      }

      // Default: newline-delimited JSON-RPC (MCP 2025-06-18 stdio & Cindy worker protocol).
      const nl = buffer.indexOf(0x0a);
      if (nl < 0) break;
      const line = buffer.subarray(0, nl).toString('utf8');
      buffer = buffer.subarray(nl + 1);
      dispatch(line);
    }
  };

  input.on('data', chunk => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')]);
    pump();
  });

  input.on('end', () => {
    if (buffer.length > 0 && framing === 'newline') {
      const rest = buffer.toString('utf8').trim();
      buffer = Buffer.alloc(0);
      if (rest) dispatch(rest);
    }
  });

  if (input === process.stdin) {
    stopOnSignals(() => {
      for (const call of calls.values()) call.abort();
      return chain;
    });
  }

  return { send, flush: () => chain };
}
