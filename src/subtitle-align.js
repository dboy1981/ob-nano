// When each subtitle appears and disappears. Pure: text plus what is heard (timed words, or stretches of speech) in,
// cues out. Three ways to find the times, best first:
//   1. the line is what is said          -> each phrase takes the times of its own words
//   2. the line is a translation         -> its sentences follow the spoken sentences in order
//   3. nothing but stretches of speech   -> phrases follow the pauses
const PAUSE_SEC = 0.5;        // a silence this long separates two stretches of speech
const NOISE_SEC = 0.6;        // only a sound shorter than this may be a prop or a breath, not speech
const PAUSE_INSIDE_COST = 0.7;
const LONG_PAUSE_COST = 0.75; // more per second of that pause, up to twice this: nobody stops for two seconds inside a phrase
const SENTENCE_COST = 0.8;    // a translated sentence that ends in the middle of a spoken one, or the reverse
const RATE_WEIGHT = 4;        // characters after which a phrase stops weighing more: people never speak at one exact rate
const TRANSLATED_RATE = 0.4;  // a short line may well have a long translation, so its length says less
const GLUED_SEC = 0.2;
const STRAY_WORDS = 2;
const MIN_CUE_SEC = 0.6;
const FLASH_SEC = 0.4;        // anything shorter only flashes by
const MAX_GROUP = 8;          // phrases or blocks matched as one, unless one side is much longer
const MAX_ALIGN_CELLS = 60_000;    // phrases x blocks; longer lines keep the even spread
const MAX_WORD_CELLS = 16_000_000; // written x heard words
const SAME_WORDS = 0.6;       // share of the written words that must be heard, else it is another text or language

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{M}\p{N}]+/gu;
const CLOSING = '”’"\'」』）)】》';
const SENTENCE_FINAL = new RegExp(`[。！？!?；;….][${CLOSING}\\s]*$`, 'u');
// A full stop ends a sentence only before a space, and not after a title or an initial.
const FULL_STOP = new RegExp(`(?<=(?<!\\b(?:Mr|Mrs|Ms|Dr|St|vs|[A-HJ-Z]))\\.[${CLOSING}]*\\s+)`, 'u');

const round = t => Number(t.toFixed(3));
const same = word => word;
const spokenLength = text => (text.match(/[\p{L}\p{N}]/gu) || []).length;
const tokensOf = text => String(text || '').normalize('NFKC').toLowerCase().replace(/(?<=\p{L})['’](?=\p{L})/gu, '').match(WORDS) || [];

// Letters are about half as wide as Chinese characters, so a line holds twice as many.
export function lineLimit(text, maxChars = 16) {
  const letters = String(text || '').match(/[\p{L}\p{N}]/gu) || [];
  const wide = letters.filter(ch => CJK.test(ch)).length;
  return letters.length && wide < letters.length * 0.3 ? maxChars * 2 : maxChars;
}

// Without a comma to split at, a sentence in letters that needs more than two lines is split between words.
function splitLong(clause, limit) {
  const parts = Math.ceil([...clause].length / (limit * 2));
  if (parts < 2 || lineLimit(clause, 1) === 1 || !/\s/.test(clause)) return [clause];
  const words = clause.split(/\s+/);
  const out = [];
  let left = [...clause].length;
  let buf = '';
  for (const word of words) {
    const share = left / Math.max(1, parts - out.length);
    if (buf && out.length < parts - 1 && buf.length + word.length / 2 > share) {
      out.push(buf);
      left -= buf.length + 1;
      buf = word;
    } else buf = buf ? `${buf} ${word}` : word;
  }
  return [...out, buf];
}

export function splitDialogueClauses(text, maxChars = 16) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const limit = lineLimit(clean, maxChars);
  // Keep sentence-ending punctuation (including paired ellipsis "……" and closing quotes) attached to its own clause.
  const sentences = clean.split(/(?<=[。！？!?；;…][”’"'」』）)】》]*)(?![。！？!?；;…—”’"'」』）)】》])/u)
    .flatMap(s => s.split(FULL_STOP)).map(s => s.trim()).filter(Boolean);
  const clauses = [];
  for (const sent of sentences) {
    if ([...sent].length <= limit) {
      clauses.push(sent);
      continue;
    }
    let buf = '';
    for (const part of sent.split(/(?<=[，,、：:]\s*)(?<!\d[,:])(?![，,、：:”’"'」』）)】》\s])/u)) {
      if (buf && [...(buf + part).trim()].length > limit) {
        clauses.push(...splitLong(buf.trim(), limit));
        buf = '';
      }
      buf += part;
    }
    if (buf.trim()) clauses.push(...splitLong(buf.trim(), limit));
  }
  return clauses.filter(c => c.replace(/[，。！？；：、…—,.!?;:'"“”‘’「」『』（）()【】《》\s]/g, '').length > 0);
}

// Every place a speaker may pause, including commas inside a short sentence. Numbers stay whole (1,000 or 10:30).
function splitPhrases(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const phrases = [];
  let lead = '';
  const parts = clean.split(/(?<=[，,、：:；;。！？!?…—]\s*)(?<!\d[,:])(?![，,、：:；;。！？!?…—”’"'」』）)】》\s])/u).flatMap(p => p.split(FULL_STOP));
  for (const part of parts) {
    if (spokenLength(part)) {
      phrases.push(lead + part);
      lead = '';
    } else if (phrases.length) phrases[phrases.length - 1] += part;
    else lead += part;
  }
  return phrases;
}

const longPause = (end, start) => LONG_PAUSE_COST * Math.max(0, Math.min(2, start - end));

// Match phrases to the stretches of speech between pauses, in order. The best match keeps the speaking
// rate even; a pause inside a phrase or a skipped short noise costs extra.
// ends: whether each phrase and each block closes a sentence, when that is known. Then every block is speech.
function matchPhrases(phrases, blocks, ends = null) {
  const n = phrases.length;
  const m = blocks.length;
  if (!n || !m || n * m > MAX_ALIGN_CELLS) return [];
  const reach = (from, to) => Math.max(MAX_GROUP, Math.ceil(from / to) * 3);
  const maxPhrases = reach(n, m);
  const maxBlocks = reach(m, n);
  const chars = [0];
  const secs = [0];
  for (const p of phrases) chars.push(chars.at(-1) + spokenLength(p));
  for (const [a, b] of blocks) secs.push(secs.at(-1) + Math.max(0.01, b - a));
  const rate = chars[n] / secs[m];
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  best[0][0] = { cost: 0 };
  const offer = (i, j, cost, from, group) => {
    if (!best[i][j] || cost < best[i][j].cost) best[i][j] = { cost, from, group };
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j < m; j++) {
      const here = best[i][j];
      if (!here) continue;
      const sec = secs[j + 1] - secs[j];
      if (!ends && sec <= NOISE_SEC) offer(i, j + 1, here.cost + 0.2 + sec / 2, here, null);
      for (let i2 = i + 1; i2 <= Math.min(n, i + maxPhrases); i2++) {
        let pauses = 0;
        for (let j2 = j + 1; j2 <= Math.min(m, j + maxBlocks); j2++) {
          if (j2 > j + 1) pauses += PAUSE_INSIDE_COST + (ends ? longPause(blocks[j2 - 2][1], blocks[j2 - 1][0]) : 0);
          const count = chars[i2] - chars[i];
          const off = Math.log(count / (secs[j2] - secs[j]) / rate);
          const torn = ends && ends.phrases[i2 - 1] !== ends.blocks[j2 - 1] ? SENTENCE_COST : 0;
          offer(i2, j2, here.cost + Math.min(count, RATE_WEIGHT) * off * off * (ends ? TRANSLATED_RATE : 1) + pauses + torn, here, { phrases: [i, i2], blocks: [j, j2] });
        }
      }
    }
  }
  const groups = [];
  for (let at = best[n][m]; at?.from; at = at.from) if (at.group) groups.unshift(at.group);
  return groups.map(g => ({ text: phrases.slice(...g.phrases).join('').trim(), blocks: blocks.slice(...g.blocks) }));
}

// Spread the clauses of one group over its speech by length, stepping over the pauses in between.
function spreadClauses(clauses, blocks) {
  const weights = clauses.map(c => Math.max(1, [...c.replace(/\s+/g, '')].length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const total = blocks.reduce((sum, [a, b]) => sum + b - a, 0);
  const at = (spoken, isStart) => {
    for (const [a, b] of blocks) {
      if (spoken < b - a - 1e-6 || (!isStart && spoken <= b - a + 1e-6)) return a + spoken;
      spoken -= b - a;
    }
    return blocks.at(-1)[1];
  };
  let done = 0;
  return clauses.map((text, i) => {
    const start = at((done / totalWeight) * total, true);
    done += weights[i];
    return { start, end: at((done / totalWeight) * total, false), text };
  });
}

// Give short cues time to be read, without overlapping the next one. One that follows without a break may wait a moment.
function readable(cues, end) {
  const out = cues.map(c => ({ ...c }));
  out.forEach((cue, i) => {
    const next = out[i + 1];
    if (next && next.start - cue.end < 0.05 && next.start - cue.start < FLASH_SEC && next.end - cue.start > FLASH_SEC * 2) next.start = cue.start + FLASH_SEC;
    const limit = next?.start ?? end;
    cue.end = Math.max(cue.start + 0.15, Math.min(cue.end, limit), Math.min(limit, cue.start + MIN_CUE_SEC));
  });
  return out.map(c => ({ ...c, start: round(c.start), end: round(c.end) }));
}

// Stretches of speech, joined across silences too short to be a pause.
function joinRanges(ranges, from, to) {
  const blocks = [];
  for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const start = Math.max(from, s);
    const end = Math.min(to, e);
    if (!(end > start)) continue;
    if (blocks.length && start - blocks.at(-1)[1] < PAUSE_SEC) blocks.at(-1)[1] = Math.max(blocks.at(-1)[1], end);
    else blocks.push([start, end]);
  }
  return blocks;
}

export function alignDialogueToRanges(text, speechRanges, clipDuration, timelineOffset = 0, { maxChars = 16 } = {}) {
  const clauses = splitDialogueClauses(text, maxChars);
  if (!clauses.length || !(clipDuration > 0)) return [];
  let blocks = joinRanges(Array.isArray(speechRanges) ? speechRanges : [], 0, clipDuration);
  if (!blocks.length || blocks.at(-1)[1] - blocks[0][0] < 0.25) blocks = [[0.08, Math.max(0.3, clipDuration - 0.08)]];
  const groups = blocks.length > 1 ? matchPhrases(splitPhrases(text), blocks) : [];
  const cues = groups.length
    ? groups.flatMap(g => spreadClauses(splitDialogueClauses(g.text, maxChars), g.blocks))
    : spreadClauses(clauses, [[blocks[0][0], blocks.at(-1)[1]]]);
  return readable(cues, clipDuration).map(c => ({ ...c, start: round(timelineOffset + c.start), end: round(timelineOffset + c.end) }));
}

// Whisper often times the first word or two of a sentence right behind the sentence before it, seconds too early, when
// there is a pause in between. Put them back in front of the words they belong to.
export function settleWords(words) {
  const out = words.map(w => ({ ...w }));
  for (let i = 1; i < out.length - 1; i++) {
    if (!SENTENCE_FINAL.test(out[i - 1].w) || out[i].s - out[i - 1].e > GLUED_SEC) continue;
    for (let k = i; k < Math.min(i + STRAY_WORDS, out.length - 1) && !SENTENCE_FINAL.test(out[k].w); k++) {
      const gap = out[k + 1].s - out[k].e;
      if (gap < PAUSE_SEC) continue;
      const length = Math.min(gap, Math.max(out[k].e - out[i].s, 0.05));
      const by = out[k + 1].s - length - out[i].s;
      for (let j = i; j <= k; j++) {
        out[j].s = round(Math.max(out[j].s, Math.min(out[j].s + by, out[k + 1].s)));
        out[j].e = round(Math.max(out[j].s, Math.min(out[j].e + by, out[k + 1].s)));
      }
      break;
    }
  }
  return out;
}

// Pair written with heard words by edit distance. A run of unscripted speech costs little more than one word, so a
// phrase is not torn apart to reach a repeated word far away. Returns, per written word, [heard index, same word].
function pairWords(said, heard) {
  const n = said.length;
  const m = heard.length;
  if (!n || !m || n * m > MAX_WORD_CELLS) return null;
  const W = m + 1;
  // Two states per cell: 0 = the last step used a written word, 1 = heard speech is being skipped.
  const back = [new Uint8Array((n + 1) * W), new Uint8Array((n + 1) * W)]; // step * 2 + state before it
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const row = [new Float64Array(W).fill(Infinity), new Float64Array(W).fill(Infinity)];
    const open = i === 0 || i === n ? 0 : 0.6;
    if (i === 0) row[0][0] = 0;
    for (let j = 0; j <= m; j++) {
      const at = i * W + j;
      if (i > 0) {
        for (const state of [0, 1]) {
          if (j > 0) {
            const cost = prev[state][j - 1] + (said[i - 1] === heard[j - 1].w ? 0 : 1);
            if (cost < row[0][j]) { row[0][j] = cost; back[0][at] = 2 + state; }
          }
          const cost = prev[state][j] + 1;
          if (cost < row[0][j]) { row[0][j] = cost; back[0][at] = 4 + state; }
        }
      }
      if (j > 0) {
        for (const state of [0, 1]) {
          const cost = row[state][j - 1] + 0.4 + (state === 0 ? open : 0);
          if (cost < row[1][j]) { row[1][j] = cost; back[1][at] = 6 + state; }
        }
      }
    }
    prev = row;
  }
  const pairs = new Array(n).fill(null);
  let state = prev[0][m] <= prev[1][m] ? 0 : 1;
  for (let i = n, j = m; i > 0 || j > 0;) {
    const code = back[state][i * W + j];
    state = code & 1;
    const step = code >> 1;
    if (step === 1) { i--; j--; pairs[i] = [j, said[i] === heard[j].w]; }
    else if (step === 2) i--;
    else j--;
  }
  return pairs;
}

// Times of each text from the words that say it: [{ start, end } | null], or null if this is not what is said.
// soundOf(word) lets words that only sound alike count as the same: a transcript is full of homophones.
function timesFromWords(texts, words, soundOf = same) {
  const heard = words.flatMap(({ s, e, w }) => {
    const tokens = tokensOf(w);
    const total = tokens.join('').length;
    let done = 0;
    return tokens.map(token => {
      const from = s + (e - s) * done / total;
      done += token.length;
      return { w: soundOf(token), s: from, e: s + (e - s) * done / total };
    });
  });
  const lists = texts.map(text => tokensOf(text).map(soundOf));
  const said = lists.flat();
  const pairs = pairWords(said, heard);
  if (!pairs || pairs.filter(p => p?.[1]).length < said.length * SAME_WORDS) return null;
  let at = 0;
  return lists.map(list => {
    const mine = pairs.slice(at, at += list.length).filter(Boolean);
    if (!mine.some(p => p[1])) return null;
    return trimStrays(mine.map(p => heard[p[0]]));
  });
}

// The same early words where the transcript has no punctuation to tell: a word or two, then a pause inside the phrase.
function trimStrays(mine) {
  let from = 0;
  if (mine.length > STRAY_WORDS * 2) {
    for (let k = 1; k <= STRAY_WORDS; k++) if (mine[k].s - mine[k - 1].e >= PAUSE_SEC * 2) from = k;
  }
  return { start: mine[from].s, end: mine.at(-1).e };
}

// Does a line that starts in one piece of a take go on in the next? words, more: what is said in each of them.
// seconds: how long the line usually takes to say, spoken: how long somebody speaks in the first.
export function runsOn(text, words, more, { seconds, spoken, soundOf = same }) {
  if (words.length && more.length) {
    if (CJK.test(text) !== words.some(w => CJK.test(w.w))) return true; // a translation: the other piece has none of its own
    const said = tokensOf(text).map(soundOf);
    const share = list => (pairWords(said, list.flatMap(({ w }) => tokensOf(w).map(token => ({ w: soundOf(token) })))) ?? []).filter(p => p?.[1]).length / said.length;
    const before = share(words);
    if (before >= SAME_WORDS / 2) return before < 0.95 && share([...words, ...more]) > before + 0.05;
  }
  return seconds > spoken * 1.3;
}

// Phrases with the times of their words, joined to cues as long as nobody pauses.
function cuesFromWords(text, words, maxChars, soundOf) {
  const phrases = splitPhrases(text);
  const times = timesFromWords(phrases, words, soundOf);
  if (!times) return null;
  const limit = lineLimit(text, maxChars);
  const cues = [];
  phrases.forEach((phrase, i) => {
    const last = cues.at(-1);
    const time = times[i];
    // A phrase nobody hears stays with its neighbour.
    if (last && (!time || last.start == null
      || (time.start - last.end < PAUSE_SEC && !SENTENCE_FINAL.test(last.text) && [...(last.text + phrase).trim()].length <= limit))) {
      last.text += phrase;
      last.start ??= time?.start;
      last.end = time?.end ?? last.end;
    } else cues.push({ start: time?.start, end: time?.end, text: phrase });
  });
  return cues.flatMap(c => spreadClauses(splitDialogueClauses(c.text, maxChars), [[c.start, c.end]]));
}

// What is said, cut at sentence ends and pauses: [{ start, end, final }].
export function speechUnits(words) {
  const units = [];
  for (const { s, e, w } of words) {
    const last = units.at(-1);
    if (last && !last.final && s - last.end < PAUSE_SEC) last.end = Math.max(last.end, e);
    else units.push({ start: s, end: e, final: false });
    units.at(-1).final = SENTENCE_FINAL.test(w);
  }
  return units;
}

const bySentence = (list, isFinal) => {
  const out = [];
  let open = false;
  for (const item of list) {
    if (open) out.at(-1).push(item);
    else out.push([item]);
    open = !isFinal(item);
  }
  return out;
};

function cuesFromTranslation(text, words, maxChars) {
  const units = speechUnits(words);
  const phrases = splitPhrases(text);
  if (!units.length || !phrases.length) return null;
  const isFinal = p => SENTENCE_FINAL.test(p);
  const range = u => [u.start, u.end];
  const written = bySentence(phrases, isFinal);
  const spoken = bySentence(units, u => u.final);
  let groups;
  if (written.length > 1 && written.length === spoken.length) {
    // Translated sentence by sentence: each one is on screen while its own sentence is spoken.
    groups = written.flatMap((list, i) => {
      const inside = matchPhrases(list, spoken[i].map(range));
      return inside.length ? inside : [{ text: list.join('').trim(), blocks: spoken[i].map(range) }];
    });
  } else {
    groups = matchPhrases(phrases, units.map(range), { phrases: phrases.map(isFinal), blocks: units.map(u => u.final) });
    if (!groups.length) groups = [{ text, blocks: units.map(range) }];
  }
  return groups.flatMap(g => spreadClauses(splitDialogueClauses(g.text, maxChars), g.blocks));
}

// Subtitles for one written line, original or translated. words ([{ s, e, w }]), speech ([[start, end]]), start and
// end are programme seconds. Words win over speech: music under a voice does not hide them.
export function alignLine(text, { words = [], speech = [], start, end, maxChars = 16, soundOf }) {
  const cues = words.length && spokenLength(String(text || ''))
    ? cuesFromWords(text, words, maxChars, soundOf) ?? cuesFromTranslation(text, words, maxChars)
    : null;
  return cues?.length ? readable(cues, end) : alignDialogueToRanges(text, speech.map(r => r.map(t => t - start)), end - start, start, { maxChars });
}

const LATE = 0.5;
const EARLY = 0.4;
const LINGERS = 1;

// Numbers (from 1) of the cues that are plainly not on screen when somebody speaks.
export function strayCues(cues, units) {
  const speech = joinRanges(units.map(u => [u.start, u.end]), 0, Infinity);
  if (!speech.length) return [];
  return cues.flatMap((c, i) => {
    const inside = speech.find(([a, b]) => c.start >= a && c.start < b);
    const next = speech.find(([a]) => a >= c.start);
    const last = speech.findLast(([a]) => a < c.end);
    const early = !inside && !(next && next[0] - c.start <= EARLY);
    const late = inside && c.start - inside[0] > LATE && !cues.some(o => o !== c && o.start < c.start - 0.05 && o.end > inside[0]);
    const lingers = last && c.end - Math.max(last[1], c.start) > LINGERS;
    return early || late || lingers ? [i + 1] : [];
  });
}

// Move written cues (a translated .srt, say) onto the speech, keeping their order and text. units: speechUnits, or
// plain stretches of speech; words: what is said, where that is known. A cue nobody speaks to keeps its time.
export function syncCues(cues, { units, words = [], end = Infinity, soundOf }) {
  const list = [...cues].sort((a, b) => a.start - b.start);
  const n = list.length;
  if (!n || !units.length) return list;
  const placed = (words.length ? timesFromWords(list.map(c => c.text), words, soundOf) : null) ?? matchCues(list, units);
  const out = list.map((c, i) => (placed[i] ? { ...c, ...placed[i] } : c)).sort((a, b) => a.start - b.start);
  return readable(out, end);
}

function matchCues(cues, units) {
  const n = cues.length;
  const m = units.length;
  const placed = new Array(n).fill(null);
  if (n * m > MAX_ALIGN_CELLS) return placed;
  const chars = [0];
  const secs = [0];
  for (const c of cues) chars.push(chars.at(-1) + Math.max(1, spokenLength(c.text)));
  for (const u of units) secs.push(secs.at(-1) + Math.max(0.01, u.end - u.start));
  const rate = chars[n] / secs[m];
  const maxCues = Math.max(MAX_GROUP, Math.ceil(n / m) * 3);
  const maxUnits = Math.max(MAX_GROUP, Math.ceil(m / n) * 3);
  // The times in the file are a hint, no more: a new voice may run at quite another pace.
  const far = (a, b) => 0.15 * Math.min(4, Math.abs(a - b));
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  best[0][0] = { cost: 0 };
  const offer = (i, j, cost, from, group) => {
    if (!best[i][j] || cost < best[i][j].cost) best[i][j] = { cost, from, group };
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const here = best[i][j];
      if (!here) continue;
      if (j < m) offer(i, j + 1, here.cost + 0.5 + Math.min(2, secs[j + 1] - secs[j]), here, null);
      if (i < n) offer(i + 1, j, here.cost + 2.5, here, null);
      for (let i2 = i + 1; i2 <= Math.min(n, i + maxCues); i2++) {
        let pauses = 0;
        for (let j2 = j + 1; j2 <= Math.min(m, j + maxUnits); j2++) {
          if (j2 > j + 1) pauses += PAUSE_INSIDE_COST + longPause(units[j2 - 2].end, units[j2 - 1].start);
          const count = chars[i2] - chars[i];
          const off = Math.log(count / (secs[j2] - secs[j]) / rate);
          const cost = Math.min(6, Math.min(count, RATE_WEIGHT) * off * off * TRANSLATED_RATE) + pauses + 0.3 * (i2 - i - 1)
            + far(cues[i].start, units[j].start) + far(cues[i2 - 1].end, units[j2 - 1].end);
          offer(i2, j2, here.cost + cost, here, { cues: [i, i2], units: [j, j2] });
        }
      }
    }
  }
  for (let at = best[n][m]; at?.from; at = at.from) {
    if (!at.group) continue;
    const mine = cues.slice(...at.group.cues);
    const blocks = units.slice(...at.group.units).map(u => [u.start, u.end]);
    placeGroup(mine, blocks).forEach((time, k) => { placed[at.group.cues[0] + k] = time; });
  }
  return placed;
}

// Cues that were nearly right keep the rhythm between them; the others share the speech by length.
function placeGroup(cues, blocks) {
  const from = blocks[0][0];
  const to = blocks.at(-1)[1];
  const a = cues[0].start;
  const b = Math.max(...cues.map(c => c.end));
  if (cues.length === 1) return [{ start: from, end: to }];
  if (Math.abs(a - from) > 1 || Math.abs(b - to) > 1) return spreadClauses(cues.map(c => c.text), blocks).map(({ start, end }) => ({ start, end }));
  const move = t => from + (t - a) / (b - a) * (to - from);
  return cues.map(c => {
    const start = move(c.start);
    const end = move(c.end);
    return {
      start: blocks.some(([s, e]) => start >= s && start < e) ? start : blocks.find(([s]) => s >= start)?.[0] ?? start,
      end: blocks.some(([s, e]) => end > s && end <= e) ? end : blocks.findLast(([, e]) => e <= end)?.[1] ?? end
    };
  }).map(t => (t.end > t.start ? t : { start: t.start, end: t.start + 0.15 }));
}
