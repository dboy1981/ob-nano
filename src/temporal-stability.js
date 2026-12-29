// Pure, zero-dependency temporal stability analyzer for single-pass luma frame streams.
// Consumes 64x64 grayscale frames (Uint8Array) already decoded by STILL_FILTER to detect
// subtle brightness flicker (missed by harsh flash thresholds) and mid-motion frame drops/stutter.

const round = (n, digits = 3) => Number(Number(n).toFixed(digits));

const SUBTLE_STEP_MIN = 6;       // luma step (0-255) that reads as noticeable exposure/shader flicker
const SUBTLE_WINDOW_SEC = 1.0;   // time window for alternating oscillation
const SUBTLE_REVERSALS = 4;      // at least 4 sign flips (>= 2 full up-down cycles) inside 1.0s
const SUBTLE_MAX_GAP_SEC = 0.4;  // consecutive flips must stay close in time

const DROP_MAD_MAX = 0.12;       // near-identical consecutive frame (duplicate / dropped frame)
const ACTIVE_MAD_MIN = 1.8;      // surrounding frames clearly in motion
const MIN_MOVING_FRAMES = 12;    // ignore very short clips or near-static talking heads
const MIN_DROP_RUNS = 3;         // require repeated drops, never a single incidental frame
const MIN_DROP_RATIO = 0.08;     // at least 8% of moving transitions stuttered

export function analyzeTemporalSequence(frames, { fps = 24 } = {}) {
  const reader = createTemporalReader({ fps });
  for (let i = 0; i < frames.length; i++) {
    reader.push(frames[i], i / fps);
  }
  return reader.finish();
}

export function createTemporalReader({ fps = 24 } = {}) {
  const safeFps = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 24;
  let prev = null;
  let prevMean = null;
  const steps = []; // { t, dy, mad }

  return {
    push(frame, t) {
      if (!frame || frame.length === 0) return;
      let sum = 0;
      for (let i = 0; i < frame.length; i++) sum += frame[i];
      const mean = sum / frame.length;
      if (prev && prev.length === frame.length) {
        let absSum = 0;
        for (let i = 0; i < frame.length; i++) absSum += Math.abs(frame[i] - prev[i]);
        steps.push({
          t: Number.isFinite(Number(t)) ? Number(t) : (steps.length + 1) / safeFps,
          dy: mean - prevMean,
          mad: absSum / frame.length
        });
      }
      prev = frame;
      prevMean = mean;
    },

    finish() {
      if (steps.length < 4) {
        return { subtleFlicker: null, stutter: null };
      }

      // 1. Subtle alternating luma flicker: track sign reversals of significant per-frame steps.
      const flips = [];
      let lastDir = 0;
      let lastT = -Infinity;
      for (const s of steps) {
        if (Math.abs(s.dy) < SUBTLE_STEP_MIN) continue;
        const dir = s.dy > 0 ? 1 : -1;
        if (lastDir !== 0 && dir !== lastDir && s.t - lastT <= SUBTLE_MAX_GAP_SEC + 1e-6) {
          flips.push({ t: s.t, amp: Math.abs(s.dy) });
        }
        lastDir = dir;
        lastT = s.t;
      }
      let subtleFlicker = null;
      for (let i = 0; i + SUBTLE_REVERSALS <= flips.length; i++) {
        const endIdx = i + SUBTLE_REVERSALS - 1;
        if (flips[endIdx].t - flips[i].t <= SUBTLE_WINDOW_SEC + 1e-6) {
          let maxStep = 0;
          let end = endIdx;
          while (end + 1 < flips.length && flips[end + 1].t - flips[end].t <= SUBTLE_MAX_GAP_SEC + 1e-6) {
            end++;
          }
          for (let j = i; j <= end; j++) maxStep = Math.max(maxStep, flips[j].amp);
          subtleFlicker = {
            range: [round(flips[i].t, 3), round(flips[end].t, 3)],
            swings: end - i + 1,
            maxStep: round(maxStep, 1)
          };
          break;
        }
      }

      // 2. Mid-motion frame drops / stutter: isolated 1-2 frame duplicates flanked by active motion.
      let movingFrames = 0;
      for (const s of steps) {
        if (s.mad >= ACTIVE_MAD_MIN) movingFrames++;
      }
      const dropTimes = [];
      for (let i = 1; i < steps.length - 1; i++) {
        if (steps[i].mad > DROP_MAD_MAX) continue;
        let runEnd = i;
        while (runEnd + 1 < steps.length && steps[runEnd + 1].mad <= DROP_MAD_MAX) runEnd++;
        const runLen = runEnd - i + 1;
        if (runLen <= 2 && i > 0 && runEnd + 1 < steps.length) {
          const beforeActive = steps[i - 1].mad >= ACTIVE_MAD_MIN;
          const afterActive = steps[runEnd + 1].mad >= ACTIVE_MAD_MIN;
          if (beforeActive && afterActive) {
            dropTimes.push(round(steps[i].t, 3));
          }
        }
        i = runEnd;
      }

      let stutter = null;
      const ratio = movingFrames > 0 ? dropTimes.length / movingFrames : 0;
      if (movingFrames >= MIN_MOVING_FRAMES && dropTimes.length >= MIN_DROP_RUNS && ratio >= MIN_DROP_RATIO) {
        stutter = {
          dropCount: dropTimes.length,
          movingFrames,
          ratio: round(ratio, 3),
          sampleTimes: dropTimes.slice(0, 6)
        };
      }

      return { subtleFlicker, stutter };
    }
  };
}
