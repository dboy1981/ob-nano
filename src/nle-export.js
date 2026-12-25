// Zero-dependency NLE timeline exporters: FCPXML 1.9, OpenTimelineIO (.otio),
// and Jianying Pro multi-track draft packages (macOS / Windows v5.9+ compatible).
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildJianyingDraft, detectJianyingDraftRoot, parseCssColorRgb } from "./jianying-draft.js";
import { atomicWriteFile } from "./security.js";

export { buildJianyingDraft, detectJianyingDraftRoot, parseCssColorRgb };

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

function sameRealFile(a, b, platform = process.platform) {
  try {
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    return platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  } catch {
    return false;
  }
}

// Write a complete Jianying Pro multi-track draft package directory to disk.
export function writeJianyingDraft(draftDir, spec = {}) {
  const absDir = path.resolve(draftDir);
  const pkg = buildJianyingDraft({ ...spec, draftDirPath: absDir });
  fs.mkdirSync(path.join(absDir, 'Resources'), { recursive: true });
  for (const f of pkg.files) {
    atomicWriteFile(path.join(absDir, f.relPath), f.content);
  }
  for (const item of pkg.resourceCopies) {
    const dest = path.join(absDir, item.relPath);
    if (sameRealFile(item.src, dest, spec.platform)) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(item.src, dest);
  }
  return { dir: absDir, ...pkg };
}

export function exportNle({
  format,
  baseOutputPath,
  clips,
  width,
  height,
  fps = 24,
  totalDuration,
  bgm = null,
  bgmTracks = null,
  sfx = [],
  texts = [],
  cues = [],
  srtText = '',
  copyMedia = false,
  platform = process.platform
}) {
  const fmt = String(format || '').toLowerCase();
  const dir = path.dirname(baseOutputPath);
  const stem = path.basename(baseOutputPath, path.extname(baseOutputPath));

  if (fmt === 'fcpxml') {
    const outPath = path.join(dir, `${stem}.fcpxml`);
    const resources = clips.map((c, idx) =>
      `    <asset id="r${idx + 2}" name="${xmlEscape(c.id)}" src="${xmlEscape(pathToFileURL(c.absSrc).href)}" hasVideo="1" hasAudio="${c.hasAudio ? 1 : 0}" duration="${length(c.sourceDuration, fps)}"/>`
    ).join('\n');
    const spine = clips.map((c, idx) =>
      `          <asset-clip ref="r${idx + 2}" offset="${position(c.timelineStart, fps)}" name="${xmlEscape(c.id)}" start="${position(c.trimStart, fps)}" duration="${clipLength(c, fps)}"/>`
    ).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.9">
  <resources>
    <format id="r1" name="FFVideoFormat${width}x${height}p${fps}" frameDuration="1/${fps}s" width="${width}" height="${height}"/>
${resources}
  </resources>
  <library>
    <event name="${xmlEscape(stem)}">
      <project name="${xmlEscape(stem)}">
        <sequence format="r1" duration="${length(totalDuration, fps)}">
          <spine>
${spine}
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
    const doc = {
      OTIO_SCHEMA: 'Timeline.1',
      name: stem,
      tracks: {
        OTIO_SCHEMA: 'Stack.1',
        children: [
          {
            OTIO_SCHEMA: 'Track.1',
            name: 'Video',
            kind: 'Video',
            children: clips.map(c => ({
              OTIO_SCHEMA: 'Clip.2',
              name: c.id,
              media_reference: {
                OTIO_SCHEMA: 'ExternalReference.1',
                target_url: pathToFileURL(c.absSrc).href
              },
              source_range: {
                OTIO_SCHEMA: 'TimeRange.1',
                start_time: { OTIO_SCHEMA: 'RationalTime.1', rate: fps, value: Math.round(c.trimStart * fps) },
                duration: { OTIO_SCHEMA: 'RationalTime.1', rate: fps, value: Math.round(c.clipDuration * fps) }
              }
            }))
          }
        ]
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
      bgm,
      bgmTracks,
      sfx,
      texts,
      cues,
      srtText,
      copyMedia,
      platform
    });
    return draftDir;
  }

  return null;
}
