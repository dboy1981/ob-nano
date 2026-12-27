// Where a picture stands still. Every cell of a small grid is compared on its own with the frame the picture last
// settled on, so a talking mouth counts as movement and slow moves add up. FFmpeg's freezedetect averages whole
// frames instead: it takes a locked shot in which only a mouth moves for frozen.
export const STILL_GRID = 64;
export const STILL_FILTER = `scale=${STILL_GRID}:${STILL_GRID}:flags=area,format=yuv420p,extractplanes=y`;
// Still: no cell changed by `step` brightness levels (of 255) for `sec` seconds. Encoders sharpen a held picture bit by
// bit: by two levels within the first second, by three later on. A slow push stays below that only for a moment, and a
// mouth 2% as wide as the frame already changes its cell by seven.
const RULES = [{ step: 3, sec: 0.7 }, { step: 4, sec: 1.2 }];
const SETTLING = 0.35; // the first picture of a file gets sharper, too

const round = t => Number(t.toFixed(3));

function differs(frame, settled, step) {
  for (let k = 0; k < frame.length; k++) if (Math.abs(frame[k] - settled[k]) >= step) return true;
  return false;
}

// Feed it the bytes of STILL_FILTER frames at a constant rate, in chunks of any size.
export function createStillReader({ fps, onFrame }) {
  const size = STILL_GRID * STILL_GRID;
  const samples = []; // brightness of every frame: { t, y }
  const found = [];
  const watches = RULES.map(rule => ({ ...rule, settled: null, since: 0 }));
  const close = ({ since, sec }, t) => { if (t - since >= sec) found.push([round(since), round(t)]); };
  let rest = new Uint8Array(0);
  return {
    push(chunk) {
      let bytes = chunk;
      if (rest.length) {
        bytes = new Uint8Array(rest.length + chunk.length);
        bytes.set(rest);
        bytes.set(chunk, rest.length);
      }
      let at = 0;
      for (; bytes.length - at >= size; at += size) {
        const frame = bytes.slice(at, at + size);
        const t = samples.length / fps;
        onFrame?.(frame, t);
        for (const watch of watches) {
          if (watch.settled && !differs(frame, watch.settled, watch.step)) continue;
          close(watch, t);
          watch.settled = frame;
          watch.since = t;
        }
        let sum = 0;
        for (const y of frame) sum += y;
        samples.push({ t, y: sum / size });
      }
      rest = bytes.slice(at);
    },
    // still: [from, to] in seconds. Ranges that only touch have a movement between them.
    finish(duration) {
      for (const watch of watches) if (watch.settled) close(watch, Math.max(watch.since, duration));
      const still = [];
      for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
        if (from < still.at(-1)?.[1]) still.at(-1)[1] = Math.max(still.at(-1)[1], to);
        else still.push([from, to]);
      }
      if (still[0]?.[0] <= SETTLING) still[0][0] = 0;
      return { samples, still };
    }
  };
}
