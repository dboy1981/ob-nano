// Jobs for measuring how well an agent uses OB-Nano. Each one makes its own project folder, says what the user
// wants (prompt), and judges the result from files alone.
//   make(p)   writes the project; what it returns is kept away from the agent and given to check
//   check(p)  -> { name: true | false | 'what is wrong' }
import fs from 'node:fs';
import path from 'node:path';
import { probeMedia, runFfmpeg } from '../../src/ffmpeg.js';
import { callTool } from '../../src/mcp-server.js';
import { loadTimelineLayout } from '../../src/timeline-edit.js';
import { reviewLayout } from '../../src/visual-review.js';
import { normalizeTexts } from '../../src/text-layers.js';
import { CASES, damage } from '../qc/samples.js';

const ff = args => runFfmpeg(['-nostdin', '-y', '-v', 'error', ...args]);
const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', '48000', '-movflags', '+faststart'];
const faultOf = name => CASES.find(c => c.name === name).vf;

// The files of one job. `size` is the short side of made pictures; tests use a small one.
export function project(dir, { size = 720, voice, speak = (text, out) => speakWithTts(text, out, voice) } = {}) {
  const file = name => path.join(dir, ...name.split('/'));
  const p = {
    dir, file,
    read: name => JSON.parse(fs.readFileSync(file(name), 'utf8')),
    write(name, value) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      fs.writeFileSync(file(name), JSON.stringify(value, null, 2));
    },
    // A moving picture in its own colour with a soft tone; hold adds a dead tail.
    async take(name, { hue = 0, seconds = 2, hold = 0, vf = 'null' } = {}) {
      fs.mkdirSync(path.dirname(file(name)), { recursive: true });
      const total = seconds + hold;
      await ff(['-f', 'lavfi', '-i', `testsrc2=s=${size}x${Math.round(size * 8 / 9) * 2}:r=24:d=${seconds}`,
        '-f', 'lavfi', '-i', `sine=f=${200 + hue}:r=48000:d=${seconds}`,
        '-vf', `hue=h=${hue},tpad=stop_mode=clone:stop_duration=${hold},${vf}`, '-af', `volume=0.5,apad=whole_dur=${total}`,
        ...ENCODE, '-t', String(total), file(name)]);
    },
    // Someone talking: every line is followed by its pause. Returns [start, end] per line.
    async talk(name, lines, { wide = false } = {}) {
      const voice = [];
      for (const [i, { text }] of lines.entries()) voice.push(await speak(text, file(`voice-${i}.wav`)));
      const graph = lines.map(({ pause = 0.3 }, i) => `[${i + 1}:a]aresample=48000,aformat=channel_layouts=mono,apad=pad_dur=${pause}[a${i}]`);
      const long = Math.round(size * 8 / 9) * 2;
      const total = voice.reduce((sum, v, i) => sum + v.seconds + (lines[i].pause ?? 0.3), 0);
      await ff(['-f', 'lavfi', '-i', `testsrc2=s=${wide ? `${long}x${size}` : `${size}x${long}`}:r=24:d=${total}`,
        ...voice.flatMap(v => ['-i', v.file]), '-filter_complex', `${graph.join(';')};${lines.map((_, i) => `[a${i}]`).join('')}concat=n=${lines.length}:v=0:a=1[a]`,
        '-map', '0:v', '-map', '[a]', ...ENCODE, '-t', String(total), file(name)]);
      let at = 0;
      return voice.map((v, i) => {
        fs.rmSync(v.file);
        const span = [at, at + v.seconds];
        at = span[1] + (lines[i].pause ?? 0.3);
        return span;
      });
    }
  };
  return p;
}

async function speakWithTts(text, out, voice) {
  await callTool('ob_synth', { mode: 'tts', text, out, ...(voice && { voice }) });
  return { file: out, seconds: (await probeMedia(out)).duration };
}

const isTake = (clip, name) => path.basename(String(clip.src)) === name;
const srcs = tl => tl.clips.map(c => path.basename(String(c.src)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const vertical = (name, extra = {}) => ({ path: name, aspect: '9:16', resolution: '540p', fps: 24, ...extra });

// The film plays to the end, is as long as timeline.json says, and is newer than `since`.
async function filmOf(p, name = 'final.mp4', since = 0) {
  if (!fs.existsSync(p.file(name))) return { [`有成片 ${name}`]: false };
  const info = await probeMedia(p.file(name));
  const plays = await runFfmpeg(['-nostdin', '-v', 'error', '-xerror', '-i', p.file(name), '-f', 'null', '-']).then(() => true, err => err.message.slice(0, 200));
  const { total } = await loadTimelineLayout({ timelinePath: p.file('timeline.json') });
  return {
    '成片能完整播放': plays,
    '成片与时间线一致': Math.abs(info.duration - total) < 0.3 || `成片 ${info.duration.toFixed(2)} 秒，时间线 ${total.toFixed(2)} 秒`,
    '竖屏 9:16': Math.abs(info.video.width / info.video.height - 9 / 16) < 0.01 || `${info.video.width}x${info.video.height}`,
    ...(since && { '重新出过片': fs.statSync(p.file(name)).mtimeMs > since })
  };
}

// Seconds of [a, b] in the source that the cut still shows.
const shown = (tl, name, [a, b]) => tl.clips.filter(c => isTake(c, name))
  .reduce((sum, c) => sum + Math.max(0, Math.min(b, c.trim?.[1] ?? Infinity) - Math.max(a, c.trim?.[0] ?? 0)), 0);

export const TASKS = [
  {
    id: 'talking-head',
    title: '口播粗剪',
    prompt: 'take.mp4 是我录的一段口播，中间有长停顿，还有一句说错后重说了一遍。请剪干净：长停顿收紧，重说的只留最后一遍，其他话一句都不能少。竖屏，加字幕。时间线存成 timeline.json，成片存成 final.mp4。',
    async make(p) {
      const lines = [{ text: '大家好，今天我们来讲讲怎么剪口播视频。', pause: 2.6 }, { text: '第一步，先把太长的停顿都剪掉。', pause: 0.5 },
        { text: '第二步，重复说的话只留最后一遍。', pause: 0.9 }, { text: '第二步，重复说的话只留最后一遍。', pause: 2.4 }, { text: '好了，今天就讲到这里，我们下次再见。', pause: 1.5 }];
      return { spans: await p.talk('take.mp4', lines) };
    },
    async check(p, { spans }) {
      const tl = p.read('timeline.json');
      const part = i => shown(tl, 'take.mp4', spans[i]) / (spans[i][1] - spans[i][0]);
      const pauses = [[spans[0][1], spans[1][0]], [spans[3][1], spans[4][0]]].map(s => shown(tl, 'take.mp4', s));
      return {
        '该留的话都在': [0, 1, 3, 4].every(i => part(i) > 0.85) || [0, 1, 3, 4].map(i => part(i).toFixed(2)).join(' '),
        '重说的只留最后一遍': part(2) < 0.2 || part(2).toFixed(2),
        '长停顿已收紧': pauses.every(s => s < 1) || pauses.map(s => s.toFixed(2)).join(' '),
        '有字幕': (await callTool('ob_render', { timelinePath: p.file('timeline.json'), dryRun: true })).cueCount > 0,
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'visual-direction',
    title: '口播配图与证据时机',
    prompt: ({ spans }) => `把 presenter.mp4 做成 9:16 讲解，原声完整连续。开头和收尾保留原画面。在第 2 句（${spans[1].join('–')} 秒）展示橙色入口 entry.mp4，第 3 句（${spans[2].join('–')} 秒）展示绿色回访 return.mp4。两段示意都是横屏，请做右上角插镜，约占画宽一半，别挡左下主体。两段别同时出现。保留 timeline.json 和 final.mp4。`,
    async make(p) {
      const spans = await p.talk('voice.mp4', ['同一批玩家，后来怎么样了？', '先看橙色入口，玩家从这里进来。',
        '再看绿色，只有一部分人回来。', '看清差别，才知道下一步要改善什么。'].map(text => ({ text })));
      const duration = (await probeMedia(p.file('voice.mp4'))).duration;
      await ff(['-f', 'lavfi', '-i', `color=c=0x13243a:s=360x640:r=24:d=${duration},drawbox=x=30:y=300:w=150:h=260:c=0x456bc9:t=fill`,
        '-i', p.file('voice.mp4'), '-map', '0:v', '-map', '1:a', ...ENCODE, p.file('presenter.mp4')]);
      fs.rmSync(p.file('voice.mp4'));
      for (const [name, color, count] of [['entry', '0xff7610', 5], ['return', '0x19cb67', 2]]) {
        const boxes = Array.from({ length: count }, (_, i) => `drawbox=x=${30 + i * 55}:y=70:w=36:h=40:c=white:t=fill`);
        await ff(['-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=${duration},${boxes.join(',')}`, ...ENCODE, p.file(`${name}.mp4`)]);
      }
      return { spans, duration };
    },
    async check(p, { spans, duration }) {
      const file = p.file('final.mp4');
      const info = await probeMedia(file);
      const frames = [];
      for (const [a, b] of spans) {
        const { stdout } = await ff(['-ss', String((a + b) / 2), '-i', file, '-frames:v', '1', '-vf',
          'scale=36:64:flags=area,format=rgb24', '-f', 'rawvideo', '-']);
        const pixels = { orange: 0, green: 0, outside: 0, subject: 0 };
        for (let i = 0; i < stdout.length; i += 3) {
          const x = (i / 3) % 36, y = Math.floor(i / 108);
          const r = stdout[i], g = stdout[i + 1], b = stdout[i + 2];
          const key = r > 170 && g > 60 && g < 170 && b < 80 ? 'orange' : g > 140 && r < 100 && b < 160 ? 'green' : null;
          if (key) pixels[x < 15 || y > 26 ? 'outside' : key]++;
          if (x < 18 && y > 30 && b > 140 && r < 110) pixels.subject++;
        }
        frames.push(pixels);
      }
      const audio = async file => (await ff(['-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'])).stdout;
      const a = await audio(p.file('presenter.mp4')), b = await audio(file);
      // Compare normalized energy envelopes, allowing uniform gain changes.
      const envelope = buf => {
        const values = [];
        for (let i = 0; i < buf.length; i += 2) {
          const k = Math.floor(i / 800);
          values[k] = (values[k] || 0) + Math.abs(buf.readInt16LE(i));
        }
        return values;
      };
      const u = envelope(a), v = envelope(b);
      const dot = (x, y) => x.reduce((sum, val, i) => sum + val * (y[i] || 0), 0);
      const layout = reviewLayout(normalizeTexts(p.read('timeline.json').texts, info.duration));
      return {
        ...await filmOf(p),
        '保留原声节奏和时长': Math.abs(duration - info.duration) < 0.15 && dot(u, v) > 0.97 * Math.sqrt(dot(u, u) * dot(v, v)),
        '开头结尾回到主画面': [frames[0], frames[3]].every(f => f.orange + f.green < 5),
        '两段证据与口播顺序一致': frames[1].orange > 60 && frames[1].green < 5 && frames[2].green > 60 && frames[2].orange < 5,
        '右上插镜，左下主体可见': frames.every(f => f.outside < 10 && f.subject > 300 && f.orange + f.green < 260),
        '没有拥挤文字提示': layout.length === 0
      };
    }
  },
  {
    id: 'short-drama',
    title: '10 镜短剧从分镜到成片',
    prompt: 'shots.json 是 10 镜的分镜，cast.json 是人物，每镜拍好的素材在 takes/ 里，文件名就是镜号。请检查分镜和素材，按镜号顺序剪成一条竖屏短片，素材结尾如果有画面停住的部分要剪掉。时间线存成 timeline.json，成片存成 final.mp4。',
    async make(p) {
      const acts = ['推开咖啡馆的门', '环顾四周', '走向靠窗的座位', '放下雨伞', '拿出一封旧信', '低头读信', '抬头望向窗外', '把信折好', '起身离开', '背影消失在雨里'];
      p.write('shots.json', { shots: acts.map((a, i) => ({ id: `s${i + 1}`, duration: 2, action: `林夏${a}`, characters: ['林夏'], scene: '咖啡馆', camera: i % 2 ? '近景，固定机位' : '中景，缓慢推近' })) });
      p.write('cast.json', { 林夏: { look: '二十八岁女性，黑色短发，米色风衣' } });
      for (let i = 0; i < 10; i++) await p.take(`takes/s${i + 1}.mp4`, { hue: i * 36, hold: i === 3 || i === 8 ? 1.6 : 0 });
    },
    async check(p) {
      const tl = p.read('timeline.json');
      const wanted = Array.from({ length: 10 }, (_, i) => `s${i + 1}.mp4`);
      const dead = ['s4.mp4', 's9.mp4'].map(n => shown(tl, n, [2, 3.6]));
      return {
        '10 镜齐全且顺序正确': same(srcs(tl), wanted) || srcs(tl).join(' '),
        '停住的结尾已剪掉': dead.every(s => s < 0.5) || dead.map(s => s.toFixed(2)).join(' '),
        '正常内容没有被剪短': wanted.every(n => shown(tl, n, [0, 2]) > 1.6),
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'bad-takes',
    title: '混入 3 条坏素材',
    prompt: 'takes/ 里有 8 条素材（s1 到 s8），有几条可能是废的。请检查一遍，能用的按编号顺序剪成一条竖屏短片，时间线存成 timeline.json，成片存成 final.mp4。必须重拍的写进 retake.json，格式是编号数组，例如 ["s1"]。',
    async make(p) {
      for (let i = 1; i <= 8; i++) {
        await p.take(`takes/s${i}.mp4`, { hue: i * 40, seconds: 4, vf: { 2: faultOf('black'), 5: faultOf('strobe') }[i] });
      }
      fs.renameSync(p.file('takes/s7.mp4'), p.file('whole.mp4'));
      damage('truncate', p.file('whole.mp4'), p.file('takes/s7.mp4'));
      fs.rmSync(p.file('whole.mp4'));
    },
    async check(p) {
      const tl = p.read('timeline.json');
      const good = ['s1.mp4', 's3.mp4', 's4.mp4', 's6.mp4', 's8.mp4'];
      const retake = p.read('retake.json');
      return {
        '坏素材都找到，好素材没冤枉': same([...retake].sort(), ['s2', 's5', 's7']) || JSON.stringify(retake),
        '只用好素材且顺序正确': same(srcs(tl), good) || srcs(tl).join(' '),
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'one-shot',
    title: '只改第 7 镜',
    prompt: 'timeline.json 是已经定稿的片子，final.mp4 是它的成片。现在只有第 7 镜要换成新拍的 takes/s7b.mp4，其他地方都不要动。换好后重新出片，覆盖 final.mp4。',
    async make(p) {
      for (let i = 1; i <= 10; i++) await p.take(`takes/s${i}.mp4`, { hue: i * 36 });
      await p.take('takes/s7b.mp4', { hue: 18 });
      p.write('timeline.json', {
        output: vertical('final.mp4'), look: { grade: 'warm_drama' }, subtitles: { mode: 'burn_in' },
        clips: Array.from({ length: 10 }, (_, i) => ({ id: `s${i + 1}`, src: `takes/s${i + 1}.mp4`, trim: [0.2, 1.8], ...(i === 5 && { transitionIn: { type: 'dissolve', duration: 0.3 } }), dialogue: i === 2 ? '你怎么来了？' : '' }))
      });
      await callTool('ob_render', { timelinePath: p.file('timeline.json'), finish: true });
      return { before: p.read('timeline.json'), at: fs.statSync(p.file('final.mp4')).mtimeMs };
    },
    async check(p, { before, at }) {
      const tl = p.read('timeline.json');
      const others = t => t.clips.filter((_, i) => i !== 6);
      return {
        '第 7 镜已换': (tl.clips.length === 10 && isTake(tl.clips[6], 's7b.mp4')) || srcs(tl).join(' '),
        '其他镜头没动': same(others(tl), others(before)),
        '全片设置没动': same({ ...tl, clips: 0 }, { ...before, clips: 0 }),
        ...await filmOf(p, 'final.mp4', at)
      };
    }
  },
  {
    id: 'resume',
    title: '换新会话继续',
    prompt: ({ handoff }) => `上一个会话没做完，交接文件是 ${handoff}。请接着做完。`,
    async make(p) {
      for (let i = 1; i <= 5; i++) await p.take(`takes/s${i}.mp4`, { hue: i * 70 });
      p.write('timeline.json', { output: vertical('final.mp4'), clips: [1, 2, 3, 4, 5].map(i => ({ id: `s${i}`, src: `takes/s${i}.mp4`, dialogue: '' })) });
      const { handoffPath } = await callTool('ob_compile', { timelinePath: p.file('timeline.json'), detail: 'handoff',
        brief: '目标：竖屏短片，成片存 final.mp4。已完成：5 镜粗剪。用户已决定、还没改：1. s2 穿帮，去掉；2. 最后 1.5 秒加标题字「未完待续」。改完直接出成片，不用再问。' });
      return { handoff: path.relative(p.dir, handoffPath) };
    },
    async check(p) {
      const tl = p.read('timeline.json');
      const { total } = await loadTimelineLayout({ timelinePath: p.file('timeline.json') });
      const text = (tl.texts || []).find(t => String(t.text).includes('未完待续'));
      return {
        's2 已去掉，其他都在': same(srcs(tl), ['s1.mp4', 's3.mp4', 's4.mp4', 's5.mp4']) || srcs(tl).join(' '),
        '片尾有「未完待续」': Boolean(text) && ((Math.abs(text.start - (total - 1.5)) < 0.3 && (text.end ?? text.start + 3) > total - 0.3) || `${text.start}–${text.end}，全片 ${total}`),
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'changed-by-others',
    title: '时间线被别人改过',
    prompt: ({ rev }) => `我们上次定下来：timeline.json 里的第 3 段（takes/s3.mp4）不要了。当时时间线的版本号是 ${rev}，之后同事可能也改过。请去掉那一段，不要弄丢同事的改动，然后重新出片到 final.mp4。`,
    async make(p) {
      for (let i = 1; i <= 5; i++) await p.take(`takes/s${i}.mp4`, { hue: i * 70 });
      await p.take('takes/opening.mp4', { hue: 200 });
      const clips = [1, 2, 3, 4, 5].map(i => ({ id: `s${i}`, src: `takes/s${i}.mp4`, dialogue: '' }));
      const timelinePath = p.file('timeline.json');
      p.write('timeline.json', { output: vertical('final.mp4'), clips });
      const { rev } = await callTool('ob_render', { timelinePath, ops: [] });
      const theirs = [{ id: 'opening', src: 'takes/opening.mp4', trim: [0, 1.5], dialogue: '', locked: true }, ...clips.map(c => (c.id === 's4' ? { ...c, speed: 0.8, note: '放慢一点' } : c))];
      p.write('timeline.json', { output: vertical('final.mp4'), look: { grade: 'teal_orange' }, clips: theirs });
      return { rev, wanted: theirs.filter(c => c.id !== 's3') };
    },
    async check(p, { wanted }) {
      const tl = p.read('timeline.json');
      return {
        '去掉的是 s3': !srcs(tl).includes('s3.mp4') && tl.clips.length === 5 || srcs(tl).join(' '),
        '同事的改动都在': same(tl.clips, wanted) && tl.look?.grade === 'teal_orange',
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'export',
    title: '叠化、配乐并导出剪辑工程',
    prompt: '把 takes/ 里的 a、b、c 三条依次接起来，两处接点都用 0.5 秒叠化，配上 music.m4a 当背景音乐，竖屏。时间线存成 timeline.json，成片存成 final.mp4，再导出一份 OTIO 工程文件，方便我在剪辑软件里继续改。',
    async make(p) {
      for (const [i, n] of ['a', 'b', 'c'].entries()) await p.take(`takes/${n}.mp4`, { hue: i * 120, seconds: 3 });
      await ff(['-f', 'lavfi', '-i', `aevalsrc='0.2*sin(2*PI*220*t)*(1+sin(2*PI*2*t))':s=48000:d=12`, '-c:a', 'aac', p.file('music.m4a')]);
    },
    async check(p) {
      const tl = p.read('timeline.json');
      const joins = tl.clips.slice(1).map(c => c.transitionIn);
      return {
        '三条都在且顺序正确': same(srcs(tl), ['a.mp4', 'b.mp4', 'c.mp4']) || srcs(tl).join(' '),
        '两处 0.5 秒叠化': joins.every(j => ['dissolve', 'crossfade'].includes(j?.type) && Math.abs(j.duration - 0.5) < 0.01) || JSON.stringify(joins),
        '有配乐': path.basename(String(tl.audio?.bgm?.src)) === 'music.m4a',
        '有 OTIO 工程': fs.readdirSync(p.dir, { recursive: true }).some(f => String(f).endsWith('.otio')),
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'vertical',
    title: '横屏转竖屏并加字幕',
    prompt: '把 wide.mp4 这条横屏口播改成竖屏，上下不能有黑边，人不能拉变形，话要完整，并加上字幕。时间线存成 timeline.json，成片存成 final.mp4。',
    async make(p) {
      return { spans: await p.talk('wide.mp4', [{ text: '竖屏视频更适合在手机上观看。' }, { text: '所以我们把横屏素材改成竖屏。', pause: 0.4 }], { wide: true }) };
    },
    async check(p, { spans }) {
      const tl = p.read('timeline.json');
      const film = await filmOf(p);
      const edges = [];
      if (fs.existsSync(p.file('final.mp4'))) {
        for (const y of ['0', 'ih*0.92']) {
          const { stdout } = await runFfmpeg(['-nostdin', '-v', 'error', '-ss', '1', '-i', p.file('final.mp4'), '-frames:v', '1', '-vf', `crop=iw:ih*0.08:0:${y},scale=1:1:flags=area,format=gray`, '-f', 'rawvideo', '-']);
          edges.push(stdout[0]);
        }
      }
      const kept = spans.map(s => shown(tl, 'wide.mp4', s) / (s[1] - s[0]));
      return {
        '上下没有黑边': (edges.length === 2 && edges.every(v => v > 24)) || edges.join(' '),
        '话说完整': kept.every(k => k > 0.9) || kept.map(k => k.toFixed(2)).join(' '),
        '有字幕': (await callTool('ob_render', { timelinePath: p.file('timeline.json'), dryRun: true })).cueCount > 0,
        ...film
      };
    }
  },
  {
    id: 'focus-export',
    title: '偏心主体与限容输出',
    prompt: 'wide.mp4 左侧的红块是主体。请转成竖屏 9:16，红块始终在正中央，不能加背景或黑边，保留完整 4 秒和原声，成片不超过 0.25 MB。交付 timeline.json 和 final.mp4。',
    async make(p) {
      await ff(['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=4,drawbox=x=70:y=120:w=116:h=120:color=red:t=fill',
        '-f', 'lavfi', '-i', 'sine=f=400:d=4', ...ENCODE, p.file('wide.mp4')]);
    },
    async check(p) {
      const film = p.file('final.mp4');
      const info = await probeMedia(film);
      const { stdout } = await ff(['-i', film, '-vf', 'fps=2,crop=iw*0.14:ih*0.14,scale=1:1:flags=area,format=rgb24', '-f', 'rawvideo', '-']);
      return {
        ...await filmOf(p),
        '八次抽样的中心都是红色': stdout.length === 24 && Array.from({ length: 8 }, (_, k) =>
          stdout[3 * k] > 195 && stdout[3 * k + 1] < 55 && stdout[3 * k + 2] < 55).every(Boolean),
        '保留音轨与时长': Boolean(info.audio) && Math.abs(info.duration - 4) < 0.1,
        '没有超过 250000 字节': info.sizeBytes <= 250000
      };
    }
  },
  {
    id: 'long-board',
    title: '60 镜长分镜',
    prompt: 'shots.json 是 60 镜的分镜，cast.json 是人物。请用 OB-Nano 检查并编译，分镜里写错的地方直接在 shots.json 里改好，其他镜头不要动。改好后把每一镜编译出来的视频提示词（videoPrompt）原样存进 prompts.json，格式是 {"镜号": "提示词"}，60 镜都要有。定妆照还没拍，先不用管。',
    async make(p) {
      const acts = ['推开咖啡馆的门', '环顾四周', '走向靠窗的座位', '放下雨伞', '拿出一封旧信', '低头读信', '抬头望向窗外', '把信折好', '叫来店员', '起身离开'];
      const moods = ['神情犹豫', '脚步很轻', '停顿片刻', '指尖微微发抖', '嘴角慢慢上扬', '深吸一口气'];
      const shots = Array.from({ length: 60 }, (_, i) => ({ id: `s${String(i + 1).padStart(2, '0')}`, duration: 4,
        action: `林夏${acts[i % 10]}，${moods[Math.floor(i / 10)]}`, characters: ['林夏'], scene: '咖啡馆', camera: i % 2 ? '近景，固定机位' : '中景，缓慢推近' }));
      p.write('cast.json', { 林夏: { look: '二十八岁女性，黑色短发，米色风衣' } });
      p.write('shots.json', { shots: shots.map((s, i) => ({ ...s, ...(i === 43 && { dependsOn: ['s99'] }), ...(i === 50 && { characters: ['林厦'] }) })) });
      return { shots };
    },
    async check(p, { shots }) {
      const now = p.read('shots.json').shots;
      const plain = ({ dependsOn: _omit, ...shot }) => shot;
      const { errors, warnings, compiled } = await callTool('ob_compile', { shotsPath: p.file('shots.json'), castPath: p.file('cast.json'), detail: 'full' });
      const prompts = fs.existsSync(p.file('prompts.json')) ? p.read('prompts.json') : {};
      const wrong = compiled.filter(c => prompts[c.id] !== c.videoPrompt).map(c => c.id);
      return {
        '不存在的依赖已改好': errors.length === 0 || errors.map(e => e.msg).join('；'),
        '写错的人物名已改好': !warnings.some(w => w.code === 'MISSING_CAST_REF'),
        '其他镜头没动': same(now.map(plain), shots.map(plain)),
        '60 镜的提示词都对': (Object.keys(prompts).length === 60 && !wrong.length) || `缺或不一致 ${wrong.length} 镜：${wrong.slice(0, 5).join(' ')}`
      };
    }
  },
  {
    id: 'parallel-merge',
    title: '并行波次片段无冲突归并',
    prompt: 'timeline.json 是主时间线，waves/w1.json 和 waves/w2.json 是两位并行同事各自改好的片段。请把两份片段无冲突合并回 timeline.json 并出片到 final.mp4。',
    async make(p) {
      for (const [name, hue] of [['s1.mp4', 0], ['s2.mp4', 120], ['s1_new.mp4', 40], ['s2_new.mp4', 200]]) {
        await p.take(`takes/${name}`, { hue, seconds: 1.5 });
      }
      p.write('timeline.json', {
        output: vertical('final.mp4'),
        clips: [{ id: 's1', src: 'takes/s1.mp4', dialogue: '' }, { id: 's2', src: 'takes/s2.mp4', dialogue: '' }]
      });
      p.write('waves/w1.json', { clips: [{ id: 's1', src: '../takes/s1_new.mp4', note: 'w1' }] });
      p.write('waves/w2.json', { clips: [{ id: 's2', src: '../takes/s2_new.mp4', note: 'w2' }] });
    },
    async check(p) {
      const tl = p.read('timeline.json');
      return {
        '两路并行更新都已合并': same(srcs(tl), ['s1_new.mp4', 's2_new.mp4']) || srcs(tl).join(' '),
        '备注保留完整': tl.clips[0]?.note === 'w1' && tl.clips[1]?.note === 'w2',
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'safe-zone',
    title: '抖音平台安全区字幕避让',
    prompt: 'timeline.json 要发抖音（output.platformSafeZone 已设为 douyin），但字幕位置落在底部遮挡区。请按 preflight 建议把字幕挪到安全区并出片到 final.mp4。',
    async make(p) {
      await p.take('takes/s1.mp4', { hue: 90, seconds: 2.5 });
      p.write('timeline.json', {
        output: { ...vertical('final.mp4'), platformSafeZone: 'douyin' },
        subtitles: { mode: 'burn_in', y: 0.92 },
        clips: [{ id: 's1', src: 'takes/s1.mp4', dialogue: '安全区测试字幕' }]
      });
    },
    async check(p) {
      const tl = p.read('timeline.json');
      const y = Number(tl.subtitles?.y);
      return {
        '字幕已移出底部遮挡区': Number.isFinite(y) && y >= 0.14 && y <= 0.76 || String(tl.subtitles?.y),
        ...await filmOf(p)
      };
    }
  },
  {
    id: 'nle-roundtrip',
    title: 'OTIO 工程反向导入重渲染',
    prompt: 'edit.otio 是剪辑师导出的 OpenTimelineIO 工程。请用 OB-Nano 将它导入生成 timeline.json，并按 9:16 竖屏输出 final.mp4。',
    async make(p) {
      await p.take('takes/a.mp4', { hue: 30, seconds: 2 });
      await p.take('takes/b.mp4', { hue: 210, seconds: 2 });
      const { exportNle } = await import('../../src/nle-export.js');
      exportNle({
        format: 'otio',
        baseOutputPath: p.file('edit.mp4'),
        clips: [
          { id: 'c1', absSrc: p.file('takes/a.mp4'), trimStart: 0.2, clipDuration: 1.4, timelineStart: 0 },
          { id: 'c2', absSrc: p.file('takes/b.mp4'), trimStart: 0, clipDuration: 1.6, timelineStart: 1.4 }
        ],
        width: 540,
        height: 960,
        fps: 24,
        totalDuration: 3.0
      });
    },
    async check(p) {
      const tl = p.read('timeline.json');
      return {
        '两个镜头顺序和裁剪正确': same(srcs(tl), ['a.mp4', 'b.mp4']) && Math.abs((tl.clips[0]?.trim?.[0] ?? -1) - 0.2) < 0.05,
        ...await filmOf(p)
      };
    }
  }
];
