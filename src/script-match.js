// A written script against what was recorded: which words of it are said, where, how often, and which are not.
// Pure: script text and timed words in, plain data out. soundOf(word) maps words that sound alike to one key.
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}';
const WORD = new RegExp(`[${CJK}]|\\p{Nd}+|(?:(?![${CJK}])[\\p{L}\\p{M}])+(?:['’](?:(?![${CJK}])[\\p{L}\\p{M}])+)*`, 'gu');
const SENTENCE_END = /[。！？!?；;…\n]|\.(?=\s|$)/u;
const CLAUSE_END = /[，,：:—]/u;
const CLOSING = /[”’"'」』）)】》\s]/u;
const DIGITS = '零一二三四五六七八九';

const MATCH = 2;
const RHYME = 0;            // same final, other initial: probably misheard
const WRONG = -1.5;
const EXTRA = -0.7;         // a word that is not in the script
const SKIP = -0.7;          // a word of the script that is not heard
const RESTART = -3.5;       // going back or ahead to the start of a clause
const JUMP = -5.5;          // to any other word
const NEXT_FILE = -2;       // another recording may start anywhere
const MAX_CELLS = 24_000_000; // heard x written words
const HEARD_SHARE = 0.5;    // less of a clause than this does not count as said
const NEAR_BEST = 0.2;      // a later take may be recognised this much worse than the best one and still win
const MIN_MISSING = 3;
const MIN_ADLIB = 4;
const MIN_PILE = 3;
const SHORTEST_WORD = 0.15; // seconds
const MIN_RUN = 3;
const MAX_SKIP = 8;
const MAX_STUTTER = 3;
const MAX_REPEAT = 24;
const NEARBY = 3;           // heard words
const SNAP = 0.5;           // seconds a cut may move to reach a silence
const BREATH = 0.12;
const PAD = 0.05;

const round = n => Number(n.toFixed(3));

function chineseNumber(n) {
  if (n < 10) return DIGITS[n];
  for (const [unit, name] of [[1e8, '亿'], [1e4, '万'], [1000, '千'], [100, '百'], [10, '十']]) {
    if (n < unit) continue;
    const head = Math.floor(n / unit);
    const rest = n % unit;
    return (unit === 10 && head === 1 ? '' : chineseNumber(head)) + name + (rest ? (rest < unit / 10 ? '零' : '') + chineseNumber(rest) : '');
  }
}

// 1912年 is read digit by digit, 11 as 十一.
function readDigits(digits, next) {
  const plain = digits.normalize('NFKC').replace(/\D/g, '') || '0';
  return /^0\d/.test(plain) || plain.length > 8 || (plain.length === 4 && next === '年')
    ? [...plain].map(d => DIGITS[d]) : [...chineseNumber(Number(plain))];
}

// [{ key, at, end }]: comparable words with their place in the text.
export function scriptWords(text, soundOf = w => w.toLowerCase()) {
  const source = String(text ?? '');
  return [...source.matchAll(WORD)].flatMap(m => {
    const at = m.index;
    const end = at + m[0].length;
    if (!/^\p{Nd}/u.test(m[0])) return [{ key: soundOf(m[0]), at, end }];
    return readDigits(m[0], source[end]).map(ch => ({ key: soundOf(ch), at, end }));
  });
}

// Sentences and the clauses in them: { text, clauses, lines }. from/to index words, at/end characters.
export function readScript(text, soundOf) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const words = scriptWords(source, soundOf);
  const clauses = [];
  const lines = [];
  let open = null;
  let sentence = null;
  words.forEach((w, i) => {
    open ??= { from: i, at: w.at };
    sentence ??= { clauses: [] };
    let end = w.end;
    const next = words[i + 1]?.at ?? source.length;
    if (next < w.end) return; // inside one number
    const gap = source.slice(w.end, next);
    const isEnd = SENTENCE_END.test(gap) || i === words.length - 1;
    // Too short to be found on its own: 所以， stays with what follows.
    if (!isEnd && !(CLAUSE_END.test(gap) && i - open.from >= 2)) return;
    const mark = [...gap].findIndex(ch => SENTENCE_END.test(ch) || CLAUSE_END.test(ch));
    if (mark >= 0) {
      end += mark + 1;
      while (end < next && CLOSING.test(source[end]) && source[end] !== '\n') end++;
    }
    clauses.push({ line: lines.length, from: open.from, to: i, at: open.at, end });
    sentence.clauses.push(clauses.length - 1);
    open = null;
    if (!isEnd) return;
    const from = clauses[sentence.clauses[0]].at;
    lines.push({ text: source.slice(from, end).trim(), clauses: sentence.clauses });
    sentence = null;
  });
  return { text: source, words, clauses, lines };
}

// clips: [{ words: [{ s, e, w }], speech?: [[start, end]] }] in recording order -> comparable words with times.
export function heardWords(clips, soundOf) {
  return clips.flatMap(({ words, speech }, clip) => spreadPiles(words.flatMap(({ s, e, w }) => {
    const parts = scriptWords(w, soundOf);
    return parts.map(({ key }, k) => ({
      key, clip, s: s + (e - s) * k / parts.length, e: s + (e - s) * (k + 1) / parts.length, text: k ? '' : String(w)
    }));
  }), speech));
}

// Where somebody starts over, Whisper may give the words of both attempts to the first and put the rest on one
// moment. Nobody says three words at once: share out the sound from the last pause before them evenly.
function spreadPiles(heard, speech) {
  if (!speech?.length) return heard;
  const out = heard.map(h => ({ ...h }));
  for (let i = 0; i < out.length; i++) {
    let end = i;
    while (end + 1 < out.length && out[end + 1].s - out[end].s < 0.02) end++;
    if (end - i + 1 < MIN_PILE) { i = end; continue; }
    const until = out[end + 1]?.s ?? speech.at(-1)[1];
    const audible = from => speech.map(([a, b]) => [Math.max(a, from), Math.min(b, until)]).filter(([a, b]) => b > a);
    const length = ranges => ranges.reduce((sum, [a, b]) => sum + b - a, 0);
    let first = i;
    while (first > 0 && length(audible(out[first].s)) < (end - first + 1) * SHORTEST_WORD) first--;
    // The stretch of sound it falls in starts with its first word.
    const block = speech.findLast(([a]) => a <= out[first].s + 0.05);
    while (block && first > 0 && out[first - 1].s >= block[0] - 0.05) first--;
    const ranges = audible(out[first].s);
    const total = length(ranges);
    if (total <= 0) { i = end; continue; }
    // Whole words on each side of a pause.
    let left = end - first + 1;
    let rest = total;
    let at = first;
    for (const [a, b] of ranges) {
      const count = Math.round(left * (b - a) / rest);
      for (let k = 0; k < count; k++) Object.assign(out[at++], { s: a + (b - a) * k / count, e: a + (b - a) * (k + 1) / count });
      left -= count;
      rest -= b - a;
    }
    i = end;
  }
  return out;
}

const rhyme = key => (/^[a-z]+$/.test(key) ? key.replace(/^[^aeiouv]+/, '') : '');

// Follow the speaker through the script word by word. They may skip words, add some, or go back and say it again.
// Returns for each heard word the script word it stands for (at: -1 when it is an addition), and the read-throughs:
// stretches without going back or changing files.
export function followScript(script, heard) {
  const n = script.words.length;
  const m = heard.length;
  if (!n || !m) return { at: new Array(m).fill(-1), same: new Array(m).fill(false), runs: [] };
  if (n * m > MAX_CELLS) throw new Error(`稿子和录音太长，请分段处理（${n} × ${m} 字）`);
  const ids = new Map();
  const idOf = key => ids.get(key) ?? (ids.set(key, ids.size), ids.size - 1);
  const said = Int32Array.from(script.words, w => idOf(w.key));
  const spoken = Int32Array.from(heard, w => idOf(w.key));
  const rhymes = [...ids.keys()].map(rhyme);
  const isStart = new Uint8Array(n);
  for (const c of script.clauses) isStart[c.from] = 1;

  // Per heard word: M = it stands for script word s, X = it is an addition after script word s.
  const back = [new Int32Array(n * m), new Int32Array(n * m)]; // state before: s * 2 + (0 M, 1 X), or -1 at the beginning
  let M = new Float64Array(n).fill(-Infinity);
  let X = new Float64Array(n).fill(-Infinity);
  let lead = 0; // only additions so far
  for (let h = 0; h < m; h++) {
    const nextM = new Float64Array(n);
    const nextX = new Float64Array(n);
    let top = lead;
    let topFrom = -1;
    for (let s = 0; s < n; s++) {
      const best = Math.max(M[s], X[s]);
      if (best > top) { top = best; topFrom = s * 2 + (M[s] >= X[s] ? 0 : 1); }
    }
    const newFile = h > 0 && heard[h].clip !== heard[h - 1].clip;
    let ahead = -Infinity; // coming from an earlier script word, words in between skipped
    let aheadFrom = -1;
    for (let s = 0; s < n; s++) {
      const jump = top + (topFrom < 0 ? 0 : newFile ? NEXT_FILE : isStart[s] ? RESTART : JUMP);
      const [before, from] = ahead >= jump ? [ahead, aheadFrom] : [jump, topFrom];
      const fit = said[s] === spoken[h] ? MATCH : rhymes[said[s]] && rhymes[said[s]] === rhymes[spoken[h]] ? RHYME : WRONG;
      nextM[s] = before + fit;
      back[0][h * n + s] = from;
      const stay = Math.max(M[s], X[s]);
      nextX[s] = stay + EXTRA;
      back[1][h * n + s] = s * 2 + (M[s] >= X[s] ? 0 : 1);
      ahead += SKIP;
      if (stay > ahead) { ahead = stay; aheadFrom = s * 2 + (M[s] >= X[s] ? 0 : 1); }
    }
    M = nextM;
    X = nextX;
    lead += EXTRA;
  }
  let state = -1;
  let score = lead;
  for (let s = 0; s < n; s++) {
    if (M[s] > score) { score = M[s]; state = s * 2; }
    if (X[s] > score) { score = X[s]; state = s * 2 + 1; }
  }
  const at = new Array(m).fill(-1);
  for (let h = m - 1; h >= 0 && state >= 0; h--) {
    const s = state >> 1;
    if (!(state & 1)) at[h] = s;
    state = back[state & 1][h * n + s];
  }
  const readThroughs = (skip = Infinity) => {
    const runs = [];
    for (let h = 0; h < m; h++) {
      if (at[h] < 0) continue;
      const run = runs.at(-1);
      if (run && heard[h].clip === run.clip && at[h] > at[run.to] && at[h] - at[run.to] <= skip) run.to = h;
      else runs.push({ clip: heard[h].clip, from: h, to: h });
    }
    return runs;
  };
  // Two common words alone (就是, 知道) are found somewhere in any script and say nothing.
  for (const { from, to } of readThroughs(MAX_SKIP)) {
    let known = 0;
    for (let h = from; h <= to; h++) if (at[h] >= 0 && said[at[h]] === spoken[h]) known++;
    if (known < MIN_RUN && !script.clauses.some(c => c.from >= at[from] && c.to <= at[to])) at.fill(-1, from, to + 1);
  }
  return { at, same: at.map((s, h) => s >= 0 && said[s] === spoken[h]), runs: readThroughs() };
}

const textOf = (heard, from, to) => {
  let out = '';
  for (let h = from; h <= to; h++) out += (/[\p{L}\p{N}]$/u.test(out) && /^[a-z]/i.test(heard[h].text) ? ' ' : '') + heard[h].text;
  return out.trim();
};

// Where a read-through says a clause: { from, to } heard words, share of it that is recognised, whole: from end to end.
function reading(run, clause, { at, same }) {
  let from = -1;
  let to = -1;
  let points = 0;
  for (let h = run.from; h <= run.to; h++) {
    if (at[h] < clause.from || at[h] > clause.to) continue;
    if (from < 0) from = h;
    to = h;
    points += same[h] ? 1 : 0.4;
  }
  if (from < 0) return null;
  const size = clause.to - clause.from + 1;
  const slack = Math.max(1, Math.floor(size * 0.2));
  return {
    run, from, to, share: points / size,
    whole: (at[from] - clause.from <= slack || at[run.from] < clause.from) && (clause.to - at[to] <= slack || at[run.to] > clause.to)
  };
}

// Script words nobody says, in runs. used: for each script word, the heard word that stands for it or -1.
function gaps(script, used, from, to, extraIn) {
  const out = [];
  for (let s = from; s <= to; s++) {
    if (used[s] >= 0) continue;
    let e = s;
    while (e < to && used[e + 1] < 0) e++;
    const count = e - s + 1;
    // Other words said in the same place: misheard or put differently, not left out.
    const instead = extraIn(s > 0 ? used[s - 1] : -1, used[e + 1] ?? -1);
    if (count - instead >= MIN_MISSING) out.push({ from: s, to: e, text: script.text.slice(script.words[s].at, script.words[e].end) });
    s = e;
  }
  return out;
}

const extrasBetween = (at) => (a, b) => {
  let count = 0;
  if (a >= 0 && b > a) for (let h = a + 1; h < b; h++) if (at[h] < 0) count++;
  return count;
};

// The same sounds twice in a row, however the transcript spells them (在我下在我下): [[from, to]] of the first time.
export function repeatedSounds(heard) {
  const out = [];
  const starts = i => i === 0 || heard[i].text !== '';
  for (let i = 0; i + 2 * MIN_RUN <= heard.length; i++) {
    if (!starts(i)) continue;
    for (let len = Math.min(MAX_REPEAT, Math.floor((heard.length - i) / 2)); len >= MIN_RUN; len--) {
      const key = k => heard[i + k].key;
      if (heard[i + 2 * len - 1].clip !== heard[i].clip || !starts(i + len)
        || !Array.from({ length: len }, (_, k) => key(k) === key(len + k)).every(Boolean)) continue;
      // 加油加油, 哈哈哈: said like that on purpose.
      if ([1, 2].some(p => Array.from({ length: len - p }, (_, k) => key(k) === key(k + p)).every(Boolean))) break;
      out.push([i, i + len - 1]);
      i += len - 1;
      break;
    }
  }
  return out;
}

// Parts of the script that are read more than once in a row: [{ text, at, end }], cut at..end to keep the last one.
function repeatsIn(script, heard, { at, same }) {
  const twice = repeatedSounds(heard);
  let from = 0;
  for (let h = 1; h < heard.length; h++) {
    if (at[h] < 0) continue;
    let before = h - 1;
    while (before >= 0 && at[before] < 0) before--;
    if (before < 0 || at[h] > at[before]) continue;
    // Went back to at[h]: what was read from there on is said again.
    let first = before;
    while (first > from && !(at[first] >= 0 && at[first] <= at[h])) first--;
    if (at[first] < at[h]) first++;
    const earlier = new Set(at.slice(first, before + 1).filter((s, k) => s >= 0 && same[first + k]));
    let again = 0;
    for (let k = h; k < heard.length && (at[k] < 0 || at[k] <= at[before]); k++) if (same[k] && earlier.has(at[k])) again++;
    if (again >= MIN_RUN && again >= (h - first) * HEARD_SHARE && !twice.some(([a, b]) => a < h && b >= first)) twice.push([first, h - 1]);
    from = h;
  }
  return twice.sort((a, b) => a[0] - b[0]).map(([a, b]) => ({
    text: textOf(heard, a, b),
    // With the breath before it, so that no sliver is left between two cuts.
    at: round(Math.min(heard[a].s, Math.max((heard[a - 1]?.e ?? 0) + BREATH / 2, heard[a].s - 0.4))),
    end: round(heard[b + 1].s)
  }));
}

// A finished cut against its script. missing: [{ line, text, missing, at }], at = second where it should have been.
// repeated: what is still said twice.
export function checkScript(text, words, soundOf, { speech } = {}) {
  const script = readScript(text, soundOf);
  const heard = heardWords([{ words, speech }], soundOf);
  const path = followScript(script, heard);
  const used = new Array(script.words.length).fill(-1);
  const same = new Array(script.words.length).fill(false);
  path.at.forEach((s, h) => { if (s >= 0 && (used[s] < 0 || path.same[h])) { used[s] = h; same[s] ||= path.same[h]; } });
  const missing = [];
  for (const [i, line] of script.lines.entries()) {
    const [first, last] = [script.clauses[line.clauses[0]].from, script.clauses[line.clauses.at(-1)].to];
    for (const gap of gaps(script, used, first, last, extrasBetween(path.at))) {
      let before = gap.from - 1;
      while (before >= 0 && used[before] < 0) before--;
      missing.push({ line: i + 1, text: line.text, missing: gap.text, at: round(before >= 0 ? heard[used[before]].e : heard[0]?.s ?? 0) });
    }
  }
  const repeated = repeatsIn(script, heard, path);
  return { repeated, lines: script.lines.length, share: script.words.length ? round(same.filter(Boolean).length / script.words.length) : 0, missing };
}

const flat = text => text.replace(/\s*\n\s*/g, (gap, at, all) => (/[\p{Script=Han}\p{P}]/u.test(all[at - 1] ?? '') ? '' : ' ')).trim();

// Every clause from the last read-through that says all of it. A sentence stays in one read-through as far as possible,
// so an attempt that breaks off never replaces the one that went on to the end.
// clips: [{ words, speech?: [[start, end]] }]. takes: { line: n } picks the n-th read-through of that line instead.
// keep: numbers of the additions (adlibs) to keep.
export function planScriptCut(text, clips, { soundOf, takes = {}, keep = [] } = {}) {
  const script = readScript(text, soundOf);
  const heard = heardWords(clips, soundOf);
  const path = followScript(script, heard);
  const picks = new Array(script.clauses.length).fill(null);
  const attemptsOf = script.lines.map((line, i) => {
    const options = line.clauses.map(c => path.runs.map(run => reading(run, script.clauses[c], path)).filter(r => r && r.share >= HEARD_SHARE * 0.7));
    const attempts = [...new Set(options.flat().map(r => r.run))].sort((a, b) => a.from - b.from);
    const wanted = takes[i + 1] == null ? null : attempts[takes[i + 1] - 1];
    if (takes[i + 1] != null && !wanted) throw new Error(`第 ${i + 1} 句没有第 ${takes[i + 1]} 遍（共 ${attempts.length} 遍）`);
    let later = null;
    for (let k = options.length - 1; k >= 0; k--) {
      const best = Math.max(0, ...options[k].map(r => r.share));
      if (best < HEARD_SHARE) continue;
      const good = options[k].filter(r => r.share >= Math.max(HEARD_SHARE * 0.7, best - NEAR_BEST));
      const whole = good.filter(r => r.whole);
      const pool = whole.length ? whole : good;
      const pick = (wanted && options[k].find(r => r.run === wanted))
        ?? (later && (pool.find(r => r.run === later) ?? pool.findLast(r => r.run.from < later.from)))
        ?? pool.at(-1);
      picks[line.clauses[k]] = pick;
      later = pick.run;
    }
    return attempts;
  });

  // Neighbouring clauses of one read-through become one span. first/last: the script words it stands for.
  const used = new Array(script.words.length).fill(-1);
  const taken = new Array(heard.length).fill(false);
  const spans = [];
  const claim = span => {
    for (let h = span.from; h <= span.to; h++) {
      taken[h] = true;
      const s = path.at[h];
      if (s >= span.first && s <= span.last && (used[s] < 0 || path.same[h])) used[s] = h;
    }
  };
  picks.forEach((pick, c) => {
    if (!pick) return;
    const { from: first, to: last, line } = script.clauses[c];
    const before = spans.at(-1);
    if (before && before.run === pick.run && pick.from > before.to) {
      // A clause left out in between is not in the text either, unless something was said in its place.
      const [size, instead] = [first - before.last - 1, pick.from - before.to - 1];
      const known = path.same.slice(before.to + 1, pick.from).filter(Boolean).length;
      if (size > 0 && known < 2 && instead < size * HEARD_SHARE) (before.moved ??= []).push([before.last + 1, first - 1]);
      Object.assign(before, { to: pick.to, last, lastLine: line });
    }
    else spans.push({ run: pick.run, clip: pick.run.clip, from: pick.from, to: pick.to, first, last, line, lastLine: line });
  });
  // Misheard words at the ends.
  const free = (h, span) => heard[h]?.clip === span.clip && path.at[h] < 0 && !taken[h];
  for (const span of spans) {
    for (let k = path.at[span.from] - span.first; k > 0 && free(span.from - 1, span); k--) span.from--;
    for (let k = span.last - path.at[span.to]; k > 0 && free(span.to + 1, span); k--) span.to++;
    claim(span);
  }

  // A line put in another order: what is said right next to it and nowhere else belongs to it, in the order spoken.
  for (const [i, line] of script.lines.entries()) {
    const [first, last] = [script.clauses[line.clauses[0]].from, script.clauses[line.clauses.at(-1)].to];
    for (let again = true; again;) {
      again = false;
      for (const run of path.runs) {
        let from = -1;
        let to = -1;
        let news = 0;
        let size = 0;
        for (let h = run.from; h <= run.to; h++) {
          const s = path.at[h];
          if (taken[h] || s < first || s > last) continue;
          if (from < 0) from = h;
          to = h;
          size++;
          if (path.same[h] && used[s] < 0) news++;
        }
        if (news < 2 || news < size * 0.6 || taken.slice(from, to + 1).some(Boolean)) continue;
        const at = spans.findIndex(s => s.clip === run.clip && s.line <= i && s.lastLine >= i
          && ((from > s.to && from - s.to <= NEARBY) || (to < s.from && s.from - to <= NEARBY)));
        if (at < 0) continue;
        const near = spans[at];
        const behind = from > near.to;
        // Unrecognised words of the line that nobody else speaks belong to it as well.
        const [a, b] = [path.at[from], path.at[to]].map((s, k) => {
          const [step, edge] = k ? [1, last] : [-1, first];
          while (s !== edge && used[s + step] < 0) s += step;
          return s;
        });
        const extra = behind
          ? { run, clip: run.clip, from: near.to + 1, to, first: a, last: b, line: i, lastLine: i }
          : { run, clip: run.clip, from, to: near.from - 1, first: a, last: b, line: i, lastLine: i };
        if (taken.slice(extra.from, extra.to + 1).some(Boolean)) continue;
        // A span that goes on into the next lines is opened behind this one.
        if (behind && near.lastLine > i) continue;
        spans.splice(behind ? at + 1 : at, 0, extra);
        claim(extra);
        for (const other of spans) if (other !== extra && other.first <= a && other.last >= b) (other.moved ??= []).push([a, b]);
        again = true;
      }
    }
  }

  // 张、张先生: the same sound again right away, where the script has it once.
  for (const span of spans) {
    span.drop = [];
    for (let h = span.from + 1; h <= span.to; h++) {
      if (path.at[h] >= 0) continue;
      let size = 1;
      while (h + size <= span.to && path.at[h + size] < 0) size++;
      // Words of the script that went missing here were misheard instead, so as many of these are no stutter.
      const next = h + size;
      const most = Math.min(MAX_STUTTER, size - Math.max(0, path.at[next] - path.at[h - 1] - 1), span.to - next + 1);
      for (let n = most; n > 0; n--) {
        if (!Array.from({ length: n }, (_, k) => heard[next - n + k].key === heard[next + k].key).every(Boolean)) continue;
        span.drop.push([next - n, next - 1]);
        break;
      }
      h = next - 1;
    }
  }

  // Said, but not in the script: greetings, asides. Longer ones inside a span stay, the others are left out.
  // An attempt at a line that was read again is neither.
  const adlibs = [];
  const add = (from, to, kept) => {
    const last = adlibs.at(-1);
    if (last && !kept && !last.kept && last.to === from - 1 && last.clip === heard[from].clip) last.to = to;
    else adlibs.push({ clip: heard[from].clip, from, to, ...(kept && { kept }) });
  };
  const runStart = new Set(path.runs.map(r => r.from));
  for (let h = 0; h < heard.length; h++) {
    let e = h;
    if (taken[h]) {
      if (path.at[h] >= 0) continue;
      while (taken[e + 1] && path.at[e + 1] < 0 && heard[e + 1].clip === heard[h].clip) e++;
      if (e - h + 1 >= MIN_ADLIB * 2) add(h, e, true);
    } else {
      while (e + 1 < heard.length && !taken[e + 1] && heard[e + 1].clip === heard[h].clip && heard[e + 1].s - heard[e].e < 0.5 && !runStart.has(e + 1)) e++;
      let known = 0;
      for (let k = h; k <= e; k++) if (path.same[k]) known++;
      const spread = Math.max(...path.at.slice(h, e + 1)) - Math.min(...path.at.slice(h, e + 1).filter(s => s >= 0)) + 1;
      if (known < 3 || known < (e - h + 1) * HEARD_SHARE || known < spread * HEARD_SHARE) add(h, e, false);
    }
    h = e;
  }
  const extras = adlibs.filter(a => a.to - a.from + 1 >= MIN_ADLIB)
    .map((a, i) => ({ n: i + 1, clip: a.clip, start: round(heard[a.from].s), end: round(heard[a.to].e), text: textOf(heard, a.from, a.to), ...(a.kept && { kept: true }), from: a.from, to: a.to }));
  for (const n of [...keep].sort((a, b) => a - b)) {
    const extra = extras[n - 1];
    if (!extra) throw new Error(`没有第 ${n} 处稿外的话（共 ${extras.length} 处）`);
    if (extra.kept) continue;
    extra.kept = true;
    // It goes behind what was recorded just before it, or in front of what comes next.
    const same = spans.filter(s => s.clip === extra.clip);
    const before = same.filter(s => s.from < extra.from).sort((a, b) => b.from - a.from)[0];
    const after = same.filter(s => s.from > extra.from).sort((a, b) => a.from - b.from)[0];
    spans.splice(before ? spans.indexOf(before) + 1 : after ? spans.indexOf(after) : spans.length, 0,
      { clip: extra.clip, from: extra.from, to: extra.to, drop: [], text: extra.text });
  }

  const lines = script.lines.map((line, i) => {
    const attempts = attemptsOf[i];
    const chosen = line.clauses.map(c => picks[c]).filter(Boolean);
    const [first, last] = [script.clauses[line.clauses[0]].from, script.clauses[line.clauses.at(-1)].to];
    const missing = gaps(script, used, first, last, extrasBetween(path.at)).map(g => g.text);
    return {
      line: i + 1, text: line.text, takes: attempts.length,
      ...(chosen.length && {
        take: attempts.indexOf(chosen.at(-1).run) + 1, clip: chosen[0].run.clip,
        start: round(heard[chosen[0].from].s), end: round(heard[chosen.at(-1).to].e)
      }),
      ...(missing.length && { missing })
    };
  });
  return { script, heard, path, spans, clips, lines, adlibs: extras.map(({ from: _f, to: _t, ...a }) => a) };
}

// Start and end of a piece in its recording: in the silence next to it where there is one, else at the words.
function bounds(plan, clip, from, to) {
  const { heard } = plan;
  const speech = plan.clips[clip].speech ?? [];
  const [s, e] = [heard[from].s, heard[to].e];
  const before = heard[from - 1]?.clip === clip ? heard[from - 1].e : -Infinity;
  const after = heard[to + 1]?.clip === clip ? heard[to + 1].s : Infinity;
  const closest = (list, t) => list.reduce((a, b) => (a == null || Math.abs(b - t) < Math.abs(a - t) ? b : a), null);
  const a = closest(speech.map(r => r[0]).filter(t => Math.abs(t - s) <= SNAP && t < e && t >= before - 0.15), s);
  const b = closest(speech.map(r => r[1]).filter(t => Math.abs(t - e) <= SNAP && t > s && t <= after + 0.15), e);
  const quietBefore = a == null ? 0 : speech.findLast(r => r[1] <= a)?.[1] ?? 0;
  const quietAfter = b == null ? 0 : speech.find(r => r[0] >= b)?.[0] ?? Infinity;
  return {
    start: Math.max(0, a == null ? Math.max(Math.min(before, s), s - PAD) : Math.max((a + quietBefore) / 2, a - BREATH)),
    end: b == null ? Math.min(Math.max(after, e), e + PAD) : Math.min((b + quietAfter) / 2, b + BREATH),
    ...((a == null || b == null) && speech.length && { tight: true })
  };
}

// What to put on the timeline, in order: [{ clip, start, end, text, tight? }]. Spans are cut further at pauses longer
// than maxPause and at stutters; text is the part of the script (or the addition) each piece speaks. tight: no silence
// next to a cut, so it needs a listen.
export function scriptPieces(plan, { maxPause = 0.7 } = {}) {
  const { script, heard, path } = plan;
  const middle = h => (heard[h].s + heard[h].e) / 2;
  const pauses = plan.clips.map(({ speech }) => speech?.slice(1).map((r, i) => [speech[i][1], r[0]]).filter(([a, b]) => b - a > maxPause));
  const pausesAfter = h => (pauses[heard[h].clip]
    ? pauses[heard[h].clip].some(([a, b]) => middle(h) < (a + b) / 2 && middle(h + 1) > (a + b) / 2)
    : heard[h + 1].s - heard[h].e > maxPause);
  const out = [];
  for (const span of plan.spans) {
    const pieces = [];
    for (let h = span.from; h <= span.to; h++) {
      if (span.drop.some(([a, b]) => h >= a && h <= b)) continue;
      const last = pieces.at(-1);
      if (last && last.to === h - 1 && !pausesAfter(h - 1)) last.to = h;
      else pieces.push({ from: h, to: h });
    }
    let at = span.text === undefined ? script.words[span.first].at : 0;
    let word = span.first;
    const clauseEnd = s => script.clauses.find(c => c.to === s)?.end ?? script.words[s].end;
    pieces.forEach((p, i) => {
      let text;
      if (span.text !== undefined) text = textOf(heard, p.from, p.to);
      else {
        let to = clauseEnd(span.last);
        if (i < pieces.length - 1) {
          let last = word - 1;
          let misheard = 0;
          for (let h = p.from; h <= p.to; h++) {
            if (path.at[h] >= 0) { last = path.at[h]; misheard = 0; } else misheard++;
          }
          let next = last + 1;
          for (let h = pieces[i + 1].from; h <= span.to; h++) if (path.at[h] >= 0) { next = path.at[h]; break; }
          // Words nobody recognised in between go to the side of the comma they stand on.
          const border = script.clauses.find(c => c.to >= last && c.to < next);
          if (border && border.to >= word) last = border.to;
          else last = Math.min(next - 1, last + misheard);
          to = last >= word ? clauseEnd(last) : at;
          word = Math.max(word, last + 1);
        }
        text = script.text.slice(at, Math.max(at, to));
        for (const [a, b] of (span.moved ?? []).toSorted((x, y) => y[0] - x[0])) { // spoken elsewhere
          const [from, end] = [script.words[a].at, clauseEnd(b)].map(t => Math.max(0, Math.min(text.length, t - at)));
          text = text.slice(0, from) + text.slice(end);
        }
        text = flat(text.replace(/^[，,、\s]+/u, ''));
        at = Math.max(at, to);
      }
      out.push({ clip: span.clip, h: [p.from, p.to], text, ...bounds(plan, span.clip, p.from, p.to) });
    });
  }
  // Two pieces that follow each other in the recording without anything between them are one.
  const joined = [];
  for (const { h, ...piece } of out) {
    const last = joined.at(-1);
    if (last && last.clip === piece.clip && last.h[1] === h[0] - 1 && !pausesAfter(last.h[1])) {
      Object.assign(last, { h: [last.h[0], h[1]], text: flat(`${last.text}${/[a-z0-9]$/i.test(last.text) ? ' ' : ''}${piece.text}`), ...bounds(plan, piece.clip, last.h[0], h[1]) });
    } else {
      if (last && last.clip === piece.clip && last.end > piece.start && last.start < piece.start) {
        const mid = (heard[last.h[1]].e + heard[h[0]].s) / 2;
        last.end = Math.min(last.end, Math.max(mid, last.start + 0.05));
        piece.start = Math.max(piece.start, last.end);
      }
      joined.push({ h, ...piece });
    }
  }
  return joined.map(({ h: _h, start, end, ...p }) => ({ ...p, start: round(start), end: round(end) }));
}
