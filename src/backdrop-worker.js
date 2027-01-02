// Worker thread for ob_fix backdrop: one RGB24 frame in, one RGBA frame out.
import { parentPort, workerData } from 'node:worker_threads';
import { createKeyer } from './backdrop-core.js';

const key = createKeyer(workerData);
parentPort.on('message', ({ id, frame }) => {
  const stats = {};
  const { buffer } = key(new Uint8Array(frame), stats);
  parentPort.postMessage({ id, rgba: buffer, weak: stats.weak }, [buffer]);
});
