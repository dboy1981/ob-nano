// Stops the work of one call: its child processes end and nothing it started is remembered. The signal travels with
// the async context, so the media code in between does not have to pass it along.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { NanoError } from './security.js';

const context = new AsyncLocalStorage();
const STOP_WITHIN_MS = 3000;

export const runCancellable = (signal, fn) => context.run(signal, fn);
export const cancelSignal = () => context.getStore();

// For code that carries on after a failed step: a cancelled step says nothing about the file or the machine.
export function throwIfCancelled() {
  if (cancelSignal()?.aborted) throw new NanoError('CANCELLED', '调用已取消');
}

// Ends a child and, on Windows, everything it started: Chocolatey, Scoop and Python venvs put a small launcher on PATH,
// and ending only that leaves the real program running with our pipes open.
export function endChild(child, signal = 'SIGKILL', { platform = process.platform, env = process.env, run = spawn } = {}) {
  const direct = () => { try { child.kill(signal); } catch {} };
  if (platform !== 'win32' || child.pid == null) return direct();
  const taskkill = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const killer = run(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  killer.once('error', direct);
  killer.once('close', code => { if (code !== 0) direct(); });
}

// Ends the child when the call is cancelled. SIGKILL, because a busy ffmpeg ignores SIGTERM.
export function killOnCancel(child) {
  const signal = cancelSignal();
  if (!signal) return child;
  const kill = () => endChild(child);
  if (signal.aborted) kill();
  else {
    signal.addEventListener('abort', kill, { once: true });
    child.once('close', () => signal.removeEventListener('abort', kill));
  }
  return child;
}

// Without this, ending the server or pressing Ctrl+C leaves ffmpeg running. stop() cancels the work and resolves once
// it has cleaned up; a second signal does not wait for that.
export function stopOnSignals(stop) {
  let stopping = false;
  for (const [name, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(name, async () => {
      if (stopping) process.exit(code);
      stopping = true;
      setTimeout(() => process.exit(code), STOP_WITHIN_MS);
      await stop();
      process.exit(code);
    });
  }
}
