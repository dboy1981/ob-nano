import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import { findChrome, probeMedia, runFfmpeg, writeConcatList } from '../src/ffmpeg.js';
import { callTool } from '../src/mcp-server.js';
import { exportNle } from '../src/nle-export.js';
import { assertDistinctOutput, isWithin, readJsonFile, removeSafe, renameSafe, samePath, stripBom } from '../src/security.js';
import { writeZip } from '../distribution/zip-writer.mjs';

const tmp = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-xos-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('原片保护：大小写不同的同一文件也算同一文件', t => {
  const dir = tmp(t);
  const src = path.join(dir, 'Clip.mp4');
  fs.writeFileSync(src, 'x');
  const variant = path.join(dir, 'clip.MP4');
  const caseInsensitiveDisk = fs.existsSync(variant);
  assert.equal(samePath(src, variant), caseInsensitiveDisk);
  if (caseInsensitiveDisk) assert.throws(() => assertDistinctOutput(variant, [src]), /原片|覆盖|overwrite|同一/i);
  // Not-yet-existing outputs compare by path: case-insensitive on Windows and macOS, exact on Linux.
  const a = path.join(dir, 'Out.mp4');
  const b = path.join(dir, 'out.mp4');
  assert.equal(samePath(a, b, 'win32'), true);
  assert.equal(samePath(a, b, 'darwin'), true);
  assert.equal(samePath(a, b, 'linux'), false);
  assert.doesNotThrow(() => assertDistinctOutput(path.join(dir, 'other.mp4'), [src]));
});

test('目录归属：名为 "..foo" 的子目录仍在根目录内，".." 之外不算', () => {
  const root = path.resolve('/r/project');
  assert.equal(isWithin(path.join(root, '..foo', 'a.mp4'), root), true);
  assert.equal(isWithin(path.join(root, 'a.mp4'), root), true);
  assert.equal(isWithin(root, root), true);
  assert.equal(isWithin(path.resolve('/r/project-other/a.mp4'), root), false);
  assert.equal(isWithin(path.resolve('/r/a.mp4'), root), false);
});

test('UTF-8 BOM：Windows 编辑器保存的 JSON 时间线可以直接读取', async t => {
  assert.equal(stripBom('\ufeff{"a":1}'), '{"a":1}');
  assert.equal(stripBom('plain'), 'plain');
  const dir = tmp(t);
  const file = path.join(dir, 'bom.json');
  fs.writeFileSync(file, '\ufeff{"x":[1,2]}\r\n');
  assert.deepEqual(readJsonFile(file), { x: [1, 2] });

  await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:size=160x90:rate=24:duration=1',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'a.mp4')]);
  const tlPath = path.join(dir, 'tl.json');
  const tl = { output: { path: 'out.mp4', aspect: '16:9', resolution: '540p', fps: 24 }, clips: [{ src: 'a.mp4' }] };
  fs.writeFileSync(tlPath, '\ufeff' + JSON.stringify(tl, null, 2).replace(/\n/g, '\r\n'));
  const dry = await callTool('ob_render', { timelinePath: tlPath, dryRun: true });
  assert.equal(dry.estimatedDuration, 1);
});

test('concat 列表：同目录用相对名，名字里的引号、空格、中文、#、% 都能拼接', async t => {
  const dir = tmp(t);
  const names = ["it's a 片段 #1.mp4", 'b 100%.mp4'];
  for (const n of names) {
    await runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:size=160x90:rate=24:duration=0.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, n)]);
  }
  const list = path.join(dir, 'list.txt');
  writeConcatList(list, names.map(n => path.join(dir, n)));
  const text = fs.readFileSync(list, 'utf8');
  assert.equal(text, "file 'it'\\''s a 片段 #1.mp4'\nfile 'b 100%.mp4'\n");
  assert.doesNotMatch(text, /[A-Za-z]:\\|\\\\/);
  const out = path.join(dir, 'joined.mp4');
  await runFfmpeg(['-nostdin', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out]);
  const info = await probeMedia(out);
  assert.ok(Math.abs(info.duration - 1) < 0.1, `duration ${info.duration}`);

  // Files outside the list's folder: absolute path with forward slashes only.
  const sub = path.join(dir, 'lists');
  fs.mkdirSync(sub);
  const outer = path.join(sub, 'l.txt');
  writeConcatList(outer, [path.join(dir, names[1])]);
  const line = fs.readFileSync(outer, 'utf8').trim();
  assert.equal(line, `file '${path.join(dir, names[1]).split(path.sep).join('/')}'`);
});

test('renameSafe：跨盘 EXDEV 时改为复制再删除', t => {
  const dir = tmp(t);
  const from = path.join(dir, 'a.bin');
  const to = path.join(dir, 'b.bin');
  fs.writeFileSync(from, 'payload');
  t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' });
  });
  renameSafe(from, to);
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(to, 'utf8'), 'payload');
  assert.equal(fs.existsSync(from), false);
});

test('removeSafe：Windows 遇短暂占用自动退避重试，非 Windows 或非占用错误立即抛出', t => {
  const dir = tmp(t);
  const file = path.join(dir, 'temp.mp4');
  fs.writeFileSync(file, 'x');
  removeSafe(file);
  assert.equal(fs.existsSync(file), false);
  removeSafe(file); // force: true ignores already-deleted path

  // Windows transient locks (EBUSY / EPERM / EACCES / ENOTEMPTY) retry until unlocked.
  const codes = ['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'];
  const waits = [];
  let seenOpts = null;
  removeSafe('C:\\tmp\\seg.mp4', {
    recursive: true,
    platform: 'win32',
    sleep: ms => waits.push(ms),
    rm: (_p, opts) => {
      seenOpts = opts;
      const code = codes.shift();
      if (code) throw Object.assign(new Error(code), { code });
    }
  });
  assert.deepEqual(seenOpts, { recursive: true, force: true });
  assert.deepEqual(waits, [50, 100, 150, 200]);

  // Windows gives up after 10 retries (11 attempts total).
  let attempts = 0;
  const maxWaits = [];
  assert.throws(() => removeSafe('C:\\tmp\\stuck.mp4', {
    platform: 'win32',
    sleep: ms => maxWaits.push(ms),
    rm: () => {
      attempts++;
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    }
  }), { code: 'EBUSY' });
  assert.equal(attempts, 11);
  assert.equal(maxWaits.length, 10);

  // Non-lock error on Windows and any error on Linux fail immediately without sleeping.
  for (const [platform, code] of [['win32', 'EINVAL'], ['linux', 'EBUSY']]) {
    let calls = 0;
    const slept = [];
    assert.throws(() => removeSafe('/tmp/a', {
      platform,
      sleep: ms => slept.push(ms),
      rm: () => {
        calls++;
        throw Object.assign(new Error(code), { code });
      }
    }), { code });
    assert.equal(calls, 1);
    assert.deepEqual(slept, []);
  }
});

test('findChrome：Windows 查 32 位 Program Files 与 PATH 里的 Edge，Linux 查 PATH 里的 microsoft-edge 并优先 Chrome', t => {
  const dir = tmp(t);
  const pf86 = path.join(dir, 'pf86');
  const edge = path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
  fs.mkdirSync(path.dirname(edge), { recursive: true });
  fs.writeFileSync(edge, '');
  const winEnv = { ProgramFiles: path.join(dir, 'pf'), 'ProgramFiles(x86)': pf86, LOCALAPPDATA: path.join(dir, 'local'), PATH: '' };
  assert.equal(findChrome('win32', winEnv, path.join(dir, 'home')), edge);

  // Edge on PATH (Windows): msedge.exe.
  const winBin = path.join(dir, 'winbin');
  fs.mkdirSync(winBin);
  fs.writeFileSync(path.join(winBin, 'msedge.exe'), '');
  assert.equal(findChrome('win32', { ...winEnv, 'ProgramFiles(x86)': path.join(dir, 'none'), PATH: winBin }, path.join(dir, 'home')),
    path.join(winBin, 'msedge.exe'));

  // Linux: Edge on PATH is found unless the machine also has Chrome/Chromium, which is preferred.
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'microsoft-edge'), '');
  const home = path.join(dir, 'home');
  const got = findChrome('linux', { PATH: bin }, home);
  const preferred = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];
  assert.ok(got === path.join(bin, 'microsoft-edge') || preferred.includes(path.basename(got)), got);
  // A Chrome on PATH wins over one in the system folders.
  fs.writeFileSync(path.join(bin, 'google-chrome'), '');
  assert.equal(findChrome('linux', { PATH: bin }, home), path.join(bin, 'google-chrome'));

  const explicit = path.join(dir, 'my chrome');
  fs.writeFileSync(explicit, '');
  assert.equal(findChrome('win32', { ...winEnv, OB_NANO_CHROME: explicit }, dir), explicit);
});

test('NLE 导出：素材地址是标准 file URL（空格、#、中文已编码）', t => {
  const dir = tmp(t);
  const absSrc = path.join(dir, '素材 #1.mp4');
  const clip = { id: 'c1', absSrc, hasAudio: true, sourceDuration: 2, timelineStart: 0, trimStart: 0, clipDuration: 2 };
  const base = path.join(dir, 'cut.mp4');
  const fcp = exportNle({ format: 'fcpxml', baseOutputPath: base, clips: [clip], width: 1280, height: 720, fps: 24, totalDuration: 2 });
  const xml = fs.readFileSync(fcp, 'utf8');
  const src = xml.match(/src="([^"]+)"/)[1].replace(/&amp;/g, '&');
  assert.match(src, /^file:\/\/\//);
  assert.doesNotMatch(src, /[ #]/);
  assert.equal(decodeURIComponent(new URL(src).pathname).endsWith('素材 #1.mp4'), true);

  const otio = exportNle({ format: 'otio', baseOutputPath: base, clips: [clip], width: 1280, height: 720, fps: 24, totalDuration: 2 });
  const doc = JSON.parse(fs.readFileSync(otio, 'utf8'));
  const target = doc.tracks.children[0].children[0].media_reference.target_url;
  assert.equal(target, src);
});

test('FCPXML 导出：首镜从第 0 帧开始，镜头首尾相接，不重叠也不留空', t => {
  const dir = tmp(t);
  const fps = 24;
  const clipsOf = (durations, trims) => {
    let at = 0;
    return durations.map((clipDuration, i) => {
      const clip = {
        id: `c${i}`, absSrc: path.join(dir, `c${i}.mp4`), hasAudio: true, sourceDuration: 5,
        timelineStart: Number(at.toFixed(3)), trimStart: trims[i], clipDuration
      };
      at += clipDuration;
      return clip;
    });
  };
  for (const [durations, trims] of [[[2, 3], [0, 0.5]], [[1.23, 0.77, 1.11, 2.02, 0.98], [0, 0, 0.5, 0, 1]]]) {
    const total = durations.reduce((a, b) => a + b, 0);
    const file = exportNle({
      format: 'fcpxml', baseOutputPath: path.join(dir, 'cut.mp4'), clips: clipsOf(durations, trims),
      width: 1280, height: 720, fps, totalDuration: total
    });
    const xml = fs.readFileSync(file, 'utf8');
    const rows = [...xml.matchAll(/<asset-clip [^>]*offset="(\d+)\/24s"[^>]*start="(\d+)\/24s" duration="(\d+)\/24s"/g)]
      .map(m => m.slice(1).map(Number));
    assert.equal(rows.length, durations.length);
    let end = 0;
    rows.forEach(([offset, start, frames], i) => {
      assert.equal(offset, end, `第 ${i + 1} 镜没有接上前一镜`);
      assert.equal(start, Math.round(trims[i] * fps), `第 ${i + 1} 镜的源素材入点不对`);
      end = offset + frames;
    });
    assert.equal(end, Math.round(total * fps));
  }
});

test('zip-writer：不依赖 zip 命令，目录项、中文名、内容与 CRC 正确', t => {
  const dir = tmp(t);
  const root = path.join(dir, 'pkg');
  fs.mkdirSync(path.join(root, 'sub 目录'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello '.repeat(200));
  fs.writeFileSync(path.join(root, 'sub 目录', '说明.md'), '# 你好\n');
  fs.writeFileSync(path.join(root, 'sub 目录', '.DS_Store'), 'junk');
  const zip = path.join(dir, 'out.zip');
  const { entries } = writeZip(zip, dir, ['pkg']);
  const buf = fs.readFileSync(zip);

  const found = {};
  let off = 0;
  while (buf.readUInt32LE(off) === 0x04034b50) {
    const method = buf.readUInt16LE(off + 8);
    const crc = buf.readUInt32LE(off + 14);
    const size = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extra = buf.readUInt16LE(off + 28);
    const name = buf.subarray(off + 30, off + 30 + nameLen).toString('utf8');
    const body = buf.subarray(off + 30 + nameLen + extra, off + 30 + nameLen + extra + size);
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(zlib.crc32(data), crc, name);
    found[name] = data.toString('utf8');
    off += 30 + nameLen + extra + size;
  }
  assert.equal(buf.readUInt32LE(off), 0x02014b50);
  assert.deepEqual(Object.keys(found), ['pkg/', 'pkg/a.txt', 'pkg/sub 目录/', 'pkg/sub 目录/说明.md']);
  assert.equal(entries, 4);
  assert.equal(found['pkg/sub 目录/说明.md'], '# 你好\n');
  assert.equal(found['pkg/a.txt'], 'hello '.repeat(200));
});
