// Processing worker: decodes brackets, aligns, fuses, and renders finished images.
import { fromRGBA, toRGBA, lumaOf, meanLuma, findShift, shiftImage, exposureFusion } from './fusion.js';
import { analyze, finish } from './finish.js';

const PREVIEW_MAX = 1400;
const shots = new Map(); // id -> { full: {w,h,rgba}, preview: {w,h,rgba}, auto }

async function decode(file, W, H, maxSize) {
  const bmp = await createImageBitmap(file);
  if (!W) {
    const sc = Math.min(1, maxSize / Math.max(bmp.width, bmp.height));
    W = Math.round(bmp.width * sc);
    H = Math.round(bmp.height * sc);
  }
  const oc = new OffscreenCanvas(W, H);
  const ctx = oc.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, W, H);
  bmp.close();
  return { W, H, data: ctx.getImageData(0, 0, W, H).data };
}

function scaleRGBA(rgba, w, h, max) {
  const sc = Math.min(1, max / Math.max(w, h));
  const pw = Math.round(w * sc), ph = Math.round(h * sc);
  const src = new OffscreenCanvas(w, h);
  src.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const dst = new OffscreenCanvas(pw, ph);
  const ctx = dst.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, pw, ph);
  return { w: pw, h: ph, rgba: ctx.getImageData(0, 0, pw, ph).data };
}

function progress(id, stage, pct) {
  postMessage({ type: 'progress', id, stage, pct });
}

async function fuse({ id, files, maxSize, align, windowPull, detail }) {
  progress(id, 'Decoding', 0.05);
  let W = 0, H = 0;
  const imgs = [];
  for (let k = 0; k < files.length; k++) {
    const d = await decode(files[k], W, H, maxSize);
    W = d.W; H = d.H;
    imgs.push(fromRGBA(d.data, W, H));
    progress(id, 'Decoding', 0.05 + (0.2 * (k + 1)) / files.length);
  }
  // Sort darkest -> brightest.
  const order = imgs.map((im, k) => ({ k, m: meanLuma(im) })).sort((a, b) => a.m - b.m);
  let sorted = order.map((o) => imgs[o.k]);
  const midIdx = Math.floor((sorted.length - 1) / 2);
  if (align && sorted.length > 1) {
    progress(id, 'Aligning', 0.3);
    const ref = lumaOf(sorted[midIdx]);
    sorted = sorted.map((im, k) => {
      if (k === midIdx) return im;
      const { dx, dy } = findShift(ref, lumaOf(im), W, H);
      return shiftImage(im, dx, dy);
    });
  }
  progress(id, sorted.length > 1 ? 'Merging HDR' : 'Enhancing', 0.45);
  const fused = exposureFusion(sorted, { windowPull, contrast: detail });
  progress(id, 'Analyzing', 0.85);
  const auto = analyze(fused);
  const full = { w: W, h: H, rgba: toRGBA(fused) };
  const preview = scaleRGBA(full.rgba, W, H, PREVIEW_MAX);
  const before = scaleRGBA(toRGBA(sorted[midIdx]), W, H, PREVIEW_MAX);
  shots.set(id, { full, preview, auto });
  postMessage(
    {
      type: 'fused', id, w: W, h: H, brackets: files.length,
      auto: { rot: auto.rot, keystone: auto.keystone, hasSky: !!auto.sky, windows: auto.windows ? auto.windows.count : 0, lines: auto.lines },
      before: { w: before.w, h: before.h, rgba: before.rgba },
    },
    [before.rgba.buffer],
  );
}

async function render({ id, settings, full, reqId, delivery }) {
  const shot = shots.get(id);
  if (!shot) throw new Error('Shot not processed yet');
  const src = full ? shot.full : shot.preview;
  const out = finish(fromRGBA(src.rgba, src.w, src.h), settings, shot.auto);
  const rgba = toRGBA(out);
  if (full) {
    const d = delivery || {};
    let oc = new OffscreenCanvas(src.w, src.h);
    oc.getContext('2d').putImageData(new ImageData(rgba, src.w, src.h), 0, 0);
    if (d.maxEdge && d.maxEdge < Math.max(src.w, src.h)) {
      const sc = d.maxEdge / Math.max(src.w, src.h);
      const small = new OffscreenCanvas(Math.round(src.w * sc), Math.round(src.h * sc));
      const sctx = small.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(oc, 0, 0, small.width, small.height);
      oc = small;
    }
    if (d.watermark) drawWatermark(oc, d.watermark, d.watermarkPos || 'br', d.watermarkOpacity ?? 0.7);
    const blob = await oc.convertToBlob({ type: 'image/jpeg', quality: d.quality || 0.92 });
    postMessage({ type: 'exported', id, reqId, blob });
  } else {
    postMessage({ type: 'rendered', id, reqId, w: src.w, h: src.h, rgba }, [rgba.buffer]);
  }
}

function drawWatermark(canvas, text, pos, opacity) {
  const ctx = canvas.getContext('2d');
  const size = Math.max(12, Math.round(canvas.width * 0.022));
  const pad = Math.round(size * 1.1);
  ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const tw = ctx.measureText(text).width;
  let x = canvas.width - pad - tw, y = canvas.height - pad;
  if (pos === 'bl') x = pad;
  if (pos === 'c') { x = (canvas.width - tw) / 2; y = canvas.height / 2 + size / 3; }
  ctx.globalAlpha = opacity;
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = size * 0.4;
  ctx.fillStyle = '#fff';
  ctx.fillText(text, x, y);
  ctx.globalAlpha = 1;
  ctx.shadowBlur = 0;
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'fuse') await fuse(msg);
    else if (msg.type === 'render') await render(msg);
    else if (msg.type === 'drop') shots.delete(msg.id);
  } catch (err) {
    postMessage({ type: 'error', id: msg.id, reqId: msg.reqId, message: String(err && err.message ? err.message : err) });
  }
};
