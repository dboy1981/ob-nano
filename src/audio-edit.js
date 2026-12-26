// Standalone audio edit math and encoder selection. No probes, file access or host state.
import path from 'node:path';

const encoders = new Map([
  ['.mp3', ['-c:a', 'libmp3lame', '-b:a', '192k']],
  ['.wav', ['-c:a', 'pcm_s16le']],
  ['.flac', ['-c:a', 'flac']],
  ['.m4a', ['-c:a', 'aac', '-b:a', '192k']],
  ['.aac', ['-c:a', 'aac', '-b:a', '192k']]
]);

export function audioEncoder(file) {
  const args = typeof file === 'string' && encoders.get(path.extname(file).toLowerCase());
  return args ? [...args] : null;
}

function check(ok, message) {
  if (!ok) throw new RangeError(message);
}

// Both trim and removed intervals refer to the original recording, even after a speed change.
export function keptAudioRanges(duration, trim = [0, duration], cuts = []) {
  const valid = pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite)
    && pair[0] >= 0 && pair[1] > pair[0];
  check(Number.isFinite(duration) && duration > 0 && valid(trim) && trim[0] < duration, '音频 trim 须为有效的 [开始秒,结束秒]');
  check(Array.isArray(cuts) && cuts.every(valid), '音频 cuts 须为有效的时间区间数组');
  const end = Math.min(duration, trim[1]);
  let cursor = trim[0];
  const ranges = [];
  for (const [a, b] of [...cuts].sort((x, y) => x[0] - y[0])) {
    if (a >= end) break;
    if (a > cursor) ranges.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < end) ranges.push([cursor, end]);
  check(ranges.length, '不能删除全部音频');
  return ranges;
}

export function audioEffects(options = {}, duration) {
  check(options && typeof options === 'object' && !Array.isArray(options), 'audio 须为对象');
  const { volume = 1, denoise = false, fadeIn = 0, fadeOut = 0 } = options;
  check(Number.isFinite(volume) && volume >= 0 && volume <= 4, 'volume 须在 0–4 之间');
  check(typeof denoise === 'boolean', 'denoise 须为布尔值');
  check([fadeIn, fadeOut].every(n => Number.isFinite(n) && n >= 0 && n <= duration), 'fadeIn / fadeOut 须在音频时长内');
  const filters = [];
  if (denoise) filters.push('afftdn=nr=12:nf=-40');
  if (volume !== 1) filters.push('volume=' + volume.toFixed(6));
  if (fadeIn) filters.push('afade=t=in:d=' + fadeIn.toFixed(6));
  if (fadeOut) filters.push('afade=t=out:st=' + (duration - fadeOut).toFixed(6) + ':d=' + fadeOut.toFixed(6));
  return filters;
}
