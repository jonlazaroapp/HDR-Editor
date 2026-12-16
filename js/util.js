// EXIF reading, bracket grouping and a minimal ZIP writer.

export async function readExif(file) {
  try {
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 10 < v.byteLength) {
      const marker = v.getUint16(off);
      if ((marker & 0xff00) !== 0xff00) break;
      const len = v.getUint16(off + 2);
      if (marker === 0xffe1 && v.getUint32(off + 4) === 0x45786966) return parseTiff(v, off + 10);
      if (marker === 0xffda) break;
      off += 2 + len;
    }
  } catch (_) { /* unreadable EXIF is fine */ }
  return null;
}

function parseTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (o) => v.getUint16(t + o, le);
  const u32 = (o) => v.getUint32(t + o, le);
  const i32 = (o) => v.getInt32(t + o, le);
  const str = (vo, cnt) => {
    const o = cnt > 4 ? u32(vo - t) + t : vo;
    let s = '';
    for (let i = 0; i < cnt - 1 && o + i < v.byteLength; i++) s += String.fromCharCode(v.getUint8(o + i));
    return s;
  };
  const rational = (vo, signed) => {
    const o = u32(vo - t);
    const n = signed ? i32(o) : u32(o), d = signed ? i32(o + 4) : u32(o + 4);
    return d ? n / d : 0;
  };
  const res = {};
  const readIFD = (o, cb) => {
    if (!o || t + o + 2 > v.byteLength) return;
    const n = u16(o);
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      if (t + e + 12 > v.byteLength) break;
      cb(u16(e), u16(e + 2), u32(e + 4), t + e + 8);
    }
  };
  let exifPtr = 0;
  readIFD(u32(4), (tag, type, cnt, vo) => {
    if (tag === 0x8769) exifPtr = v.getUint32(vo, le);
    if (tag === 0x0132) res.dateTime = str(vo, cnt);
  });
  readIFD(exifPtr, (tag, type, cnt, vo) => {
    if (tag === 0x829a) res.exposureTime = rational(vo);
    if (tag === 0x829d) res.fNumber = rational(vo);
    if (tag === 0x8827) res.iso = v.getUint16(vo, le);
    if (tag === 0x9003) res.dateTime = str(vo, cnt);
    if (tag === 0x9291) res.subSec = str(vo, cnt);
    if (tag === 0x9204) res.bias = rational(vo, true);
  });
  if (res.dateTime) {
    const m = res.dateTime.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (m) res.time = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + (res.subSec ? parseFloat('0.' + res.subSec) * 1000 : 0);
  }
  return res;
}

const MAX_BRACKETS = 9;

// items: [{ file, exif, hint? }] -> array of arrays of items.
export function groupItems(items, mode = 'auto') {
  if (!items.length) return [];
  const hasTime = items.every((it) => it.exif && it.exif.time);
  const sorted = [...items].sort((a, b) => {
    if (hasTime && a.exif.time !== b.exif.time) return a.exif.time - b.exif.time;
    return a.file.name.localeCompare(b.file.name, undefined, { numeric: true });
  });
  const chunk = (k) => {
    const out = [];
    for (let i = 0; i < sorted.length; i += k) out.push(sorted.slice(i, i + k));
    return out;
  };
  if (mode !== 'auto') return chunk(Math.max(1, parseInt(mode, 10)));

  // Explicit grouping hints (sample images).
  if (sorted.every((it) => it.hint)) {
    const map = new Map();
    for (const it of sorted) {
      if (!map.has(it.hint)) map.set(it.hint, []);
      map.get(it.hint).push(it);
    }
    return [...map.values()];
  }

  // Repeating exposure pattern (auto exposure bracketing).
  const key = (it) => (it.exif ? `${it.exif.exposureTime}|${it.exif.bias}|${it.exif.fNumber}` : null);
  if (sorted.every((it) => it.exif && it.exif.exposureTime)) {
    const first = key(sorted[0]);
    let k = 0;
    for (let i = 1; i < Math.min(sorted.length, MAX_BRACKETS + 1); i++) {
      if (key(sorted[i]) === first) { k = i; break; }
    }
    if (k > 1) {
      let match = 0, total = 0;
      for (let i = 0; i < sorted.length; i++) { total++; if (key(sorted[i]) === key(sorted[i % k])) match++; }
      if (match / total > 0.85) return chunk(k);
    }
    if (!k) {
      // All different exposures and no repeat: one bracket set if small enough.
      const uniq = new Set(sorted.map(key));
      if (uniq.size === sorted.length && sorted.length <= MAX_BRACKETS && !hasTime) return [sorted];
    }
  }

  // Capture time gaps.
  if (hasTime) {
    const groups = [[sorted[0]]];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const gap = sorted[i].exif.time - prev.exif.time - (prev.exif.exposureTime || 0) * 1000;
      const cur = groups[groups.length - 1];
      if (gap > 4000 || cur.length >= MAX_BRACKETS) groups.push([sorted[i]]);
      else cur.push(sorted[i]);
    }
    return groups;
  }

  return sorted.length <= 7 ? [sorted] : chunk(3);
}

// ---------- ZIP (store, no compression) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function makeZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, blob } of entries) {
    const data = new Uint8Array(await blob.arrayBuffer());
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    parts.push(lh.buffer, nameBytes, data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
