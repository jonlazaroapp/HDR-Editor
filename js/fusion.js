// Core imaging: planar float images, bracket alignment and exposure fusion.
// An image is { w, h, r, g, b } with Float32Array channels in [0, 1] (sRGB-encoded).

export function createImage(w, h) {
  const n = w * h;
  return { w, h, r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n) };
}

export function fromRGBA(data, w, h) {
  const img = createImage(w, h);
  const { r, g, b } = img;
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    r[i] = data[j] / 255;
    g[i] = data[j + 1] / 255;
    b[i] = data[j + 2] / 255;
  }
  return img;
}

export function toRGBA(img, out) {
  const n = img.w * img.h;
  const data = out || new Uint8ClampedArray(n * 4);
  const { r, g, b } = img;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    data[j] = r[i] * 255 + 0.5;
    data[j + 1] = g[i] * 255 + 0.5;
    data[j + 2] = b[i] * 255 + 0.5;
    data[j + 3] = 255;
  }
  return data;
}

export function lumaOf(img) {
  const n = img.w * img.h;
  const L = new Float32Array(n);
  const { r, g, b } = img;
  for (let i = 0; i < n; i++) L[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
  return L;
}

export function meanLuma(img) {
  const L = lumaOf(img);
  let s = 0;
  for (let i = 0; i < L.length; i++) s += L[i];
  return s / L.length;
}

// ---------- Gaussian / Laplacian pyramid primitives (single channel) ----------

const K = [1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16];

export function reduce(src, w, h) {
  const w2 = (w + 1) >> 1;
  const h2 = (h + 1) >> 1;
  const tmp = new Float32Array(w2 * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const orow = y * w2;
    for (let x = 0; x < w2; x++) {
      const cx = 2 * x;
      let s = 0;
      for (let k = -2; k <= 2; k++) {
        let xx = cx + k;
        if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
        s += K[k + 2] * src[row + xx];
      }
      tmp[orow + x] = s;
    }
  }
  const out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    const cy = 2 * y;
    for (let x = 0; x < w2; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) {
        let yy = cy + k;
        if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        s += K[k + 2] * tmp[yy * w2 + x];
      }
      out[y * w2 + x] = s;
    }
  }
  return { d: out, w: w2, h: h2 };
}

export function expand(src, w2, h2, W, H) {
  const tmp = new Float32Array(W * h2);
  for (let y = 0; y < h2; y++) {
    const row = y * w2;
    const orow = y * W;
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) {
        const t = x - k;
        if (t & 1) continue;
        let j = t >> 1;
        if (j < 0) j = 0; else if (j >= w2) j = w2 - 1;
        s += K[k + 2] * src[row + j];
      }
      tmp[orow + x] = 2 * s;
    }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = -2; k <= 2; k++) {
        const t = y - k;
        if (t & 1) continue;
        let j = t >> 1;
        if (j < 0) j = 0; else if (j >= h2) j = h2 - 1;
        s += K[k + 2] * tmp[j * W + x];
      }
      out[y * W + x] = 2 * s;
    }
  }
  return out;
}

function gaussianPyramid(ch, w, h, levels) {
  const pyr = [{ d: ch, w, h }];
  for (let l = 1; l < levels; l++) {
    const p = pyr[l - 1];
    pyr.push(reduce(p.d, p.w, p.h));
  }
  return pyr;
}

function laplacianPyramid(ch, w, h, levels) {
  const g = gaussianPyramid(ch, w, h, levels);
  const lap = [];
  for (let l = 0; l < levels - 1; l++) {
    const up = expand(g[l + 1].d, g[l + 1].w, g[l + 1].h, g[l].w, g[l].h);
    const d = new Float32Array(g[l].d.length);
    for (let i = 0; i < d.length; i++) d[i] = g[l].d[i] - up[i];
    lap.push({ d, w: g[l].w, h: g[l].h });
  }
  lap.push(g[levels - 1]);
  return lap;
}

// Simple separable box blur (used for masks).
export function boxBlur(src, w, h, radius) {
  if (radius < 1) return src.slice();
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const norm = 1 / (2 * radius + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    for (let k = -radius; k <= radius; k++) s += src[row + Math.min(w - 1, Math.max(0, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = s * norm;
      const add = Math.min(w - 1, x + radius + 1);
      const sub = Math.max(0, x - radius);
      s += src[row + add] - src[row + sub];
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let k = -radius; k <= radius; k++) s += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s * norm;
      const add = Math.min(h - 1, y + radius + 1);
      const sub = Math.max(0, y - radius);
      s += tmp[add * w + x] - tmp[sub * w + x];
    }
  }
  return out;
}

// ---------- Alignment (median threshold bitmaps, translation only) ----------

function halve(src, w, h) {
  const w2 = w >> 1, h2 = h >> 1;
  const out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) {
    for (let x = 0; x < w2; x++) {
      const i = 2 * y * w + 2 * x;
      out[y * w2 + x] = 0.25 * (src[i] + src[i + 1] + src[i + w] + src[i + w + 1]);
    }
  }
  return { d: out, w: w2, h: h2 };
}

function median(arr) {
  // Histogram median, values in [0,1].
  const hist = new Uint32Array(256);
  for (let i = 0; i < arr.length; i++) hist[Math.min(255, (arr[i] * 255) | 0)]++;
  let c = 0;
  const half = arr.length / 2;
  for (let i = 0; i < 256; i++) {
    c += hist[i];
    if (c >= half) return i / 255;
  }
  return 0.5;
}

function bitmaps(lvl) {
  const m = median(lvl.d);
  const n = lvl.d.length;
  const tb = new Uint8Array(n), eb = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const v = lvl.d[i];
    tb[i] = v > m ? 1 : 0;
    eb[i] = Math.abs(v - m) > 4 / 255 ? 1 : 0;
  }
  return { tb, eb, w: lvl.w, h: lvl.h };
}

function xorCount(a, b, dx, dy) {
  const { w, h } = a;
  let count = 0;
  const x0 = Math.max(0, dx), x1 = Math.min(w, w + dx);
  const y0 = Math.max(0, dy), y1 = Math.min(h, h + dy);
  for (let y = y0; y < y1; y++) {
    const ra = y * w, rb = (y - dy) * w - dx;
    for (let x = x0; x < x1; x++) {
      const i = ra + x, j = rb + x;
      count += (a.tb[i] ^ b.tb[j]) & a.eb[i] & b.eb[j];
    }
  }
  return count;
}

// Returns {dx, dy} such that moving `img` by (dx, dy) lines it up with `ref`.
export function findShift(refL, imgL, w, h, maxLevels = 6) {
  const pa = [{ d: refL, w, h }], pb = [{ d: imgL, w, h }];
  while (pa.length < maxLevels && Math.min(pa[pa.length - 1].w, pa[pa.length - 1].h) > 64) {
    const a = pa[pa.length - 1], b = pb[pb.length - 1];
    pa.push(halve(a.d, a.w, a.h));
    pb.push(halve(b.d, b.w, b.h));
  }
  let sx = 0, sy = 0;
  for (let l = pa.length - 1; l >= 0; l--) {
    const A = bitmaps(pa[l]), B = bitmaps(pb[l]);
    sx *= 2; sy *= 2;
    let best = Infinity, bx = sx, by = sy;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const c = xorCount(A, B, sx + ox, sy + oy);
        if (c < best) { best = c; bx = sx + ox; by = sy + oy; }
      }
    }
    sx = bx; sy = by;
  }
  return { dx: sx, dy: sy };
}

export function shiftImage(img, dx, dy) {
  if (!dx && !dy) return img;
  const { w, h } = img;
  const out = createImage(w, h);
  for (const c of ['r', 'g', 'b']) {
    const s = img[c], d = out[c];
    for (let y = 0; y < h; y++) {
      let sy = y - dy;
      if (sy < 0) sy = 0; else if (sy >= h) sy = h - 1;
      for (let x = 0; x < w; x++) {
        let sx = x - dx;
        if (sx < 0) sx = 0; else if (sx >= w) sx = w - 1;
        d[y * w + x] = s[sy * w + sx];
      }
    }
  }
  return out;
}

// ---------- Exposure fusion (Mertens et al.) ----------

/**
 * Fuse a set of differently exposed images (sorted darkest -> brightest).
 * opts: contrast, saturation, exposedness weights; windowPull 0..1 boosts the
 * darkest frame where the mid exposure is blown (windows, lamps).
 */
export function exposureFusion(imgs, opts = {}) {
  const { contrast = 1, saturation = 1, exposedness = 1, sigma = 0.2, windowPull = 0.5 } = opts;
  const N = imgs.length;
  if (N === 1) return imgs[0];
  const { w, h } = imgs[0];
  const n = w * h;
  const inv2s2 = 1 / (2 * sigma * sigma);

  // Highlight mask from the middle exposure, for window pulling.
  let pullMask = null;
  if (windowPull > 0) {
    const mid = imgs[Math.floor((N - 1) / 2)];
    const L = lumaOf(mid);
    const m = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = Math.min(1, Math.max(0, (L[i] - 0.82) / 0.15));
      m[i] = t * t * (3 - 2 * t);
    }
    pullMask = boxBlur(boxBlur(m, w, h, Math.max(1, Math.round(w / 300))), w, h, Math.max(1, Math.round(w / 300)));
  }

  const weights = [];
  const wsum = new Float32Array(n);
  for (let k = 0; k < N; k++) {
    const { r, g, b } = imgs[k];
    const Wt = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const R = r[i], G = g[i], B = b[i];
        const L = 0.299 * R + 0.587 * G + 0.114 * B;
        // Contrast: |Laplacian| of grey.
        const xl = x > 0 ? i - 1 : i, xr = x < w - 1 ? i + 1 : i;
        const yu = y > 0 ? i - w : i, yd = y < h - 1 ? i + w : i;
        const Ll = 0.299 * r[xl] + 0.587 * g[xl] + 0.114 * b[xl];
        const Lr = 0.299 * r[xr] + 0.587 * g[xr] + 0.114 * b[xr];
        const Lu = 0.299 * r[yu] + 0.587 * g[yu] + 0.114 * b[yu];
        const Ld = 0.299 * r[yd] + 0.587 * g[yd] + 0.114 * b[yd];
        const C = Math.abs(Ll + Lr + Lu + Ld - 4 * L);
        const mu = (R + G + B) / 3;
        const S = Math.sqrt(((R - mu) ** 2 + (G - mu) ** 2 + (B - mu) ** 2) / 3);
        const E = Math.exp(-((R - 0.5) ** 2) * inv2s2) * Math.exp(-((G - 0.5) ** 2) * inv2s2) * Math.exp(-((B - 0.5) ** 2) * inv2s2);
        let v = Math.pow(C + 1e-3, contrast) * Math.pow(S + 1e-3, saturation) * Math.pow(E, exposedness) + 1e-12;
        if (pullMask) {
          const m = pullMask[i];
          if (k === 0) v *= 1 + 12 * windowPull * m;
          else v *= 1 - 0.85 * windowPull * m * (k / (N - 1));
        }
        Wt[i] = v;
        wsum[i] += v;
      }
    }
    weights.push(Wt);
  }
  for (let k = 0; k < N; k++) {
    const Wt = weights[k];
    for (let i = 0; i < n; i++) Wt[i] /= wsum[i];
  }

  const levels = Math.max(1, Math.min(10, Math.floor(Math.log2(Math.min(w, h))) - 2));
  const result = { r: null, g: null, b: null };
  for (let k = 0; k < N; k++) {
    const gw = gaussianPyramid(weights[k], w, h, levels);
    weights[k] = null;
    for (const c of ['r', 'g', 'b']) {
      const lp = laplacianPyramid(imgs[k][c], w, h, levels);
      if (!result[c]) result[c] = lp.map((p) => ({ d: new Float32Array(p.d.length), w: p.w, h: p.h }));
      for (let l = 0; l < levels; l++) {
        const R = result[c][l].d, Lp = lp[l].d, G = gw[l].d;
        for (let i = 0; i < R.length; i++) R[i] += G[i] * Lp[i];
      }
    }
  }

  const out = createImage(w, h);
  for (const c of ['r', 'g', 'b']) {
    const pyr = result[c];
    let cur = pyr[levels - 1].d;
    for (let l = levels - 2; l >= 0; l--) {
      const up = expand(cur, pyr[l + 1].w, pyr[l + 1].h, pyr[l].w, pyr[l].h);
      const d = pyr[l].d;
      for (let i = 0; i < d.length; i++) up[i] += d[i];
      cur = up;
    }
    const dst = out[c];
    for (let i = 0; i < n; i++) dst[i] = cur[i] < 0 ? 0 : cur[i] > 1 ? 1 : cur[i];
  }
  return out;
}
