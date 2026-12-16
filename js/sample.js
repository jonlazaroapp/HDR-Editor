// Generates two synthetic bracketed scenes (an interior with a bright window and
// an exterior under a flat sky) so the app can be tried without a camera.

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) {
  let s = 0, a = 0.5, f = 1;
  for (let i = 0; i < 4; i++) { s += a * noise(x * f, y * f); f *= 2; a *= 0.5; }
  return s / 0.94;
}
const mul = (c, k) => [c[0] * k, c[1] * k, c[2] * k];

function interior(u, v) {
  const L = 0.22, R = 0.78, T = 0.2, B = 0.72;
  const winDist = Math.hypot(u - 0.5, (v - 0.42) * 1.3);
  const light = 0.55 + 1.4 * Math.exp(-winDist * 3.2);
  // Back wall region bounds for side walls / ceiling / floor.
  if (u < L || u > R) {
    const t = u < L ? u / L : (1 - u) / (1 - R);
    const vt = T * t, vb = 1 - (1 - B) * t;
    if (v < vt) return mul([0.2, 0.19, 0.17], light * 0.8);
    if (v > vb) return floor(u, v, light);
    // Side wall, with a door on the right.
    if (u > R && u > 0.84 && u < 0.93 && v > 0.33 + (0.93 - u) * 0.2 && v < vb - 0.01) return mul([0.13, 0.08, 0.05], light);
    return mul([0.2, 0.18, 0.15], light * (0.75 + 0.25 * t));
  }
  if (v < T) return mul([0.21, 0.2, 0.18], light * 0.85);
  if (v > B) {
    // Sofa.
    if (u > 0.33 && u < 0.67 && v < 0.84) return mul([0.05, 0.07, 0.1], light * (v < 0.76 ? 1 : 0.8));
    return floor(u, v, light);
  }
  // Window with mullions.
  if (u > 0.38 && u < 0.62 && v > 0.26 && v < 0.56) {
    if (Math.abs(u - 0.5) < 0.006 || Math.abs(v - 0.41) < 0.006 || u < 0.388 || u > 0.612 || v < 0.268 || v > 0.552) return mul([0.25, 0.25, 0.25], light);
    const yy = (v - 0.26) / 0.3;
    const hill = 0.62 + 0.08 * Math.sin(u * 30) + 0.05 * fbm(u * 40, 3);
    if (yy > hill) return mul([0.5, 0.9, 0.3], 1.2 + fbm(u * 80, v * 80));
    return [1.6 + yy * 0.9, 2.1 + yy * 0.7, 3.2 + yy * 0.2];
  }
  // Painting.
  if (u > 0.25 && u < 0.34 && v > 0.31 && v < 0.47) {
    if (u < 0.255 || u > 0.335 || v < 0.315 || v > 0.465) return mul([0.03, 0.02, 0.01], light);
    return mul([0.3 * fbm(u * 50, v * 30), 0.15 + 0.1 * fbm(v * 40, u * 9), 0.2], light);
  }
  // Floor lamp.
  if (u > 0.7 && u < 0.76 && v > 0.4 && v < 0.47) return [3.5, 2.6, 1.4];
  if (Math.abs(u - 0.73) < 0.003 && v >= 0.47) return [0.02, 0.02, 0.02];
  const lampGlow = 0.5 * Math.exp(-Math.hypot(u - 0.73, v - 0.43) * 14);
  return [0.2 * light + lampGlow, 0.18 * light + lampGlow * 0.75, 0.15 * light + lampGlow * 0.4];
}
function floor(u, v, light) {
  const plank = Math.floor((u - 0.5) / (v * 0.08 + 0.01));
  const tone = 0.8 + 0.3 * hash(plank, 7) + 0.1 * fbm(u * 120, v * 8);
  return mul([0.14, 0.08, 0.045], light * tone);
}

function exterior(u, v) {
  const roofY = u < 0.5 ? 0.42 - (u - 0.12) * (0.24 / 0.38) : 0.42 - (0.88 - u) * (0.24 / 0.38);
  const treeL = u < 0.16 && v > 0.25 + 0.15 * fbm(v * 12, 1) - 0.1 * fbm(u * 20, v * 20);
  const treeR = u > 0.86 && v > 0.3 + 0.1 * fbm(v * 10, 5) - 0.12 * fbm(u * 18, v * 18);
  if (treeL || treeR) return mul([0.04, 0.07, 0.03], 0.6 + 0.8 * fbm(u * 60, v * 60));
  if (v > 0.8) return mul([0.08, 0.16, 0.05], 0.8 + 0.4 * fbm(u * 90, v * 200));
  if (u > 0.12 && u < 0.88 && v > roofY && v < 0.44) return mul([0.05, 0.05, 0.06], 0.9 + 0.2 * hash(Math.floor(u * 90), Math.floor(v * 60)));
  if (u > 0.17 && u < 0.83 && v >= 0.44 && v <= 0.8) {
    const win = (a, b, c, d) => u > a && u < b && v > c && v < d;
    const trim = (a, b, c, d) => win(a - 0.008, b + 0.008, c - 0.01, d + 0.01);
    const wins = [[0.23, 0.33, 0.5, 0.64], [0.67, 0.77, 0.5, 0.64]];
    for (const w of wins) {
      if (win(...w)) return mul([0.05, 0.06, 0.07], 1 + 0.5 * fbm(u * 30, v * 30));
      if (trim(...w)) return [0.9, 0.9, 0.88];
    }
    if (win(0.45, 0.55, 0.56, 0.8)) return [0.35, 0.05, 0.04];
    if (trim(0.45, 0.55, 0.56, 0.8)) return [0.9, 0.9, 0.88];
    const siding = Math.abs(((v * 140) % 1) - 0.5) < 0.08 ? 0.75 : 1;
    return mul([0.45, 0.42, 0.37], siding);
  }
  // Flat bright sky.
  return [1.7 + v * 0.3, 1.8 + v * 0.3, 2.0 + v * 0.2];
}

function render(scene, w, h, ev, gain, rot, ks, shift) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  const id = ctx.createImageData(w, h);
  const k = Math.pow(2, ev) * gain;
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    const Y = y + shift[1] - cy;
    for (let x = 0; x < w; x++) {
      // Simulated tilted camera: verticals converge and lean slightly.
      const X = (x + shift[0] - cx - rot * Y) / (1 + (ks * Y) / h);
      const u = (X + cx) / w, v = (Y + cy) / h;
      const c = scene(u, v);
      const j = (y * w + x) * 4;
      const nz = (hash(x, y + ev * 1000) - 0.5) * 0.012;
      for (let ch = 0; ch < 3; ch++) {
        const val = Math.pow(Math.min(1, Math.max(0, c[ch] * k)), 1 / 2.2) + nz;
        id.data[j + ch] = Math.max(0, Math.min(255, val * 255));
      }
      id.data[j + 3] = 255;
    }
  }
  ctx.putImageData(id, 0, 0);
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.93));
}

export async function makeSamples() {
  const w = 1500, h = 1000;
  const sets = [
    { name: 'living-room', scene: interior, evs: [-3, -1, 1], gain: 2.2, rot: 0.012, ks: 0.16 },
    { name: 'front-exterior', scene: exterior, evs: [-2, 0, 1.5], gain: 1.0, rot: -0.01, ks: 0.1 },
  ];
  const items = [];
  for (const s of sets) {
    for (let i = 0; i < s.evs.length; i++) {
      const shift = [i - 1, (i - 1) * 0.5];
      const blob = await render(s.scene, w, h, s.evs[i], s.gain, s.rot, s.ks, shift);
      const file = new File([blob], `${s.name}_${i + 1}.jpg`, { type: 'image/jpeg' });
      items.push({ file, exif: null, hint: s.name });
      await new Promise((r) => setTimeout(r));
    }
  }
  return items;
}
