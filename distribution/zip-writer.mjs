// Zero-dependency zip writer (Node zlib only) so packages build the same way on macOS, Windows and Linux
// without an external `zip` command. Entry names always use "/" and are stored in a stable order.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SKIP = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

function dosDateTime(date) {
  const d = new Date(Math.max(date.getTime(), Date.UTC(1980, 0, 1)));
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const day = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, day };
}

// Expand `entries` (files or folders relative to cwd) like `zip -r`: folders get their own "dir/" entry.
export function collectZipEntries(cwd, entries) {
  const out = [];
  const walk = rel => {
    const full = path.join(cwd, ...rel.split('/'));
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      out.push({ name: `${rel}/`, full, st, dir: true });
      for (const name of fs.readdirSync(full).sort()) {
        if (!SKIP.has(name)) walk(`${rel}/${name}`);
      }
    } else if (st.isFile()) {
      out.push({ name: rel, full, st, dir: false });
    }
  };
  for (const e of entries) walk(e.split(/[\\/]+/).filter(Boolean).join('/'));
  return out;
}

export function writeZip(outFile, cwd, entries) {
  const items = collectZipEntries(cwd, entries);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const it of items) {
    const name = Buffer.from(it.name, 'utf8');
    const data = it.dir ? Buffer.alloc(0) : fs.readFileSync(it.full);
    const deflated = it.dir ? data : zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = !it.dir && deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const crc = it.dir ? 0 : zlib.crc32(data);
    const { time, day } = dosDateTime(it.st.mtime);
    const flags = /[^\x20-\x7e]/.test(it.name) ? 0x0800 : 0; // UTF-8 names
    const method = useDeflate ? 8 : 0;
    // Unix mode in the high bits (version made by = Unix); keep the executable bit where the OS has one.
    const exec = process.platform !== 'win32' && (it.st.mode & 0o111);
    const mode = it.dir ? 0o40755 : (exec ? 0o100755 : 0o100644);
    const external = ((mode << 16) | (it.dir ? 0x10 : 0)) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, body);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE((3 << 8) | 20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(flags, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(time, 12);
    cen.writeUInt16LE(day, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(body.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt16LE(0, 30);
    cen.writeUInt16LE(0, 32);
    cen.writeUInt16LE(0, 34);
    cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE(external, 38);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, name);

    offset += local.length + name.length + body.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset > 0xffffffff || items.length > 0xffff) throw new Error('zip-writer: archive too large (no zip64 support)');
  fs.writeFileSync(outFile, Buffer.concat([...chunks, centralBuf, end]));
  return { entries: items.length, bytes: offset + centralBuf.length + 22 };
}
