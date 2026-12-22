// Zero-dependency NLE timeline exporters: FCPXML 1.9, OpenTimelineIO (.otio), and Jianying draft JSON.
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { atomicWriteFile } from './security.js';

function xmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toRational(sec, fps = 24) {
  const frames = Math.max(1, Math.round(sec * fps));
  return `${frames}/${fps}s`;
}

export function exportNle({ format, baseOutputPath, clips, width, height, fps = 24, totalDuration, bgm = null }) {
  const fmt = String(format || '').toLowerCase();
  const dir = path.dirname(baseOutputPath);
  const stem = path.basename(baseOutputPath, path.extname(baseOutputPath));

  if (fmt === 'fcpxml') {
    const outPath = path.join(dir, `${stem}.fcpxml`);
    const resources = clips.map((c, idx) =>
      `    <asset id="r${idx + 2}" name="${xmlEscape(c.id)}" src="${xmlEscape(pathToFileURL(c.absSrc).href)}" hasVideo="1" hasAudio="${c.hasAudio ? 1 : 0}" duration="${toRational(c.sourceDuration, fps)}"/>`
    ).join('\n');
    const spine = clips.map((c, idx) =>
      `          <asset-clip ref="r${idx + 2}" offset="${toRational(c.timelineStart, fps)}" name="${xmlEscape(c.id)}" start="${toRational(c.trimStart, fps)}" duration="${toRational(c.clipDuration, fps)}"/>`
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
        <sequence format="r1" duration="${toRational(totalDuration, fps)}">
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
    const outPath = path.join(dir, `${stem}_jianying_draft.json`);
    const us = sec => Math.round(sec * 1_000_000);
    const videos = [];
    const segments = [];
    for (const c of clips) {
      const matId = crypto.randomUUID();
      videos.push({
        id: matId,
        type: 'video',
        path: c.absSrc,
        material_name: c.id,
        width,
        height,
        duration: us(c.sourceDuration)
      });
      segments.push({
        id: crypto.randomUUID(),
        material_id: matId,
        source_timerange: { start: us(c.trimStart), duration: us(c.trimEnd - c.trimStart) },
        target_timerange: { start: us(c.timelineStart), duration: us(c.clipDuration) },
        // Average speed (speed ramps are exported as their average).
        speed: Number(((c.trimEnd - c.trimStart) / c.clipDuration).toFixed(4))
      });
    }
    const audios = bgm ? [{ id: crypto.randomUUID(), type: 'music', path: bgm.absSrc, duration: us(totalDuration) }] : [];
    const draft = {
      canvas_config: { width, height, ratio: `${width}:${height}` },
      fps,
      duration: us(totalDuration),
      materials: { videos, audios },
      tracks: [
        { id: crypto.randomUUID(), type: 'video', segments },
        ...(audios.length ? [{
          id: crypto.randomUUID(),
          type: 'audio',
          segments: [{ id: crypto.randomUUID(), material_id: audios[0].id, source_timerange: { start: 0, duration: us(totalDuration) }, target_timerange: { start: 0, duration: us(totalDuration) } }]
        }] : [])
      ]
    };
    atomicWriteFile(outPath, JSON.stringify(draft, null, 2) + '\n');
    return outPath;
  }

  return null;
}
