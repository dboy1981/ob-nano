// Pure, standalone MV timing and motion analysis. Song positions are absolute,
// dance cues are local to a shot. Neither needs a host, model or filesystem.
const ms = t => Math.round(t * 1000) / 1000;

export function planMusicVideo(grid, { range = [0, grid.duration], beatsPerShot = 8, performer = '主唱', style = '' } = {}) {
  const [start, end] = range;
  const beats = grid.beats.filter(t => t >= start && t < end);
  const bars = new Set(grid.downbeats);
  const sections = grid.sections;
  // Count from a bar boundary even when the selection starts on a pickup.
  const first = Math.max(0, beats.findIndex(t => bars.has(t)));
  const cuts = [start];
  let anchor = first;
  for (let i = first; i < beats.length; i++) {
    const t = beats[i];
    if (t - cuts.at(-1) < 1 || end - t < 1) continue;
    if (i - anchor >= beatsPerShot || sections.some(s => s.start === t) || t - cuts.at(-1) >= 9) {
      cuts.push(t);
      anchor = i;
    }
  }
  cuts.push(end);
  // A quiet lead-in, break or tail can extend past the tracked beat grid.
  const bounds = [start];
  for (const cut of cuts.slice(1)) {
    const prev = bounds.at(-1);
    const n = Math.ceil((cut - prev) / 12);
    for (let k = 1; k < n; k++) bounds.push(ms(prev + (cut - prev) * k / n));
    bounds.push(cut);
  }

  const shots = bounds.slice(1).map((b, i) => {
    const a = bounds[i];
    const section = sections.find(s => s.start <= (a + b) / 2 && s.end > (a + b) / 2);
    const energy = section?.energy ?? null;
    const wide = energy != null && energy >= 0.75 ? i % 3 !== 2 : i % 2 === 1;
    const danceBeats = beats.filter(t => t >= a && t < b).map(t => ms(t - a));
    const steps = wide
      ? (energy >= 0.75 ? ['侧跨落脚', '并步抬臂', '反向跨步', '屈膝定点'] : ['左移重心', '右脚点地', '右移重心', '左脚点地'])
      : ['抬眼起唱', '轻摆肩', '掌心向外展开', '收手回正'];
    const cues = danceBeats.map((t, j) => t + 's ' + steps[j % steps.length]);
    return {
      id: 'mv' + String(i + 1).padStart(3, '0'), duration: ms(b - a),
      dubRange: [a, b], danceBeats, energy, characters: [performer],
      framing: wide ? '全景' : '近景', camera: wide ? '固定' : '慢推',
      visual: wide ? '全身入画，双脚清晰，保持同一造型' : '正面演唱，嘴部清晰，手不遮脸',
      action: cues.length ? '跟随人声演唱，按镜内秒数动作：' + cues.join('，') : '随乐呼吸，听到人声再开口'
    };
  });
  return { aspect: '9:16', style, bpm: grid.bpm, range, shots };
}

// Frame differences measure visible accents, not skeletons. Separate isolated
// regional jumps from global flashes and sample them for human anatomy review.
export function danceMotion(gray, beats, fps = 25) {
  const side = 48;
  const size = side * side;
  const motion = [0];
  const local = [0];
  for (let p = size; p + size <= gray.length; p += size) {
    const cells = new Float64Array(9);
    for (let k = 0; k < size; k++) {
      const cell = Math.floor(k / (side * 16)) * 3 + Math.floor(k % side / 16);
      cells[cell] += Math.abs(gray[p + k] - gray[p + k - size]) / 256;
    }
    const mean = cells.reduce((s, x) => s + x, 0) / 9;
    motion.push(mean);
    local.push(Math.max(...cells) - mean);
  }
  const peaks = values => {
    const sorted = values.slice().sort((a, b) => a - b);
    const floor = sorted[Math.floor(sorted.length / 2)];
    const best = [];
    for (let i = 1; i < values.length - 1; i++) {
      if (values[i] >= values[i - 1] && values[i] > values[i + 1] && values[i] > floor * 1.4 + 1) best.push(i);
    }
    const picked = [];
    for (const i of best.sort((a, b) => values[b] - values[a])) {
      if (picked.every(j => Math.abs(i - j) >= fps * 0.2)) picked.push(i);
      if (picked.length === 128) break;
    }
    return picked;
  };
  const reviewAt = peaks(local).filter(i => local[i] > 18).slice(0, 4).map(i => ms(i / fps));
  const accents = peaks(motion).map(i => ms(i / fps));
  const errors = beats.filter(t => t >= 0.12 && t < motion.length / fps - 0.12)
    .map(t => Math.min(...accents.map(a => Math.abs(t - a))));
  const hits = errors.filter(x => x <= 0.12).length;
  const rhythm = errors.length < 3 || accents.length < 3 ? 'uncertain'
    : hits < errors.length / 2 ? 'review' : 'aligned';
  return { rhythm, hits, checked: errors.length, reviewAt };
}
