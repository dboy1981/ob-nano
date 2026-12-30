// Zero-dependency NLE timeline exporters: FCPXML 1.9, OpenTimelineIO (.otio),
// and Jianying Pro multi-track draft packages (macOS / Windows v5.9+ compatible).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildJianyingDraft,
  buildRootMetaStoreEntry,
  detectJianyingDraftRoot as detectJianyingDraftRootPure,
  parseCssColorRgb
} from "./jianying-draft.js";
import { atomicWriteFile, removeSafe, renameSafe } from "./security.js";

export function detectJianyingDraftRoot(
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  opts = {}
) {
  return detectJianyingDraftRootPure(platform, env, homeDir, {
    existsSync: opts.existsSync !== undefined ? opts.existsSync : fs.existsSync
  });
}

export { buildJianyingDraft, buildRootMetaStoreEntry, parseCssColorRgb };

function xmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const toFrame = (sec, fps) => Math.max(0, Math.round(sec * fps));
// Positions may be 0; lengths are at least one frame.
const position = (sec, fps) => `${toFrame(sec, fps)}/${fps}s`;
const length = (sec, fps) => `${Math.max(1, toFrame(sec, fps))}/${fps}s`;
// Measured between rounded cut points, so that neighbouring clips neither overlap nor leave a gap.
const clipLength = (c, fps) =>
  `${Math.max(1, toFrame(c.timelineStart + c.clipDuration, fps) - toFrame(c.timelineStart, fps))}/${fps}s`;

const FCP_CROSS_DISSOLVE_UID = '.../Transitions.localized/Dissolves.localized/Cross Dissolve.localized/Cross Dissolve.motn';

function transitionDurationSec(clip, fps) {
  const t = clip?.transitionIn;
  if (!t || !t.type || t.type === 'cut') return 0;
  const raw = Number(t.duration ?? clip.dissolveDur ?? 0.5);
  return Number.isFinite(raw) && raw > 0 ? Math.max(1 / fps, raw) : 0.5;
}

function packLanes(items) {
  const sorted = [...items].sort((a, b) => a.at - b.at);
  const lanes = [];
  for (const item of sorted) {
    let placed = false;
    for (const lane of lanes) {
      const last = lane.at(-1);
      if (last.at + last.duration <= item.at + 0.01) {
        lane.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) lanes.push([item]);
  }
  return lanes;
}

function volumeDbAttr(volume) {
  if (volume == null) return '';
  const v = Number(volume);
  if (!Number.isFinite(v) || Math.abs(v - 1) < 0.01) return '';
  const db = v <= 0 ? -96 : Math.max(-96, Math.min(12, 20 * Math.log10(v)));
  return `${db.toFixed(1)}dB`;
}

function collectBgmItems(bgm, bgmTracks, totalDuration) {
  const rawList = Array.isArray(bgmTracks) && bgmTracks.length ? bgmTracks : (bgm?.absSrc ? [bgm] : []);
  return rawList.filter(b => b?.absSrc).map((b, idx) => {
    const at = Math.max(0, Number(b.start ?? b.at ?? 0));
    const from = Math.max(0, Number(b.from ?? 0));
    const maxRem = Math.max(0.1, totalDuration - at);
    const wanted = b.end != null ? Math.max(0.1, Number(b.end) - at) : maxRem;
    const sourceDur = Number(b.duration) > 0 ? Number(b.duration) : Math.max(from + wanted, totalDuration);
    return {
      name: b.name || (rawList.length > 1 ? `BGM ${idx + 1}` : 'BGM'),
      absSrc: b.absSrc,
      at,
      start: from,
      duration: Math.min(maxRem, wanted),
      sourceDuration: sourceDur,
      volume: b.volume,
      fadeIn: b.fadeIn,
      fadeOut: b.fadeOut
    };
  });
}

function otioTime(frames, fps) {
  return { OTIO_SCHEMA: 'RationalTime.1', rate: fps, value: frames };
}

function otioRange(startFrames, durFrames, fps) {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: otioTime(startFrames, fps),
    duration: otioTime(Math.max(1, durFrames), fps)
  };
}

function buildOtioAudioTrack(name, items, fps) {
  const children = [];
  let cursor = 0;
  for (const item of items) {
    const startFrame = toFrame(item.at, fps);
    if (startFrame > cursor) {
      children.push({
        OTIO_SCHEMA: 'Gap.1',
        name: '',
        source_range: otioRange(0, startFrame - cursor, fps)
      });
      cursor = startFrame;
    }
    const durFrames = Math.max(1, toFrame(item.duration, fps));
    const meta = {};
    if (item.volume != null) meta.volume = item.volume;
    if (item.fadeIn) meta.fadeIn = item.fadeIn;
    if (item.fadeOut) meta.fadeOut = item.fadeOut;
    children.push({
      OTIO_SCHEMA: 'Clip.2',
      name: item.name,
      media_reference: {
        OTIO_SCHEMA: 'ExternalReference.1',
        target_url: pathToFileURL(item.absSrc).href
      },
      source_range: otioRange(toFrame(item.start || 0, fps), durFrames, fps),
      ...(Object.keys(meta).length ? { metadata: { ob_nano: meta } } : {})
    });
    cursor += durFrames;
  }
  return {
    OTIO_SCHEMA: 'Track.1',
    name,
    kind: 'Audio',
    children
  };
}

function sameRealFile(a, b, platform = process.platform) {
  try {
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    return platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  } catch {
    return false;
  }
}

function copyDirTreeSync(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const from = path.join(srcDir, entry.name);
    const to = path.join(dstDir, entry.name);
    if (entry.isDirectory()) copyDirTreeSync(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function totalDirBytes(dir) {
  if (!fs.existsSync(dir)) return 0;
  let sum = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sum += totalDirBytes(full);
    else if (entry.isFile()) {
      try { sum += fs.statSync(full).size; } catch {}
    }
  }
  return sum;
}

function replaceDraftPlaceholders(value, draftDir, sourceDir) {
  if (typeof value === 'string') {
    let out = value.replace(/##_draftpath_placeholder_[^/\\]+_##[\\/]/g, (_, __) => `${draftDir}${path.sep}`);
    out = out.replace(/##_draftpath_placeholder_[^/\\]+_##/g, () => draftDir);
    if (sourceDir && out.includes(sourceDir)) out = out.split(sourceDir).join(draftDir);
    return out;
  }
  if (Array.isArray(value)) return value.map(item => replaceDraftPlaceholders(item, draftDir, sourceDir));
  if (value && typeof value === 'object') {
    const next = {};
    for (const [k, v] of Object.entries(value)) next[k] = replaceDraftPlaceholders(v, draftDir, sourceDir);
    return next;
  }
  return value;
}

function safeDraftFolderName(name) {
  const clean = String(name || 'ob-nano-draft').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return clean || 'ob-nano-draft';
}

function pickUniqueDraftName(rootDir, baseName, existingNames = new Set()) {
  const stem = safeDraftFolderName(baseName);
  const taken = candidate => existingNames.has(candidate.toLowerCase()) || fs.existsSync(path.join(rootDir, candidate));
  if (!taken(stem)) return stem;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${stem} (${n})`;
    if (!taken(candidate)) return candidate;
  }
  return `${stem}-${Date.now()}`;
}

// Write a complete Jianying Pro multi-track draft package directory to disk.
export function writeJianyingDraft(draftDir, spec = {}) {
  const absDir = path.resolve(draftDir);
  let coverFile = spec.coverFile || '';
  if (spec.coverSrc && fs.existsSync(spec.coverSrc)) {
    const ext = (path.extname(spec.coverSrc) || '.jpg').toLowerCase();
    coverFile = `.jpg` === ext || `.jpeg` === ext ? 'draft_cover.jpg' : `draft_cover${ext}`;
  }
  const pkg = buildJianyingDraft({ ...spec, coverFile, draftDirPath: absDir });
  fs.mkdirSync(path.join(absDir, 'Resources'), { recursive: true });
  for (const item of pkg.resourceCopies) {
    const dest = path.join(absDir, item.relPath);
    if (sameRealFile(item.src, dest, spec.platform)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(item.src, dest);
  }
  if (coverFile && spec.coverSrc && fs.existsSync(spec.coverSrc)) {
    const coverDest = path.join(absDir, coverFile);
    if (!sameRealFile(spec.coverSrc, coverDest, spec.platform)) fs.copyFileSync(spec.coverSrc, coverDest);
  }
  const materialsSizeBytes = totalDirBytes(path.join(absDir, 'Resources'));
  pkg.draftMeta.draft_timeline_materials_size_ = materialsSizeBytes;
  const metaJson = JSON.stringify(pkg.draftMeta, null, 2) + '\n';
  for (const f of pkg.files) {
    const content = f.relPath === 'draft_meta_info.json' ? metaJson : f.content;
    atomicWriteFile(path.join(absDir, f.relPath), content);
  }
  return { dir: absDir, materialsSizeBytes, coverFile, ...pkg };
}

// Install a built Jianying draft folder into the local Jianying Pro library and register root_meta_info.json atomically.
export function installJianyingDraft(sourceDraftDir, {
  targetRoot = null,
  draftName = null,
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
  nowMs = Date.now(),
  existsSync = fs.existsSync
} = {}) {
  const srcDir = path.resolve(sourceDraftDir);
  const rootDir = targetRoot
    ? path.resolve(targetRoot)
    : detectJianyingDraftRoot(platform, env, homeDir, { existsSync });
  if (!rootDir) {
    return {
      installed: false,
      reason: 'NO_JIANYING_ROOT',
      warnings: ['当前系统未检测到剪映草稿目录，可设置 OB_JIANYING_DRAFT_DIR 或手动复制草稿包']
    };
  }
  fs.mkdirSync(rootDir, { recursive: true });

  const infoFile = path.join(srcDir, 'draft_info.json');
  const metaFile = path.join(srcDir, 'draft_meta_info.json');
  const draftInfo = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
  const draftMeta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  const draftId = String(draftInfo.id || draftMeta.draft_id);

  const indexPath = path.join(rootDir, 'root_meta_info.json');
  let indexData = null;
  let indexRaw = null;
  const existingNames = new Set();
  if (fs.existsSync(indexPath)) {
    indexRaw = fs.readFileSync(indexPath, 'utf8');
    indexData = JSON.parse(indexRaw);
    for (const item of Array.isArray(indexData.all_draft_store) ? indexData.all_draft_store : []) {
      if (item?.draft_name) existingNames.add(String(item.draft_name).toLowerCase());
    }
  }

  const finalName = pickUniqueDraftName(rootDir, draftName || draftMeta.draft_name || draftInfo.name || path.basename(srcDir), existingNames);
  const destDir = path.join(rootDir, finalName);
  const stageDir = path.join(rootDir, `.ob-nano-stage-${draftId}-${process.pid}`);
  removeSafe(stageDir);

  try {
    // Avoid fs.cpSync native fast-path aborts (0xC0000409) on non-ASCII Windows paths (Node.js #63970).
    copyDirTreeSync(srcDir, stageDir);
    const materialsSizeBytes = totalDirBytes(path.join(stageDir, 'Resources'));
    const coverFile = String(draftMeta.draft_cover || '').trim();

    for (const jsonName of ['draft_info.json', 'draft_content.json', 'draft_meta_info.json', 'draft_virtual_store.json']) {
      const p = path.join(stageDir, jsonName);
      if (!fs.existsSync(p)) continue;
      let obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      obj = replaceDraftPlaceholders(obj, destDir, srcDir);
      if (jsonName === 'draft_info.json' || jsonName === 'draft_content.json') {
        obj.name = finalName;
      } else if (jsonName === 'draft_meta_info.json') {
        obj.draft_root_path = rootDir;
        obj.draft_fold_path = destDir;
        obj.draft_name = finalName;
        obj.draft_timeline_materials_size_ = materialsSizeBytes;
        if (coverFile) obj.draft_cover = coverFile;
      }
      atomicWriteFile(p, JSON.stringify(obj, null, 2) + '\n');
    }

    renameSafe(stageDir, destDir);

    let indexUpdated = false;
    if (indexData && Array.isArray(indexData.all_draft_store)) {
      atomicWriteFile(path.join(srcDir, 'root_meta_info.before.json'), indexRaw);
      const entry = buildRootMetaStoreEntry({
        draftId,
        draftName: finalName,
        draftDir: destDir,
        rootDir,
        coverFile,
        materialsSizeBytes,
        durationUs: draftInfo.duration || draftMeta.tm_duration || 0,
        createdUs: draftMeta.tm_draft_create || nowMs * 1000,
        modifiedUs: nowMs * 1000,
        newVersion: draftInfo.new_version || '110.0.0'
      });
      indexData.all_draft_store = [
        entry,
        ...indexData.all_draft_store.filter(item => item?.draft_id !== draftId)
      ];
      atomicWriteFile(indexPath, JSON.stringify(indexData, null, 2) + '\n');
      indexUpdated = true;
    }

    return {
      installed: true,
      installedDir: destDir,
      draftName: finalName,
      draftId,
      indexUpdated,
      materialsSizeBytes
    };
  } catch (err) {
    removeSafe(stageDir);
    throw err;
  }
}

export function exportNle({
  format,
  baseOutputPath,
  clips,
  width,
  height,
  fps = 24,
  totalDuration,
  voiceover = null,
  bgm = null,
  bgmTracks = null,
  sfx = [],
  texts = [],
  overlays = [],
  cues = [],
  markers = [],
  subtitleStyle = null,
  srtText = '',
  coverSrc = null,
  copyMedia = false,
  platform = process.platform
}) {
  const fmt = String(format || '').toLowerCase();
  const dir = path.dirname(baseOutputPath);
  const stem = path.basename(baseOutputPath, path.extname(baseOutputPath));

  if (fmt === 'fcpxml') {
    const outPath = path.join(dir, `${stem}.fcpxml`);
    const hasTransitions = clips.some((c, idx) => idx > 0 && transitionDurationSec(c, fps) > 0);
    const audioAssets = [];
    const audioRefBySrc = new Map();
    const ensureAudioAsset = (absSrc, name, durSec) => {
      if (audioRefBySrc.has(absSrc)) return audioRefBySrc.get(absSrc);
      const id = `ra${audioAssets.length + 1}`;
      audioRefBySrc.set(absSrc, id);
      audioAssets.push(
        `    <asset id="${id}" name="${xmlEscape(name)}" src="${xmlEscape(pathToFileURL(absSrc).href)}" hasVideo="0" hasAudio="1" duration="${length(durSec || totalDuration, fps)}"/>`
      );
      return id;
    };

    const bgmItems = collectBgmItems(bgm, bgmTracks, totalDuration);
    const sfxItems = (Array.isArray(sfx) ? sfx : [])
      .filter(s => s?.absSrc)
      .map((s, idx) => ({
        name: s.name || path.basename(s.absSrc, path.extname(s.absSrc)) || `SFX ${idx + 1}`,
        absSrc: s.absSrc,
        at: Math.max(0, Number(s.at ?? s.start ?? 0)),
        start: 0,
        duration: Number(s.duration) > 0 ? Number(s.duration) : 1,
        sourceDuration: Number(s.duration) > 0 ? Number(s.duration) : 1,
        volume: s.volume
      }));
    const sfxLanes = packLanes(sfxItems);

    const voItems = (Array.isArray(voiceover) ? voiceover : (voiceover?.absSrc ? [voiceover] : []))
      .filter(v => v?.absSrc)
      .map((v, idx) => {
        const at = Math.max(0, Number(v.at ?? v.start ?? 0));
        const maxRem = Math.max(0.1, totalDuration - at);
        const dur = Number(v.duration) > 0 ? Math.min(maxRem, Number(v.duration)) : maxRem;
        return {
          name: v.name || (idx > 0 ? `Voiceover ${idx + 1}` : 'Voiceover'),
          absSrc: v.absSrc,
          at,
          start: 0,
          duration: dur,
          sourceDuration: Number(v.duration) > 0 ? Number(v.duration) : dur,
          volume: v.volume
        };
      });
    for (const c of clips) {
      if (c.absDub) ensureAudioAsset(c.absDub, `${c.id}_dub`, c.dubDuration || c.clipDuration);
    }
    for (const v of voItems) ensureAudioAsset(v.absSrc, v.name, v.sourceDuration);
    for (const b of bgmItems) ensureAudioAsset(b.absSrc, b.name, b.sourceDuration);
    for (const s of sfxItems) ensureAudioAsset(s.absSrc, s.name, s.sourceDuration);

    const resourceLines = [
      `    <format id="r1" name="FFVideoFormat${width}x${height}p${fps}" frameDuration="1/${fps}s" width="${width}" height="${height}"/>`,
      ...(hasTransitions ? [`    <effect id="e1" name="Cross Dissolve" uid="${FCP_CROSS_DISSOLVE_UID}"/>`] : []),
      ...clips.map((c, idx) =>
        `    <asset id="r${idx + 2}" name="${xmlEscape(c.id)}" src="${xmlEscape(pathToFileURL(c.absSrc).href)}" hasVideo="1" hasAudio="${c.hasAudio ? 1 : 0}" duration="${length(c.sourceDuration, fps)}"/>`
      ),
      ...audioAssets
    ];

    const renderAttachedAudio = ({ ref, lane, offsetFrames, name, startSec, durSec, role, volume }) => {
      const volDb = volumeDbAttr(volume);
      const open = `            <asset-clip ref="${ref}" lane="${lane}" offset="${offsetFrames}/${fps}s" name="${xmlEscape(name)}" start="${position(startSec, fps)}" duration="${length(durSec, fps)}" role="${role}"`;
      if (!volDb) return `${open}/>`;
      return `${open}>\n              <adjust-volume amount="${volDb}"/>\n            </asset-clip>`;
    };

    const spineLines = [];
    clips.forEach((c, idx) => {
      if (idx > 0) {
        const transDur = transitionDurationSec(c, fps);
        if (transDur > 0) {
          const transName = c.transitionIn.type || 'dissolve';
          const transOffset = Math.max(0, c.timelineStart - (c.dissolveDur > 0 ? 0 : transDur / 2));
          spineLines.push(
            `          <transition name="${xmlEscape(transName)}" offset="${position(transOffset, fps)}" duration="${length(transDur, fps)}"><filter-video ref="e1" name="${xmlEscape(transName)}"/></transition>`
          );
        }
      }
      const nested = [];
      const anchorStartFrames = toFrame(c.trimStart, fps);
      if (c.absDub) {
        nested.push(renderAttachedAudio({
          ref: ensureAudioAsset(c.absDub, `${c.id}_dub`, c.dubDuration || c.clipDuration),
          lane: -1,
          offsetFrames: anchorStartFrames,
          name: `${c.id}_dub`,
          startSec: 0,
          durSec: Math.min(c.clipDuration, c.dubDuration || c.clipDuration),
          role: 'dialogue',
          volume: 1
        }));
      }
      if (idx === 0) {
        let lane = -2;
        for (const v of voItems) {
          nested.push(renderAttachedAudio({
            ref: ensureAudioAsset(v.absSrc, v.name, v.sourceDuration),
            lane: lane--,
            offsetFrames: anchorStartFrames + toFrame(v.at, fps),
            name: v.name,
            startSec: 0,
            durSec: v.duration,
            role: 'dialogue',
            volume: v.volume
          }));
        }
        for (const b of bgmItems) {
          nested.push(renderAttachedAudio({
            ref: ensureAudioAsset(b.absSrc, b.name, b.sourceDuration),
            lane: lane--,
            offsetFrames: anchorStartFrames + toFrame(b.at, fps),
            name: b.name,
            startSec: b.start,
            durSec: b.duration,
            role: 'music',
            volume: b.volume
          }));
        }
        for (const sfxLane of sfxLanes) {
          const curLane = lane--;
          for (const s of sfxLane) {
            nested.push(renderAttachedAudio({
              ref: ensureAudioAsset(s.absSrc, s.name, s.sourceDuration),
              lane: curLane,
              offsetFrames: anchorStartFrames + toFrame(s.at, fps),
              name: s.name,
              startSec: 0,
              durSec: s.duration,
              role: 'effects',
              volume: s.volume
            }));
          }
        }
      }
      const attrs = `ref="r${idx + 2}" offset="${position(c.timelineStart, fps)}" name="${xmlEscape(c.id)}" start="${position(c.trimStart, fps)}" duration="${clipLength(c, fps)}"`;
      if (!nested.length) {
        spineLines.push(`          <asset-clip ${attrs}/>`);
      } else {
        spineLines.push(`          <asset-clip ${attrs}>\n${nested.join('\n')}\n          </asset-clip>`);
      }
    });

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
${resourceLines.join('\n')}
  </resources>
  <library>
    <event name="${xmlEscape(stem)}">
      <project name="${xmlEscape(stem)}">
        <sequence format="r1" duration="${length(totalDuration, fps)}">
          <spine>
${spineLines.join('\n')}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
    atomicWriteFile(outPath, xml);
    return outPath;
  }

  if (fmt === 'otio') {
    const outPath = path.join(dir, `${stem}.otio`);
    const videoChildren = [];
    clips.forEach((c, idx) => {
      if (idx > 0) {
        const transDur = transitionDurationSec(c, fps);
        if (transDur > 0) {
          const totalFrames = Math.max(1, toFrame(transDur, fps));
          const inOffset = Math.min(Math.floor(totalFrames / 2), Math.max(0, toFrame(clips[idx - 1].clipDuration, fps)));
          const outOffset = Math.min(totalFrames - inOffset, Math.max(0, toFrame(c.clipDuration, fps)));
          videoChildren.push({
            OTIO_SCHEMA: 'Transition.1',
            name: c.transitionIn.type || 'dissolve',
            transition_type: 'SMPTE_Dissolve',
            in_offset: otioTime(inOffset, fps),
            out_offset: otioTime(outOffset, fps),
            metadata: { ob_nano: { type: c.transitionIn.type || 'dissolve' } }
          });
        }
      }
      videoChildren.push({
        OTIO_SCHEMA: 'Clip.2',
        name: c.id,
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          target_url: pathToFileURL(c.absSrc).href
        },
        source_range: otioRange(toFrame(c.trimStart, fps), toFrame(c.clipDuration, fps), fps)
      });
    });

    const otioMarkers = (Array.isArray(markers) ? markers : [])
      .filter(m => m && Number.isFinite(Number(m.at)))
      .map(m => {
        const at = Math.max(0, Number(m.at));
        const dur = m.end != null && Number(m.end) > at ? Number(m.end) - at : 0;
        return {
          OTIO_SCHEMA: 'Marker.2',
          name: String(m.note || m.code || 'marker'),
          color: m.severity === 'error' ? 'RED' : m.severity === 'warn' ? 'YELLOW' : 'GREEN',
          marked_range: {
            OTIO_SCHEMA: 'TimeRange.1',
            start_time: otioTime(toFrame(at, fps), fps),
            duration: otioTime(Math.max(0, toFrame(dur, fps)), fps)
          },
          metadata: {
            ob_nano: {
              ...(m.clipId ? { clipId: m.clipId } : {}),
              ...(m.source ? { source: m.source } : {}),
              ...(m.severity ? { severity: m.severity } : {}),
              ...(m.code ? { code: m.code } : {}),
              ...(m.resolved ? { resolved: true } : {})
            }
          }
        };
      });

    const tracks = [
      {
        OTIO_SCHEMA: 'Track.1',
        name: 'Video',
        kind: 'Video',
        ...(otioMarkers.length ? { markers: otioMarkers } : {}),
        children: videoChildren
      }
    ];

    const dubItems = clips
      .filter(c => c.absDub)
      .map(c => ({
        name: `${c.id}_dub`,
        absSrc: c.absDub,
        at: c.timelineStart,
        start: 0,
        duration: Math.min(c.clipDuration, c.dubDuration || c.clipDuration)
      }));
    const voList = (Array.isArray(voiceover) ? voiceover : (voiceover?.absSrc ? [voiceover] : []))
      .filter(v => v?.absSrc)
      .map((v, idx) => {
        const at = Math.max(0, Number(v.at ?? v.start ?? 0));
        const maxRem = Math.max(0.1, totalDuration - at);
        return {
          name: v.name || (idx > 0 ? `Voiceover ${idx + 1}` : 'Voiceover'),
          absSrc: v.absSrc,
          at,
          start: 0,
          duration: Number(v.duration) > 0 ? Math.min(maxRem, Number(v.duration)) : maxRem,
          volume: v.volume
        };
      });
    if (dubItems.length) {
      tracks.push(buildOtioAudioTrack('Dub', dubItems, fps));
    }
    if (voList.length) {
      tracks.push(buildOtioAudioTrack(voList.length === 1 && voList[0].name ? voList[0].name : 'Voiceover', voList, fps));
    }

    const sfxItems = (Array.isArray(sfx) ? sfx : [])
      .filter(s => s?.absSrc)
      .map((s, idx) => ({
        name: s.name || path.basename(s.absSrc, path.extname(s.absSrc)) || `SFX ${idx + 1}`,
        absSrc: s.absSrc,
        at: Math.max(0, Number(s.at ?? s.start ?? 0)),
        start: 0,
        duration: Number(s.duration) > 0 ? Number(s.duration) : 1,
        volume: s.volume
      }));
    const sfxLanes = packLanes(sfxItems);
    sfxLanes.forEach((lane, idx) => {
      tracks.push(buildOtioAudioTrack(sfxLanes.length > 1 ? `SFX ${idx + 1}` : 'SFX', lane, fps));
    });

    const bgmItems = collectBgmItems(bgm, bgmTracks, totalDuration);
    const bgmLanes = packLanes(bgmItems);
    bgmLanes.forEach((lane, idx) => {
      tracks.push(buildOtioAudioTrack(bgmLanes.length > 1 ? `BGM ${idx + 1}` : 'BGM', lane, fps));
    });

    const doc = {
      OTIO_SCHEMA: 'Timeline.1',
      name: stem,
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        children: tracks
      }
    };
    atomicWriteFile(outPath, JSON.stringify(doc, null, 2) + '\n');
    return outPath;
  }

  if (fmt === 'jianying') {
    const draftDir = path.join(dir, `${stem}_jianying_draft`);
    writeJianyingDraft(draftDir, {
      name: stem,
      clips,
      width,
      height,
      fps,
      totalDuration,
      voiceover,
      bgm,
      bgmTracks,
      sfx,
      texts,
      overlays,
      cues,
      subtitleStyle,
      srtText,
      coverSrc,
      copyMedia,
      platform
    });
    return draftDir;
  }

  return null;
}
