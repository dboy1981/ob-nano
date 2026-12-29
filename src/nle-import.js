// Pure bidirectional NLE importer: OpenTimelineIO (.otio) and Jianying Pro (draft_info.json) -> OB-Nano timeline.json.
// Zero relative imports and zero filesystem I/O so it can be lock-version synced cleanly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const round = (n, d = 3) => Number(Number(n).toFixed(d));

function rtSeconds(rt) {
  if (!rt || typeof rt !== 'object') return 0;
  const rate = Number(rt.rate);
  const val = Number(rt.value);
  if (!Number.isFinite(rate) || rate <= 0 || !Number.isFinite(val)) return 0;
  return round(val / rate, 6);
}

function resolveMediaRef(rawUrl, { baseDir = null, draftDir = null, pathApi = path, realpath = null } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  let loc = rawUrl.trim();
  if (/^file:\/\//i.test(loc)) {
    try {
      loc = fileURLToPath(loc);
    } catch {
      loc = decodeURIComponent(loc.replace(/^file:\/\//i, ''));
    }
  }
  const placeholderMatch = /^##_draftpath_placeholder_[^#]+_##[\\/](.+)$/i.exec(loc);
  if (placeholderMatch && draftDir) {
    loc = pathApi.join(draftDir, ...placeholderMatch[1].split(/[\\/]+/));
  }
  if (baseDir && pathApi.isAbsolute(loc)) {
    const norm = typeof realpath === 'function' ? realpath : (p => p);
    const rel = pathApi.relative(norm(baseDir), norm(loc));
    if (rel && rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel)) {
      return rel.split(pathApi.sep).join('/');
    }
  }
  return loc;
}

function inferAspect(width, height) {
  if (!width || !height) return '9:16';
  const r = width / height;
  const known = [['9:16', 9 / 16], ['16:9', 16 / 9], ['1:1', 1], ['4:5', 4 / 5], ['4:3', 4 / 3], ['21:9', 21 / 9]];
  let best = '9:16';
  let bestDiff = Infinity;
  for (const [name, ratio] of known) {
    const diff = Math.abs(r - ratio);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = name;
    }
  }
  return best;
}

function inferResolution(width, height) {
  const shortSide = Math.min(Number(width) || 0, Number(height) || 0);
  if (shortSide <= 0) return '1080p';
  if (shortSide <= 600) return '540p';
  if (shortSide <= 800) return '720p';
  return '1080p';
}

function parseOtioMarkers(rawMarkers) {
  const out = [];
  for (const m of Array.isArray(rawMarkers) ? rawMarkers : []) {
    if (!m || typeof m !== 'object') continue;
    const range = m.marked_range || {};
    const at = rtSeconds(range.start_time);
    const dur = rtSeconds(range.duration);
    const meta = m.metadata?.ob_nano || {};
    const color = String(m.color || '').toUpperCase();
    const severity = meta.severity || (color === 'RED' ? 'error' : color === 'YELLOW' ? 'warn' : 'info');
    out.push({
      at: round(at),
      ...(dur > 0 ? { end: round(at + dur) } : {}),
      ...(meta.clipId ? { clipId: meta.clipId } : {}),
      source: meta.source || 'nle',
      severity,
      ...(meta.code ? { code: meta.code } : {}),
      note: String(m.name || meta.note || 'marker'),
      ...(meta.resolved ? { resolved: true } : {})
    });
  }
  return out;
}

export function importOtio(doc, opts = {}) {
  if (!doc || typeof doc !== 'object' || !String(doc.OTIO_SCHEMA || '').startsWith('Timeline.')) {
    throw new Error('不是有效的 OpenTimelineIO（Timeline.1）文档');
  }
  const tracks = Array.isArray(doc.tracks?.children) ? doc.tracks.children : [];
  const videoTrack = tracks.find(t => t?.kind === 'Video');
  if (!videoTrack || !Array.isArray(videoTrack.children)) {
    throw new Error('OTIO 缺少 Video 轨道');
  }

  let fps = null;
  const clips = [];
  const clipById = new Map();
  let pendingTransition = null;

  for (const child of videoTrack.children) {
    if (!child || typeof child !== 'object') continue;
    const schema = String(child.OTIO_SCHEMA || '');
    if (schema.startsWith('Transition.')) {
      const inSec = rtSeconds(child.in_offset);
      const outSec = rtSeconds(child.out_offset);
      const dur = round(inSec + outSec);
      const type = child.metadata?.ob_nano?.type || child.name || 'dissolve';
      if (dur > 0) pendingTransition = { type, duration: dur };
      continue;
    }
    if (!schema.startsWith('Clip.')) continue;
    const range = child.source_range || {};
    const rate = Number(range.start_time?.rate || range.duration?.rate);
    if (!fps && Number.isFinite(rate) && rate > 0) fps = round(rate, 3);
    const src = resolveMediaRef(child.media_reference?.target_url, opts);
    if (!src) continue;
    const startSec = rtSeconds(range.start_time);
    const durSec = rtSeconds(range.duration);
    const id = String(child.name || `c${clips.length + 1}`);
    const clip = {
      id,
      src,
      ...(durSec > 0 ? { trim: [round(startSec), round(startSec + durSec)] } : {}),
      ...(pendingTransition ? { transitionIn: pendingTransition } : {})
    };
    pendingTransition = null;
    clips.push(clip);
    clipById.set(id, clip);
  }

  const markers = [
    ...parseOtioMarkers(doc.tracks?.markers),
    ...parseOtioMarkers(videoTrack.markers)
  ].sort((a, b) => a.at - b.at);

  const bgmTracks = [];
  const sfx = [];
  const voiceovers = [];

  for (const track of tracks) {
    if (!track || track.kind !== 'Audio' || !Array.isArray(track.children)) continue;
    const name = String(track.name || '').toLowerCase();
    let cursor = 0;
    for (const child of track.children) {
      if (!child || typeof child !== 'object') continue;
      const schema = String(child.OTIO_SCHEMA || '');
      const range = child.source_range || {};
      const dur = rtSeconds(range.duration);
      if (schema.startsWith('Gap.')) {
        cursor += dur;
        continue;
      }
      if (!schema.startsWith('Clip.')) continue;
      const src = resolveMediaRef(child.media_reference?.target_url, opts);
      const from = rtSeconds(range.start_time);
      const meta = child.metadata?.ob_nano || {};
      if (src) {
        if (name === 'dub') {
          const clipId = String(child.name || '').replace(/_dub$/i, '');
          const target = clipById.get(clipId);
          if (target) target.audio = { ...(target.audio || {}), mode: 'dub', dubSrc: src };
        } else if (name.startsWith('bgm')) {
          bgmTracks.push({
            src,
            ...(cursor > 0.01 ? { start: round(cursor) } : {}),
            ...(dur > 0 ? { end: round(cursor + dur) } : {}),
            ...(from > 0.01 ? { from: round(from) } : {}),
            ...(meta.volume != null ? { volume: meta.volume } : {}),
            ...(meta.fadeIn ? { fadeIn: meta.fadeIn } : {}),
            ...(meta.fadeOut ? { fadeOut: meta.fadeOut } : {})
          });
        } else if (name.startsWith('voiceover')) {
          voiceovers.push({
            src,
            at: round(cursor),
            ...(meta.volume != null ? { volume: meta.volume } : {})
          });
        } else {
          sfx.push({
            src,
            at: round(cursor),
            ...(meta.volume != null ? { volume: meta.volume } : {})
          });
        }
      }
      cursor += dur;
    }
  }

  const audio = {};
  if (bgmTracks.length === 1) audio.bgm = bgmTracks[0];
  else if (bgmTracks.length > 1) audio.bgmTracks = bgmTracks;
  if (voiceovers.length === 1) audio.voiceover = voiceovers[0];
  else if (voiceovers.length > 1) audio.voiceover = voiceovers;

  const timeline = {
    output: {
      path: `${String(doc.name || 'final').replace(/[\\/]/g, '_')}.mp4`,
      ...(fps ? { fps } : {})
    },
    clips,
    ...(Object.keys(audio).length ? { audio } : {}),
    ...(sfx.length ? { sfx } : {}),
    ...(markers.length ? { markers } : {})
  };
  return { format: 'otio', timeline, stats: { clips: clips.length, sfx: sfx.length, texts: 0, markers: markers.length } };
}

function parseJianyingTextContent(raw) {
  if (typeof raw !== 'string') return '';
  try {
    const obj = JSON.parse(raw);
    if (typeof obj?.text === 'string') return obj.text.trim();
  } catch {}
  return raw.replace(/<[^>]+>/g, '').trim();
}

export function importJianyingDraft(draft, opts = {}) {
  if (!draft || typeof draft !== 'object' || !Array.isArray(draft.tracks) || !draft.materials) {
    throw new Error('不是有效的剪映草稿（draft_info.json）');
  }
  const width = Number(draft.canvas_config?.width) || 1080;
  const height = Number(draft.canvas_config?.height) || 1920;
  const fps = Number(draft.fps) || 24;

  const videoMats = new Map((draft.materials.videos || []).map(v => [v.id, v]));
  const audioMats = new Map((draft.materials.audios || []).map(a => [a.id, a]));
  const textMats = new Map((draft.materials.texts || []).map(t => [t.id, t]));
  const speedMats = new Map((draft.materials.speeds || []).map(s => [s.id, s]));

  const videoTrack = draft.tracks.find(t => t?.type === 'video' && Array.isArray(t.segments) && t.segments.length > 0);
  if (!videoTrack) throw new Error('剪映草稿缺少有效视频轨道');

  const clips = [];
  for (const seg of [...videoTrack.segments].sort((a, b) => (a.target_timerange?.start || 0) - (b.target_timerange?.start || 0))) {
    const mat = videoMats.get(seg.material_id);
    if (!mat) continue;
    const src = resolveMediaRef(mat.path, opts);
    if (!src) continue;
    const srcStart = (Number(seg.source_timerange?.start) || 0) / 1e6;
    const srcDur = (Number(seg.source_timerange?.duration) || 0) / 1e6;
    const speedRef = (seg.extra_material_refs || []).map(id => speedMats.get(id)).find(Boolean);
    const speed = Number(speedRef?.speed ?? seg.speed ?? 1);
    const id = String(mat.material_name || `c${clips.length + 1}`).replace(/\.[^.]+$/, '');
    clips.push({
      id,
      src,
      ...(srcDur > 0 ? { trim: [round(srcStart), round(srcStart + srcDur)] } : {}),
      ...(Number.isFinite(speed) && Math.abs(speed - 1) > 0.01 ? { speed: round(speed, 3) } : {})
    });
  }

  const bgmTracks = [];
  const sfx = [];
  for (const track of draft.tracks) {
    if (track?.type !== 'audio' || !Array.isArray(track.segments)) continue;
    const tName = String(track.name || '').toLowerCase();
    const isBgm = /bgm|music|配乐/.test(tName);
    for (const seg of track.segments) {
      const mat = audioMats.get(seg.material_id);
      const src = resolveMediaRef(mat?.path, opts);
      if (!src) continue;
      const at = (Number(seg.target_timerange?.start) || 0) / 1e6;
      const dur = (Number(seg.target_timerange?.duration) || 0) / 1e6;
      const from = (Number(seg.source_timerange?.start) || 0) / 1e6;
      const vol = Number(seg.volume);
      if (isBgm) {
        bgmTracks.push({
          src,
          ...(at > 0.01 ? { start: round(at) } : {}),
          ...(dur > 0 ? { end: round(at + dur) } : {}),
          ...(from > 0.01 ? { from: round(from) } : {}),
          ...(Number.isFinite(vol) && Math.abs(vol - 1) > 0.01 ? { volume: round(vol, 3) } : {})
        });
      } else {
        sfx.push({
          src,
          at: round(at),
          ...(Number.isFinite(vol) && Math.abs(vol - 1) > 0.01 ? { volume: round(vol, 3) } : {})
        });
      }
    }
  }

  const texts = [];
  for (const track of draft.tracks) {
    if (track?.type !== 'text' || !Array.isArray(track.segments)) continue;
    const tName = String(track.name || '').toLowerCase();
    if (/字幕|subtitle/.test(tName)) continue;
    for (const seg of track.segments) {
      const mat = textMats.get(seg.material_id);
      const text = parseJianyingTextContent(mat?.content);
      if (!text) continue;
      const start = (Number(seg.target_timerange?.start) || 0) / 1e6;
      const dur = (Number(seg.target_timerange?.duration) || 0) / 1e6;
      if (dur <= 0) continue;
      texts.push({ text, start: round(start), end: round(start + dur) });
    }
  }
  texts.sort((a, b) => a.start - b.start);

  const audio = {};
  if (bgmTracks.length === 1) audio.bgm = bgmTracks[0];
  else if (bgmTracks.length > 1) audio.bgmTracks = bgmTracks;

  const timeline = {
    output: {
      path: `${String(draft.name || 'final').replace(/[\\/]/g, '_')}.mp4`,
      aspect: inferAspect(width, height),
      resolution: inferResolution(width, height),
      fps
    },
    clips,
    ...(Object.keys(audio).length ? { audio } : {}),
    ...(sfx.length ? { sfx } : {}),
    ...(texts.length ? { texts } : {})
  };
  return { format: 'jianying', timeline, stats: { clips: clips.length, sfx: sfx.length, texts: texts.length, markers: 0 } };
}

export function importNleData(doc, opts = {}) {
  const fmt = String(opts.format || '').toLowerCase();
  if (fmt === 'otio' || String(doc?.OTIO_SCHEMA || '').startsWith('Timeline.')) {
    return importOtio(doc, opts);
  }
  if (fmt === 'jianying' || (Array.isArray(doc?.tracks) && doc?.materials)) {
    return importJianyingDraft(doc, opts);
  }
  throw new Error('无法识别 NLE 工程格式（支持 OpenTimelineIO .otio 与剪映 draft_info.json）');
}
