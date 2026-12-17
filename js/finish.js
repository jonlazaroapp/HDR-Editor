// Finishing: auto white balance, auto tone, adjustments, sky replacement,
// vertical correction and sharpening. All functions work on planar float images.
import { createImage, lumaOf, boxBlur } from './fusion.js';

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export const DEFAULT_SETTINGS = {
  autoWB: true,
  autoTone: true,
  straighten: true,
  sky: false,
  skyStyle: 'clouds',
  twilight: false,
  greenGrass: 0,
  exposure: 0,
  contrast: 0.1,
  highlights: -0.2,
  shadows: 0.25,
  warmth: 0,
  tint: 0,
  saturation: 0.05,
  vibrance: 0.15,
  sharpen: 0.35,
};

// ---------- Auto analysis (done once per fused image) ----------

export function analyze(img) {
  const { w, h, r, g, b } = img;
  const n = w * h;
  // Grey-world restricted to near-neutral mid/high tones (walls, ceilings, trim),
  // so strongly coloured areas such as lawns or wood floors don't skew it.
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    const L = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
    if (L < 0.2 || L > 0.96) continue;
    const mx = Math.max(r[i], g[i], b[i]), mn = Math.min(r[i], g[i], b[i]);
    if ((mx - mn) / L > 0.22) continue;
    const wgt = L;
    sr += r[i] * wgt; sg += g[i] * wgt; sb += b[i] * wgt; cnt++;
  }
  let wb = [1, 1, 1];
  if (cnt > n * 0.01) {
    const m = (sr + sg + sb) / 3;
    // Correct 70% of the cast and keep gains within a sane range.
    wb = [m / sr, m / sg, m / sb].map((v) => Math.min(1.25, Math.max(0.8, 1 + (v - 1) * 0.7)));
    const lum = 0.299 * wb[0] + 0.587 * wb[1] + 0.114 * wb[2];
    wb = wb.map((v) => v / lum);
  }
  // Tone levels on white-balanced luma.
  const hist = new Uint32Array(1024);
  for (let i = 0; i < n; i++) {
    const L = 0.299 * r[i] * wb[0] + 0.587 * g[i] * wb[1] + 0.114 * b[i] * wb[2];
    hist[Math.min(1023, Math.max(0, (L * 1023) | 0))]++;
  }
  const pct = (p) => {
    let c = 0;
    const t = n * p;
    for (let i = 0; i < 1024; i++) { c += hist[i]; if (c >= t) return i / 1023; }
    return 1;
  };
  let lo = Math.min(0.06, pct(0.002));
  let hi = Math.max(0.75, pct(0.998));
  let mid = pct(0.5);
  const verticals = estimateVerticals(img);
  const sky = detectSkyMask(img);
  const windows = detectWindows(img, sky);
  return { wb, lo, hi, mid, ...verticals, sky, windows };
}

// ---------- Vertical line estimation ----------

// Fits slope(dx/dy) of near-vertical edges as r + s * (x - cx)/H.
// r = rotation (shear), s = keystone (converging verticals).
export function estimateVerticals(img) {
  const scale = Math.min(1, 700 / Math.max(img.w, img.h));
  const sw = Math.max(8, Math.round(img.w * scale)), sh = Math.max(8, Math.round(img.h * scale));
  const L = smallLuma(img, sw, sh);
  const gx = new Float32Array(sw * sh), gy = new Float32Array(sw * sh), mag = new Float32Array(sw * sh);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const a = L[i - sw - 1], bb = L[i - sw], c = L[i - sw + 1];
      const d = L[i - 1], f = L[i + 1];
      const gg = L[i + sw - 1], hh = L[i + sw], ii = L[i + sw + 1];
      const X = (c + 2 * f + ii) - (a + 2 * d + gg);
      const Y = (gg + 2 * hh + ii) - (a + 2 * bb + c);
      gx[i] = X; gy[i] = Y; mag[i] = Math.hypot(X, Y);
    }
  }
  // Threshold: strong edges only.
  const sorted = Array.from(mag).filter((v) => v > 0.02).sort((p, q) => p - q);
  if (sorted.length < 50) return { rot: 0, keystone: 0, lines: 0 };
  const thr = Math.max(0.08, sorted[Math.floor(sorted.length * 0.8)]);
  const maxSlope = Math.tan((12 * Math.PI) / 180);
  const cand = new Uint8Array(sw * sh);
  const slope = new Float32Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) {
    if (mag[i] < thr || Math.abs(gx[i]) < 1e-6) continue;
    const s = -gy[i] / gx[i];
    if (Math.abs(s) > maxSlope) continue;
    cand[i] = 1; slope[i] = s;
  }
  // Keep only pixels on vertical runs (line-like, not texture) and measure each
  // line's slope from sub-pixel edge centroids a few rows above and below.
  const pts = [];
  const cx = sw / 2;
  const D = 6;
  const centroid = (y, xc, sign) => {
    let sw0 = 0, sx = 0;
    const x0 = Math.max(1, Math.round(xc) - 3), x1 = Math.min(sw - 2, Math.round(xc) + 3);
    for (let x = x0; x <= x1; x++) {
      const v = gx[y * sw + x] * sign;
      if (v > 0) { sw0 += v; sx += v * x; }
    }
    return sw0 > thr * 0.5 ? sx / sw0 : null;
  };
  for (let y = D + 1; y < sh - D - 1; y += 1) {
    for (let x = 3; x < sw - 3; x += 1) {
      const i = y * sw + x;
      if (!cand[i]) continue;
      let run = 0;
      for (let dy = -3; dy <= 3; dy++) {
        if (!dy) continue;
        const xx = Math.round(x + slope[i] * dy);
        for (let dx = -1; dx <= 1; dx++) {
          if (cand[(y + dy) * sw + xx + dx]) { run++; break; }
        }
      }
      if (run < 5) continue;
      const sign = gx[i] > 0 ? 1 : -1;
      const c0 = centroid(y, x, sign);
      const ct = centroid(y - D, x - slope[i] * D, sign);
      const cb = centroid(y + D, x + slope[i] * D, sign);
      if (c0 === null || ct === null || cb === null) continue;
      const s1 = (c0 - ct) / D, s2 = (cb - c0) / D;
      if (Math.abs(s1 - s2) > 0.06) continue; // not straight
      const sl = (cb - ct) / (2 * D);
      if (Math.abs(sl) > maxSlope) continue;
      pts.push([(c0 - cx) / sh, sl, mag[i]]);
    }
  }
  if (pts.length < 40) return { rot: 0, keystone: 0, lines: pts.length };
  let rot = 0, ks = 0;
  let active = pts;
  for (let iter = 0; iter < 4; iter++) {
    let S = 0, Su = 0, Suu = 0, Sv = 0, Suv = 0;
    for (const [u, v, wgt] of active) { S += wgt; Su += wgt * u; Suu += wgt * u * u; Sv += wgt * v; Suv += wgt * u * v; }
    const det = S * Suu - Su * Su;
    if (Math.abs(det) < 1e-9) { rot = Sv / S; ks = 0; }
    else { ks = (S * Suv - Su * Sv) / det; rot = (Sv - ks * Su) / S; }
    const tol = [0.08, 0.05, 0.03, 0.02][iter];
    const next = pts.filter(([u, v]) => Math.abs(v - (rot + ks * u)) < tol);
    if (next.length < 30) break;
    active = next;
  }
  rot = Math.max(-0.15, Math.min(0.15, rot));
  ks = Math.max(-0.6, Math.min(0.6, ks));
  return { rot, keystone: ks, lines: active.length };
}

function smallLuma(img, sw, sh) {
  const L = lumaOf(img);
  const out = new Float32Array(sw * sh);
  const fx = img.w / sw, fy = img.h / sh;
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let s = 0, c = 0;
      for (let yy = y0; yy < y1 && yy < img.h; yy++) {
        for (let xx = x0; xx < x1 && xx < img.w; xx++) { s += L[yy * img.w + xx]; c++; }
      }
      out[y * sw + x] = c ? s / c : 0;
    }
  }
  return out;
}

function smallRGB(img, sw, sh) {
  const out = createImage(sw, sh);
  const fx = img.w / sw, fy = img.h / sh;
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let r = 0, g = 0, b = 0, c = 0;
      for (let yy = y0; yy < y1 && yy < img.h; yy++) {
        for (let xx = x0; xx < x1 && xx < img.w; xx++) {
          const i = yy * img.w + xx;
          r += img.r[i]; g += img.g[i]; b += img.b[i]; c++;
        }
      }
      const o = y * sw + x;
      out.r[o] = r / c; out.g[o] = g / c; out.b[o] = b / c;
    }
  }
  return out;
}

// Returns the inverse map for the vertical correction, including the zoom needed
// to keep the frame free of empty corners.
function verticalMap(w, h, rot, ks) {
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  const src = (X, Y) => cx + X * (1 + (ks * Y) / h) + rot * Y;
  let z = 1;
  for (; z < 1.6; z += 0.002) {
    let ok = true;
    for (const sxn of [-1, 1]) {
      for (const syn of [-1, 1]) {
        const X = (sxn * (w / 2)) / z, Y = (syn * (h / 2)) / z;
        const xs = src(X, Y);
        if (xs < 0 || xs > w - 1) ok = false;
      }
    }
    if (ok) break;
  }
  return { cx, cy, z, src };
}

export function correctVerticals(img, rot, ks) {
  if (Math.abs(rot) < 1e-4 && Math.abs(ks) < 1e-4) return img;
  const { w, h } = img;
  const { cx, cy, z, src } = verticalMap(w, h, rot, ks);
  const out = createImage(w, h);
  const chans = ['r', 'g', 'b'];
  for (let y = 0; y < h; y++) {
    const Y = (y - cy) / z;
    let ys = cy + Y;
    if (ys < 0) ys = 0; if (ys > h - 1) ys = h - 1;
    const y0 = Math.floor(ys), y1 = Math.min(h - 1, y0 + 1), fy = ys - y0;
    for (let x = 0; x < w; x++) {
      let xs = src((x - cx) / z, Y);
      if (xs < 0) xs = 0; if (xs > w - 1) xs = w - 1;
      const x0 = Math.floor(xs), x1 = Math.min(w - 1, x0 + 1), fx = xs - x0;
      const i00 = y0 * w + x0, i01 = y0 * w + x1, i10 = y1 * w + x0, i11 = y1 * w + x1;
      const o = y * w + x;
      for (const c of chans) {
        const s = img[c];
        out[c][o] = (s[i00] * (1 - fx) + s[i01] * fx) * (1 - fy) + (s[i10] * (1 - fx) + s[i11] * fx) * fy;
      }
    }
  }
  return out;
}

// ---------- Sky detection & replacement ----------

export function detectSkyMask(img) {
  const scale = Math.min(1, 360 / Math.max(img.w, img.h));
  const sw = Math.max(8, Math.round(img.w * scale)), sh = Math.max(8, Math.round(img.h * scale));
  const s = smallRGB(img, sw, sh);
  const n = sw * sh;
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) L[i] = 0.299 * s.r[i] + 0.587 * s.g[i] + 0.114 * s.b[i];
  const Lb = boxBlur(L, sw, sh, 1);
  const cand = new Uint8Array(n);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const i = y * sw + x;
      const grad = Math.abs(Lb[i + 1] - Lb[i - 1]) + Math.abs(Lb[i + sw] - Lb[i - sw]);
      const blue = s.b[i] - s.r[i];
      const sat = Math.max(s.r[i], s.g[i], s.b[i]) - Math.min(s.r[i], s.g[i], s.b[i]);
      const ok = grad < 0.07 && L[i] > 0.4 && (blue > 0.03 || L[i] > 0.88 || (L[i] > 0.55 && sat < 0.1));
      cand[i] = ok ? 1 : 0;
    }
    cand[y * sw] = cand[y * sw + 1];
    cand[y * sw + sw - 1] = cand[y * sw + sw - 2];
  }
  for (let x = 0; x < sw; x++) cand[x] = cand[sw + x];
  // Flood fill from the top edge.
  const mask = new Uint8Array(n);
  const stack = [];
  for (let x = 0; x < sw; x++) if (cand[x]) { mask[x] = 1; stack.push(x); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % sw, y = (i / sw) | 0;
    const nb = [];
    if (x > 0) nb.push(i - 1);
    if (x < sw - 1) nb.push(i + 1);
    if (y > 0) nb.push(i - sw);
    if (y < sh - 1) nb.push(i + sw);
    for (const j of nb) {
      if (!mask[j] && cand[j] && Math.abs(L[j] - L[i]) < 0.08) { mask[j] = 1; stack.push(j); }
    }
  }
  let count = 0;
  for (let i = 0; i < n; i++) count += mask[i];
  if (count < n * 0.03) return null;
  // Close small holes (clouds, antennas).
  let m = new Float32Array(n);
  for (let i = 0; i < n; i++) m[i] = mask[i];
  m = boxBlur(m, sw, sh, 2);
  for (let i = 0; i < n; i++) m[i] = m[i] > 0.3 ? 1 : 0;
  m = boxBlur(m, sw, sh, 2);
  for (let i = 0; i < n; i++) m[i] = m[i] > 0.7 ? 1 : 0;
  // Horizon: lowest sky row (median over columns that have sky).
  const bottoms = [];
  for (let x = 0; x < sw; x++) {
    let yb = -1;
    for (let y = 0; y < sh; y++) if (m[y * sw + x] > 0.5) yb = y;
    if (yb >= 0) bottoms.push(yb);
  }
  bottoms.sort((p, q) => p - q);
  const horizon = (bottoms[Math.floor(bottoms.length * 0.75)] + 1) / sh;
  return { w: sw, h: sh, data: m, horizon, coverage: count / n };
}

function upsampleMask(mask, W, H) {
  const out = new Float32Array(W * H);
  const { w, h, data } = mask;
  for (let y = 0; y < H; y++) {
    const sy = Math.min(h - 1, Math.max(0, ((y + 0.5) * h) / H - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < W; x++) {
      const sx = Math.min(w - 1, Math.max(0, ((x + 0.5) * w) / W - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
      out[y * W + x] = (data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx) * (1 - fy) + (data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx) * fy;
    }
  }
  return out;
}

function hash(x, y) {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y) {
  let s = 0, amp = 0.5, f = 1;
  for (let o = 0; o < 5; o++) { s += amp * vnoise(x * f, y * f); f *= 2.03; amp *= 0.5; }
  return s / 0.97;
}

const SKIES = {
  clear: { top: [0.15, 0.36, 0.76], bottom: [0.66, 0.81, 0.96], clouds: 0, cloud: [1, 1, 1] },
  clouds: { top: [0.17, 0.4, 0.8], bottom: [0.7, 0.83, 0.96], clouds: 0.75, cloud: [0.99, 0.99, 1] },
  golden: { top: [0.2, 0.28, 0.58], mid: [0.93, 0.6, 0.45], bottom: [1, 0.83, 0.58], clouds: 0.45, cloud: [1, 0.78, 0.7] },
  dusk: { top: [0.06, 0.1, 0.3], mid: [0.33, 0.27, 0.55], bottom: [0.95, 0.55, 0.35], clouds: 0.25, cloud: [0.55, 0.42, 0.6] },
};

export const SKY_STYLES = Object.keys(SKIES);

function lerp3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function replaceSky(img, mask, style) {
  if (!mask) return img;
  const sky = SKIES[style] || SKIES.clouds;
  const { w, h } = img;
  const m = upsampleMask(mask, w, h);
  const feather = Math.max(1, Math.round(w / 400));
  // Grow the mask slightly past the horizon so bright fringes are covered;
  // the luminance gate below keeps darker foreground edges intact.
  const grown = boxBlur(m, w, h, feather * 2);
  for (let i = 0; i < grown.length; i++) grown[i] = Math.min(1, grown[i] * 2);
  const mf = boxBlur(grown, w, h, feather);
  const horizonY = Math.max(0.15, mask.horizon) * h;
  const out = createImage(w, h);
  const ns = 5 / w;
  for (let y = 0; y < h; y++) {
    const t = Math.min(1, y / horizonY);
    const base = sky.mid ? (t < 0.6 ? lerp3(sky.top, sky.mid, t / 0.6) : lerp3(sky.mid, sky.bottom, (t - 0.6) / 0.4)) : lerp3(sky.top, sky.bottom, Math.pow(t, 0.8));
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let a = mf[i];
      const R = img.r[i], G = img.g[i], B = img.b[i];
      if (a > 0.001) {
        // Keep dark foreground details (trees, roofs) that bleed into the mask.
        const L = 0.299 * R + 0.587 * G + 0.114 * B;
        a *= smooth(0.28, 0.5, L);
      }
      if (a <= 0.001) { out.r[i] = R; out.g[i] = G; out.b[i] = B; continue; }
      let sr = base[0], sg = base[1], sb = base[2];
      if (sky.clouds > 0) {
        const nx = x * ns, ny = y * ns * 2.2;
        const f = fbm(nx * 0.6 + 13.1, ny + 7.7);
        const c = smooth(0.48, 0.78, f) * sky.clouds * (0.4 + 0.6 * (1 - t * 0.5));
        const shade = 0.82 + 0.18 * fbm(nx * 1.7 + 3.3, ny * 1.7 + 1.1);
        sr += (sky.cloud[0] * shade - sr) * c;
        sg += (sky.cloud[1] * shade - sg) * c;
        sb += (sky.cloud[2] * shade - sb) * c;
      }
      out.r[i] = R + (sr - R) * a;
      out.g[i] = G + (sg - G) * a;
      out.b[i] = B + (sb - B) * a;
    }
  }
  return out;
}

// ---------- Tone & colour ----------

function contrastCurve(v, k) {
  return v < 0.5 ? 0.5 * Math.pow(2 * v, k) : 1 - 0.5 * Math.pow(2 - 2 * v, k);
}

export function applyTone(img, s, auto) {
  const { w, h } = img;
  const n = w * h;
  const out = createImage(w, h);
  const wb = s.autoWB && auto ? auto.wb : [1, 1, 1];
  const warm = s.warmth * 0.12, tint = s.tint * 0.1;
  const gr = wb[0] * (1 + warm), gg = wb[1] * (1 - tint), gb = wb[2] * (1 - warm);
  let lo = 0, hi = 1;
  if (s.autoTone && auto) { lo = auto.lo; hi = auto.hi; }
  const span = 1 / Math.max(0.2, hi - lo);
  const expo = Math.pow(2, s.exposure);
  const k = 1 + s.contrast;
  const sat = 1 + s.saturation;
  for (let i = 0; i < n; i++) {
    let R = img.r[i] * gr, G = img.g[i] * gg, B = img.b[i] * gb;
    // Levels.
    R = (R - lo) * span; G = (G - lo) * span; B = (B - lo) * span;
    // Exposure in (approximately) linear light.
    if (expo !== 1) {
      R = Math.pow(Math.max(0, R), 2.2) * expo; R = Math.pow(R, 1 / 2.2);
      G = Math.pow(Math.max(0, G), 2.2) * expo; G = Math.pow(G, 1 / 2.2);
      B = Math.pow(Math.max(0, B), 2.2) * expo; B = Math.pow(B, 1 / 2.2);
    }
    // Luma-based tone curve keeps hue stable.
    let L = 0.299 * R + 0.587 * G + 0.114 * B;
    const Lc = clamp01(L);
    let T = Lc;
    T += s.shadows * 0.45 * Lc * Math.pow(1 - Lc, 3) * 2.4;
    T += s.highlights * 0.4 * Math.pow(Lc, 2.5) * (1 - Lc) * 3;
    if (L > 1) T += (L - 1) * (1 + Math.min(0, s.highlights)); // soft roll-off of overs
    T = contrastCurve(clamp01(T), k);
    const ratio = L > 1e-4 ? T / L : 1;
    R *= ratio; G *= ratio; B *= ratio;
    L = T;
    // Saturation and vibrance.
    const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
    const chroma = mx - mn;
    const f = sat * (1 + s.vibrance * (1 - Math.min(1, chroma * 2.5)));
    R = L + (R - L) * f; G = L + (G - L) * f; B = L + (B - L) * f;
    out.r[i] = clamp01(R); out.g[i] = clamp01(G); out.b[i] = clamp01(B);
  }
  return out;
}

export function sharpen(img, amount) {
  if (amount <= 0) return img;
  const { w, h } = img;
  const L = lumaOf(img);
  const rad = Math.max(1, Math.round(w / 1800));
  const bl = boxBlur(boxBlur(L, w, h, rad), w, h, rad);
  for (let i = 0; i < w * h; i++) {
    let d = (L[i] - bl[i]) * amount * 1.6;
    if (d > 0.15) d = 0.15; else if (d < -0.15) d = -0.15;
    img.r[i] = clamp01(img.r[i] + d);
    img.g[i] = clamp01(img.g[i] + d);
    img.b[i] = clamp01(img.b[i] + d);
  }
  return img;
}

// ---------- Grass greening ----------

// Pushes dull, yellowish or brownish greens toward a healthy lawn green.
export function greenGrass(img, amount) {
  if (amount <= 0) return img;
  const { w, h, r, g, b } = img;
  for (let y = 0; y < h; y++) {
    const low = 0.35 + 0.65 * smooth(0.25, 0.6, y / h); // lawns sit low in the frame
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const R = r[i], G = g[i], B = b[i];
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      if (mx - mn < 0.04 || G < B) continue;
      // Hue in degrees.
      let hue;
      if (mx === R) hue = (60 * ((G - B) / (mx - mn)) + 360) % 360;
      else hue = 60 * ((B - R) / (mx - mn)) + 120;
      if (hue < 35 || hue > 150) continue;
      const wgt = amount * low * smooth(35, 60, hue) * (1 - smooth(120, 150, hue));
      if (wgt <= 0) continue;
      const L = 0.299 * R + 0.587 * G + 0.114 * B;
      // Target: lawn green at the same luminance, a little richer.
      const tr = L * 0.62, tg = L * 1.28, tb = L * 0.55;
      r[i] = clamp01(R + (tr - R) * wgt * 0.8);
      g[i] = clamp01(G + (tg - G) * wgt * 0.8);
      b[i] = clamp01(B + (tb - B) * wgt * 0.8);
    }
  }
  return img;
}

// ---------- Virtual twilight ----------

// Finds dark, rectangular, low-saturation blobs below the sky line (window
// panes on a facade) so they can be lit in twilight mode.
export function detectWindows(img, sky) {
  if (!sky) return null;
  const scale = Math.min(1, 480 / Math.max(img.w, img.h));
  const sw = Math.max(8, Math.round(img.w * scale)), sh = Math.max(8, Math.round(img.h * scale));
  const s = smallRGB(img, sw, sh);
  const n = sw * sh;
  const Ls = new Float32Array(n);
  for (let i = 0; i < n; i++) Ls[i] = 0.299 * s.r[i] + 0.587 * s.g[i] + 0.114 * s.b[i];
  // Panes are darker than the wall around them and fairly neutral.
  const local = boxBlur(Ls, sw, sh, Math.max(4, Math.round(sw / 8)));
  const dark = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const sat = Math.max(s.r[i], s.g[i], s.b[i]) - Math.min(s.r[i], s.g[i], s.b[i]);
    dark[i] = Ls[i] < 0.42 && Ls[i] < local[i] * 0.72 && sat < 0.12 ? 1 : 0;
  }
  const label = new Int32Array(n).fill(-1);
  const mask = new Float32Array(n);
  let found = 0;
  const stack = [];
  for (let start = 0; start < n; start++) {
    if (!dark[start] || label[start] >= 0) continue;
    const pix = [];
    label[start] = start;
    stack.push(start);
    let x0 = sw, x1 = 0, y0 = sh, y1 = 0;
    while (stack.length) {
      const i = stack.pop();
      pix.push(i);
      const x = i % sw, y = (i / sw) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      const nb = [x > 0 ? i - 1 : -1, x < sw - 1 ? i + 1 : -1, y > 0 ? i - sw : -1, y < sh - 1 ? i + sw : -1];
      for (const j of nb) if (j >= 0 && dark[j] && label[j] < 0) { label[j] = start; stack.push(j); }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const area = pix.length;
    const fill = area / (bw * bh);
    const touches = x0 === 0 || y0 === 0 || x1 === sw - 1 || y1 === sh - 1;
    const aspect = bw / bh;
    const okSize = area > n * 0.0008 && area < n * 0.04;
    const belowSky = y0 / sh > sky.horizon * 0.85;
    if (!touches && okSize && fill > 0.7 && aspect > 0.25 && aspect < 4 && belowSky) {
      for (const i of pix) mask[i] = 1;
      found++;
    }
  }
  if (!found) return null;
  return { w: sw, h: sh, data: mask, count: found };
}

export function twilight(img, auto) {
  const { w, h } = img;
  const n = w * h;
  const out = createImage(w, h);
  const sky = auto && auto.sky ? upsampleMask(auto.sky, w, h) : null;
  const win = auto && auto.windows ? upsampleMask(auto.windows, w, h) : null;
  const glow = win ? boxBlur(boxBlur(win, w, h, Math.max(2, Math.round(w / 120))), w, h, Math.max(2, Math.round(w / 120))) : null;
  const exterior = !!sky;
  for (let i = 0; i < n; i++) {
    let R = img.r[i], G = img.g[i], B = img.b[i];
    const L = 0.299 * R + 0.587 * G + 0.114 * B;
    const skyA = sky ? sky[i] : 0;
    if (exterior) {
      // Dusk ambient: darker, cooler, less saturated on everything but the sky.
      const k = 1 - skyA;
      const dim = 0.52;
      const tr = (L + (R - L) * 0.7) * dim * 0.92;
      const tg = (L + (G - L) * 0.7) * dim * 0.97;
      const tb = (L + (B - L) * 0.7) * dim * 1.18;
      R += (tr - R) * k; G += (tg - G) * k; B += (tb - B) * k;
      if (win) {
        const a = win[i], gl = glow[i];
        // Lit window panes with a warm interior falloff, plus a soft spill.
        const pane = 0.55 + 0.45 * Math.min(1, gl * 1.6);
        R += (1.0 * pane - R) * a; G += (0.74 * pane - G) * a; B += (0.4 * pane - B) * a;
        const spill = gl * (1 - a) * 0.35;
        R += spill * 1.0; G += spill * 0.7; B += spill * 0.35;
      }
    } else {
      // Interior: warm the room, turn bright bluish window views into dusk.
      const view = smooth(0.55, 0.8, L) * smooth(-0.02, 0.08, B - R);
      R = R * 1.06 + 0.01; G = G * 1.0; B = B * 0.9;
      const t = ((i / w) | 0) / h; // dusk gradient: deep blue overhead, warm glow lower down
      const tr = 0.16 + 0.75 * t * t + L * 0.12, tg = 0.18 + 0.38 * t * t + L * 0.1, tb = 0.46 - 0.12 * t + L * 0.12;
      R += (tr - R) * view; G += (tg - G) * view; B += (tb - B) * view;
    }
    out.r[i] = clamp01(R); out.g[i] = clamp01(G); out.b[i] = clamp01(B);
  }
  return out;
}

export function finish(img, settings, auto) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  let out = applyTone(img, s, auto);
  if (s.greenGrass > 0) out = greenGrass(out, s.greenGrass);
  if (s.twilight) {
    if (auto && auto.sky) out = replaceSky(out, auto.sky, 'dusk');
    out = twilight(out, auto);
  } else if (s.sky && auto && auto.sky) out = replaceSky(out, auto.sky, s.skyStyle);
  if (s.straighten && auto) out = correctVerticals(out, auto.rot, auto.keystone);
  out = sharpen(out, s.sharpen);
  return out;
}
