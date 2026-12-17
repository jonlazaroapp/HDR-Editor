import { readExif, groupItems, makeZip, download } from './util.js';
import { DEFAULT_SETTINGS } from './finish.js';
import { interpret, PRESETS, presetValues, lookOf } from './commands.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const SLIDERS = [
  { key: 'exposure', label: 'Exposure', min: -2, max: 2, step: 0.05, fmt: (v) => (v > 0 ? '+' : '') + v.toFixed(2) + ' EV' },
  { key: 'contrast', label: 'Contrast', min: -0.5, max: 1, step: 0.01 },
  { key: 'highlights', label: 'Highlights', min: -1, max: 1, step: 0.01 },
  { key: 'shadows', label: 'Shadows', min: -1, max: 1, step: 0.01 },
  { key: 'warmth', label: 'Warmth', min: -1, max: 1, step: 0.01 },
  { key: 'tint', label: 'Tint', min: -1, max: 1, step: 0.01 },
  { key: 'saturation', label: 'Saturation', min: -1, max: 1, step: 0.01 },
  { key: 'vibrance', label: 'Vibrance', min: -1, max: 1, step: 0.01 },
  { key: 'greenGrass', label: 'Green grass', min: 0, max: 1, step: 0.01 },
  { key: 'sharpen', label: 'Sharpen', min: 0, max: 1, step: 0.01 },
];
const MERGE_SLIDERS = [
  { key: 'windowPull', label: 'Window pull', min: 0, max: 1, step: 0.05 },
  { key: 'detail', label: 'Detail', min: 0.3, max: 2, step: 0.05 },
];
const DEFAULT_MERGE = { windowPull: 0.6, detail: 1, align: true, maxSize: 2048 };

// ---------- Local storage (styles, delivery) ----------

function load(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch (_) { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* storage unavailable */ }
}
let userPresets = load('hdr.presets', []);
let defaultPresetId = load('hdr.defaultPreset', 'natural');
const DEFAULT_DELIVERY = { prefix: '', maxEdge: 0, quality: 0.92, watermark: '', watermarkPos: 'br', gallery: false, galleryTitle: '', galleryBy: '' };
let delivery = { ...DEFAULT_DELIVERY, ...load('hdr.delivery', {}) };

function allPresets() { return [...PRESETS, ...userPresets]; }
function startSettings() {
  const p = allPresets().find((x) => x.id === defaultPresetId) || PRESETS[0];
  return { ...DEFAULT_SETTINGS, ...presetValues(p, DEFAULT_SETTINGS) };
}

const state = {
  items: [],
  groups: [],
  selected: null,
  mode: 'split',
  split: 0.5,
  groupMode: 'auto',
  busy: false,
};

// ---------- Worker plumbing ----------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const pending = new Map();
let reqSeq = 0;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') {
    const g = findGroup(m.id);
    if (g) { g.stage = m.stage; g.progress = m.pct; updateShot(g); if (g === state.selected) showBusy(g); }
    return;
  }
  const key = m.reqId != null ? 'r' + m.reqId : 'f' + m.id;
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  if (m.type === 'error') p.reject(new Error(m.message));
  else p.resolve(m);
};
worker.onerror = (e) => toast('Processing engine failed to start: ' + (e.message || 'unknown error'));

function call(msg, transfer) {
  return new Promise((resolve, reject) => {
    const key = msg.reqId != null ? 'r' + msg.reqId : 'f' + msg.id;
    pending.set(key, { resolve, reject });
    worker.postMessage(msg, transfer || []);
  });
}

// ---------- Groups ----------

let groupSeq = 0;
function findGroup(id) { return state.groups.find((g) => g.id === id); }

function baseName(name) { return name.replace(/\.[^.]+$/, ''); }

function regroup() {
  for (const g of state.groups) worker.postMessage({ type: 'drop', id: g.id });
  const sets = groupItems(state.items, state.groupMode);
  state.groups = sets.map((items) => {
    const id = ++groupSeq;
    const mid = items[Math.floor((items.length - 1) / 2)];
    return {
      id,
      name: items[0].hint || baseName(items[0].file.name),
      items,
      status: 'queued',
      progress: 0,
      stage: '',
      settings: startSettings(),
      merge: { ...DEFAULT_MERGE },
      fusedMerge: null,
      auto: null,
      before: null,
      thumb: URL.createObjectURL(mid.file),
    };
  });
  state.selected = null;
  renderList();
  if (state.groups.length) select(state.groups[0]);
  else showEmpty();
  updateTopButtons();
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name));
  if (!files.length) { toast('No image files found.'); return; }
  const items = await Promise.all(files.map(async (file) => ({ file, exif: await readExif(file) })));
  state.items.push(...items);
  regroup();
  toast(`${files.length} photo${files.length > 1 ? 's' : ''} added · ${state.groups.length} shot${state.groups.length > 1 ? 's' : ''}`);
  processAll();
}

async function processGroup(g) {
  if (g.status === 'processing') return g.job;
  g.status = 'processing';
  g.stage = 'Queued';
  g.progress = 0;
  updateShot(g);
  if (g === state.selected) showBusy(g);
  const merge = { ...g.merge };
  g.job = (async () => {
    try {
      const res = await call({
        type: 'fuse', id: g.id, files: g.items.map((it) => it.file),
        maxSize: merge.maxSize, align: merge.align, windowPull: merge.windowPull, detail: merge.detail,
      });
      g.auto = res.auto;
      g.size = [res.w, res.h];
      g.before = imageDataToCanvas(res.before);
      g.fusedMerge = merge;
      g.status = 'ready';
      await renderPreview(g);
    } catch (err) {
      g.status = 'error';
      g.error = err.message;
      toast(`Could not process “${g.name}”: ${err.message}`);
    }
    updateShot(g);
    if (g === state.selected) { hideBusy(); refreshViewer(); syncControls(); }
    updateTopButtons();
  })();
  return g.job;
}

let processing = false;
async function processAll() {
  if (processing) return;
  processing = true;
  updateTopButtons();
  try {
    // Selected shot first, then the rest in order.
    const order = [...state.groups].sort((a, b) => (a === state.selected ? -1 : b === state.selected ? 1 : 0));
    for (const g of order) {
      if (!state.groups.includes(g)) continue;
      if (g.status === 'queued' || g.status === 'error') await processGroup(g);
    }
  } finally {
    processing = false;
    updateTopButtons();
  }
}

// ---------- Rendering ----------

function imageDataToCanvas({ w, h, rgba }) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer || rgba), w, h), 0, 0);
  return c;
}

const renderState = new Map(); // group id -> { running, again }
async function renderPreview(g) {
  if (g.status !== 'ready') return;
  let rs = renderState.get(g.id);
  if (!rs) { rs = { running: false, again: false }; renderState.set(g.id, rs); }
  if (rs.running) { rs.again = true; return; }
  rs.running = true;
  try {
    do {
      rs.again = false;
      const reqId = ++reqSeq;
      const res = await call({ type: 'render', id: g.id, settings: { ...g.settings }, full: false, reqId });
      g.after = imageDataToCanvas(res);
      g.thumbDirty = true;
      if (g === state.selected) drawViewer();
    } while (rs.again);
    makeThumb(g);
  } catch (err) {
    toast('Render failed: ' + err.message);
  } finally {
    rs.running = false;
  }
}

function makeThumb(g) {
  if (!g.after) return;
  const c = document.createElement('canvas');
  const s = 220 / Math.max(g.after.width, g.after.height);
  c.width = Math.round(g.after.width * s);
  c.height = Math.round(g.after.height * s);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(g.after, 0, 0, c.width, c.height);
  g.thumb = c.toDataURL('image/jpeg', 0.8);
  updateShot(g);
}

async function exportGroup(g) {
  if (g.status !== 'ready') await processGroup(g);
  if (g.status !== 'ready') throw new Error(g.error || 'not processed');
  const reqId = ++reqSeq;
  const res = await call({ type: 'render', id: g.id, settings: { ...g.settings }, full: true, reqId, delivery: { ...delivery } });
  return res.blob;
}

// ---------- Shot list UI ----------

function renderList() {
  const ul = $('#shotList');
  ul.innerHTML = '';
  for (const g of state.groups) {
    const li = document.createElement('li');
    li.className = 'shot';
    li.dataset.id = g.id;
    li.innerHTML = `
      <div class="thumb"><img alt=""><div class="stack">${g.items.length}</div></div>
      <div class="info"><div class="name"></div><div class="status"></div><div class="mini-bar"><i></i></div></div>`;
    li.querySelector('.name').textContent = g.name;
    li.addEventListener('click', () => select(g));
    ul.appendChild(li);
    updateShot(g);
  }
  $('#shotCount').textContent = state.groups.length;
  $('#clearBtn').hidden = !state.groups.length;
}

function updateShot(g) {
  const li = $(`.shot[data-id="${g.id}"]`);
  if (!li) return;
  li.classList.toggle('active', g === state.selected);
  li.dataset.status = g.status;
  const img = li.querySelector('img');
  if (img.getAttribute('src') !== g.thumb) img.src = g.thumb;
  const label = {
    queued: `${g.items.length} bracket${g.items.length > 1 ? 's' : ''} · queued`,
    processing: `${g.stage || 'Working'}…`,
    ready: `${g.items.length} bracket${g.items.length > 1 ? 's' : ''} · ready`,
    error: 'Failed · click to retry',
  }[g.status];
  li.querySelector('.status').textContent = label;
  li.querySelector('.mini-bar i').style.width = `${Math.round((g.progress || 0) * 100)}%`;
}

function select(g) {
  const prev = state.selected;
  state.selected = g;
  if (prev) updateShot(prev);
  updateShot(g);
  $('#empty').hidden = true;
  $('#viewer').hidden = false;
  $('#panelEmpty').hidden = true;
  $('#controls').hidden = false;
  $('#viewerTitle').textContent = g.name;
  $('#askResult').hidden = true;
  refreshViewer();
  syncControls();
  if (g.status === 'error') processGroup(g);
}

function showEmpty() {
  $('#empty').hidden = false;
  $('#viewer').hidden = true;
  $('#panelEmpty').hidden = false;
  $('#controls').hidden = true;
}

function updateTopButtons() {
  const any = state.groups.length > 0;
  const todo = state.groups.some((g) => g.status === 'queued' || g.status === 'error');
  $('#processAllBtn').disabled = !todo || processing;
  $('#processAllBtn').textContent = processing ? 'Processing…' : 'Process all';
  $('#exportAllBtn').disabled = !any;
}

// ---------- Viewer ----------

function refreshViewer() {
  const g = state.selected;
  if (!g) return;
  const meta = [];
  meta.push(`${g.items.length} exposure${g.items.length > 1 ? 's' : ''}`);
  if (g.size) meta.push(`${g.size[0]} × ${g.size[1]}`);
  $('#viewerMeta').textContent = meta.join(' · ');
  if (g.status !== 'ready') showBusy(g); else hideBusy();
  drawViewer();
}

function drawViewer() {
  const g = state.selected;
  const bc = $('#beforeCanvas'), ac = $('#afterCanvas');
  const src = g && (g.after || g.before);
  if (!src) {
    $('#frame').style.visibility = 'hidden';
    // Show the middle exposure as a placeholder while processing.
    if (g) placeholder(g);
    return;
  }
  $('#frame').style.visibility = 'visible';
  for (const [canvas, img] of [[bc, g.before || src], [ac, g.after || src]]) {
    if (canvas.width !== img.width || canvas.height !== img.height) { canvas.width = img.width; canvas.height = img.height; }
    canvas.getContext('2d').drawImage(img, 0, 0);
  }
  layoutFrame();
  applySplit();
}

function placeholder(g) {
  const img = new Image();
  img.onload = () => {
    if (state.selected !== g || g.before) return;
    const bc = $('#beforeCanvas'), ac = $('#afterCanvas');
    const s = Math.min(1, 1400 / Math.max(img.width, img.height));
    for (const c of [bc, ac]) {
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    }
    $('#frame').style.visibility = 'visible';
    layoutFrame();
    applySplit();
  };
  img.src = URL.createObjectURL(g.items[Math.floor((g.items.length - 1) / 2)].file);
}

function layoutFrame() {
  const wrap = $('#canvasWrap'), frame = $('#frame'), c = $('#afterCanvas');
  if (!c.width) return;
  const W = wrap.clientWidth - 32, H = wrap.clientHeight - 32;
  const s = Math.min(W / c.width, H / c.height);
  frame.style.width = `${Math.floor(c.width * s)}px`;
  frame.style.height = `${Math.floor(c.height * s)}px`;
}

function applySplit() {
  const ac = $('#afterCanvas'), div = $('#divider');
  const frame = $('#frame');
  frame.dataset.mode = state.mode;
  if (state.mode === 'split') {
    ac.style.clipPath = `inset(0 0 0 ${state.split * 100}%)`;
    div.style.left = `${state.split * 100}%`;
  } else {
    ac.style.clipPath = state.mode === 'after' ? 'none' : 'inset(0 0 0 100%)';
  }
}

function showBusy(g) {
  $('#busy').hidden = false;
  $('#busyText').textContent = g.status === 'queued' ? 'Waiting in queue…' : `${g.stage || 'Processing'}…`;
  $('#busyBar').style.width = `${Math.round((g.progress || 0) * 100)}%`;
}
function hideBusy() { $('#busy').hidden = true; }

// ---------- Controls ----------

function buildSliders(container, defs, onInput) {
  for (const d of defs) {
    const row = document.createElement('div');
    row.className = 'slider';
    row.innerHTML = `<div class="slider-head"><span>${d.label}</span><output></output></div><input type="range" min="${d.min}" max="${d.max}" step="${d.step}">`;
    const input = row.querySelector('input');
    input.dataset.key = d.key;
    input.addEventListener('input', () => { onInput(d.key, parseFloat(input.value)); fmt(row, d, +input.value); paintRange(input); });
    input.addEventListener('dblclick', () => {
      const def = (defs === SLIDERS ? DEFAULT_SETTINGS : DEFAULT_MERGE)[d.key];
      input.value = def; input.dispatchEvent(new Event('input'));
    });
    container.appendChild(row);
  }
}
function fmt(row, d, v) {
  row.querySelector('output').textContent = d.fmt ? d.fmt(v) : (v > 0 && d.min < 0 ? '+' : '') + Math.round(v * 100);
}
function paintRange(input) {
  const min = +input.min, max = +input.max, v = +input.value;
  const zero = min < 0 ? (0 - min) / (max - min) : 0;
  const pos = (v - min) / (max - min);
  const a = Math.min(zero, pos) * 100, b = Math.max(zero, pos) * 100;
  input.style.background = `linear-gradient(to right, var(--track) ${a}%, var(--accent) ${a}%, var(--accent) ${b}%, var(--track) ${b}%)`;
}

function syncControls() {
  const g = state.selected;
  if (!g) return;
  for (const input of $$('#controls input[type=checkbox][data-key]')) input.checked = !!g.settings[input.dataset.key];
  for (const input of $$('#sliders input')) {
    input.value = g.settings[input.dataset.key];
    fmt(input.parentElement, SLIDERS.find((d) => d.key === input.dataset.key), +input.value);
    paintRange(input);
  }
  for (const input of $$('#mergeSliders input')) {
    input.value = g.merge[input.dataset.key];
    fmt(input.parentElement, MERGE_SLIDERS.find((d) => d.key === input.dataset.key), +input.value);
    paintRange(input);
  }
  $('#alignToggle').checked = g.merge.align;
  $('#sizeSelect').value = String(g.merge.maxSize);
  for (const b of $$('#skyStyles button')) b.classList.toggle('on', b.dataset.sky === g.settings.skyStyle);
  $('#skyStyles').classList.toggle('disabled', !g.settings.sky);
  if (g.auto) {
    const deg = (Math.atan(g.auto.rot) * 180) / Math.PI;
    $('#vertInfo').textContent = g.auto.lines > 40 ? `${deg >= 0 ? '' : '−'}${Math.abs(deg).toFixed(1)}° · keystone ${Math.round(Math.abs(g.auto.keystone) * 100)}%` : 'no lines found';
    $('#skyInfo').textContent = g.auto.hasSky ? 'sky found' : 'no sky found';
    $('#twiInfo').textContent = g.auto.hasSky ? (g.auto.windows ? `${g.auto.windows} window${g.auto.windows > 1 ? 's' : ''} to light` : 'exterior') : 'interior';
  } else {
    $('#vertInfo').textContent = '';
    $('#skyInfo').textContent = '';
    $('#twiInfo').textContent = '';
  }
  renderPresets();
  updateRemerge();
}

function updateRemerge() {
  const g = state.selected;
  const changed = g && g.fusedMerge && JSON.stringify(g.fusedMerge) !== JSON.stringify(g.merge);
  $('#remergeBtn').disabled = !changed || g.status === 'processing';
}

function changed() {
  const g = state.selected;
  if (g && g.status === 'ready') renderPreview(g);
}

buildSliders($('#sliders'), SLIDERS, (k, v) => { state.selected.settings[k] = v; changed(); });
buildSliders($('#mergeSliders'), MERGE_SLIDERS, (k, v) => { state.selected.merge[k] = v; updateRemerge(); });

for (const input of $$('#controls input[type=checkbox][data-key]')) {
  input.addEventListener('change', () => {
    const g = state.selected;
    g.settings[input.dataset.key] = input.checked;
    if (input.dataset.key === 'sky' && input.checked && g.auto && !g.auto.hasSky) toast('No sky was detected in this shot.');
    syncControls();
    changed();
  });
}
for (const b of $$('#skyStyles button')) {
  b.addEventListener('click', () => {
    const g = state.selected;
    g.settings.skyStyle = b.dataset.sky;
    g.settings.sky = true;
    syncControls();
    changed();
  });
}
$('#alignToggle').addEventListener('change', (e) => { state.selected.merge.align = e.target.checked; updateRemerge(); });
$('#sizeSelect').addEventListener('change', (e) => { state.selected.merge.maxSize = +e.target.value; updateRemerge(); });
$('#remergeBtn').addEventListener('click', () => {
  const g = state.selected;
  g.status = 'queued';
  processGroup(g);
  updateRemerge();
});
$('#resetBtn').addEventListener('click', () => {
  const g = state.selected;
  g.settings = { ...DEFAULT_SETTINGS };
  syncControls();
  changed();
});
$('#applyAllBtn').addEventListener('click', () => {
  const g = state.selected;
  for (const o of state.groups) {
    if (o === g) continue;
    o.settings = { ...g.settings };
    o.merge = { ...g.merge };
  }
  toast(`Settings applied to ${state.groups.length - 1} other shot${state.groups.length === 2 ? '' : 's'}`);
  (async () => {
    for (const o of state.groups) {
      if (o === g) continue;
      if (o.status === 'ready' && o.fusedMerge && JSON.stringify(o.fusedMerge) !== JSON.stringify(o.merge)) {
        o.status = 'queued';
        updateShot(o);
      } else if (o.status === 'ready') await renderPreview(o);
    }
    processAll();
  })();
});
$('#exportBtn').addEventListener('click', async () => {
  const g = state.selected;
  const btn = $('#exportBtn');
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  try {
    const blob = await exportGroup(g);
    download(blob, fileName(g, state.groups.indexOf(g)));
  } catch (err) {
    toast('Export failed: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Download JPEG';
  }
});
function fileName(g, i) {
  const slug = delivery.prefix.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return slug ? `${slug}_${String(i + 1).padStart(2, '0')}.jpg` : `${g.name}_hdr.jpg`;
}

async function exportAll() {
  const btn = $('#exportAllBtn');
  btn.disabled = true;
  const entries = [];
  const used = new Set();
  try {
    for (let i = 0; i < state.groups.length; i++) {
      const g = state.groups[i];
      btn.textContent = `Exporting ${i + 1}/${state.groups.length}…`;
      try {
        const blob = await exportGroup(g);
        let name = fileName(g, i);
        for (let k = 2; used.has(name); k++) name = name.replace(/(_\d+)?\.jpg$/, `_${k}.jpg`);
        used.add(name);
        entries.push({ name, blob });
      } catch (err) {
        toast(`Skipped “${g.name}”: ${err.message}`);
      }
    }
    if (entries.length) {
      if (delivery.gallery) entries.push({ name: 'index.html', blob: new Blob([galleryHtml(entries.map((e) => e.name))], { type: 'text/html' }) });
      const zipName = (delivery.prefix.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'hdr-edits') + '.zip';
      download(await makeZip(entries), zipName);
    }
  } finally {
    btn.textContent = 'Download all (.zip)';
    updateTopButtons();
  }
}

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function galleryHtml(names) {
  const title = esc(delivery.galleryTitle || 'Property photos');
  const by = delivery.galleryBy ? `<p>Photography by ${esc(delivery.galleryBy)}</p>` : '';
  const items = names.map((n, i) => `<a href="${esc(n)}" data-i="${i}"><img src="${esc(n)}" alt="Photo ${i + 1}" loading="lazy"></a>`).join('');
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;background:#111;color:#eee;font:16px/1.5 system-ui,sans-serif}header{padding:32px 24px 16px;max-width:1400px;margin:auto}h1{margin:0;font-size:32px}header p{margin:4px 0 0;color:#aaa}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px;padding:16px 24px 40px;max-width:1400px;margin:auto}main img{width:100%;aspect-ratio:3/2;object-fit:cover;display:block;border-radius:6px}
#lb{position:fixed;inset:0;background:#000e;display:none;align-items:center;justify-content:center}#lb.on{display:flex}#lb img{max-width:94vw;max-height:88vh}#lb button{position:absolute;top:50%;background:#0008;color:#fff;border:0;font-size:32px;width:52px;height:52px;border-radius:50%;cursor:pointer}#prev{left:16px}#next{right:16px}#close{top:16px!important;right:16px}
footer{text-align:center;color:#777;font-size:13px;padding-bottom:24px}</style></head><body>
<header><h1>${title}</h1>${by}<p>${names.length} photos · click a photo to enlarge, right-click to save</p></header><main>${items}</main>
<div id="lb"><img alt=""><button id="prev" aria-label="Previous">‹</button><button id="next" aria-label="Next">›</button><button id="close" aria-label="Close">×</button></div>
<script>{const a=[...document.querySelectorAll('main a')],lb=document.getElementById('lb'),im=lb.querySelector('img');let i=0;const show=n=>{i=(n+a.length)%a.length;im.src=a[i].href;lb.classList.add('on')};
a.forEach((x,k)=>x.addEventListener('click',e=>{e.preventDefault();show(k)}));document.getElementById('prev').onclick=()=>show(i-1);document.getElementById('next').onclick=()=>show(i+1);
document.getElementById('close').onclick=()=>lb.classList.remove('on');addEventListener('keydown',e=>{if(!lb.classList.contains('on'))return;if(e.key==='ArrowLeft')show(i-1);if(e.key==='ArrowRight')show(i+1);if(e.key==='Escape')lb.classList.remove('on')})}</script></body></html>`;
}

// ---------- Delivery dialog ----------

function openDelivery(zip) {
  $('#dPrefix').value = delivery.prefix;
  $('#dSize').value = String(delivery.maxEdge);
  $('#dQuality').value = delivery.quality;
  $('#dQualityOut').textContent = Math.round(delivery.quality * 100);
  $('#dWatermark').value = delivery.watermark;
  $('#dWatermarkPos').value = delivery.watermarkPos;
  $('#dGallery').checked = delivery.gallery;
  $('#dGalleryTitle').value = delivery.galleryTitle;
  $('#dGalleryBy').value = delivery.galleryBy;
  $('#galleryFields').classList.toggle('off', !delivery.gallery);
  $('#dZipBtn').hidden = !zip || !state.groups.length;
  $('#deliveryModal').showModal();
}
function readDelivery() {
  delivery = {
    prefix: $('#dPrefix').value, maxEdge: +$('#dSize').value, quality: +$('#dQuality').value,
    watermark: $('#dWatermark').value.trim(), watermarkPos: $('#dWatermarkPos').value,
    gallery: $('#dGallery').checked, galleryTitle: $('#dGalleryTitle').value.trim(), galleryBy: $('#dGalleryBy').value.trim(),
  };
  save('hdr.delivery', delivery);
}
$('#dQuality').addEventListener('input', (e) => { $('#dQualityOut').textContent = Math.round(e.target.value * 100); });
$('#dGallery').addEventListener('change', (e) => $('#galleryFields').classList.toggle('off', !e.target.checked));
$('#deliveryModal').addEventListener('close', () => {
  readDelivery();
  if ($('#deliveryModal').returnValue === 'zip') exportAll();
});
$('#exportAllBtn').addEventListener('click', () => openDelivery(true));
$('#deliveryBtn').addEventListener('click', () => openDelivery(false));

// ---------- Describe an edit ----------

async function applyRequest(text) {
  const g = state.selected;
  if (!g || !text.trim()) return;
  const r = interpret(text, g.settings, g.merge, DEFAULT_SETTINGS, allPresets());
  g.settings = r.settings;
  const mergeChanged = JSON.stringify(r.merge) !== JSON.stringify(g.merge);
  g.merge = r.merge;
  const box = $('#askResult');
  box.hidden = false;
  box.innerHTML = '';
  if (r.changes.length) {
    const d = document.createElement('div');
    d.innerHTML = '<b>Done:</b> ';
    d.append(r.changes.join(' · '));
    box.append(d);
  }
  if (r.unknown.length) {
    const d = document.createElement('div');
    d.className = 'miss';
    d.textContent = `Not sure how to do “${r.unknown.join('”, “')}”. Try words like brighter, warmer, more contrast, lift shadows, blue sky, twilight, greener grass, straighten.`;
    box.append(d);
  }
  syncControls();
  if (mergeChanged && g.status === 'ready') { g.status = 'queued'; processGroup(g); }
  else changed();
}
$('#askForm').addEventListener('submit', (e) => {
  e.preventDefault();
  applyRequest($('#askInput').value);
  $('#askInput').select();
});
for (const b of $$('#askChips button')) b.addEventListener('click', () => applyRequest(b.textContent));

// ---------- Styles (presets) ----------

function renderPresets() {
  const g = state.selected;
  const list = $('#presetList');
  list.innerHTML = '';
  const cur = g ? JSON.stringify(lookOf(g.settings)) : '';
  for (const p of allPresets()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.name;
    if (g && JSON.stringify(lookOf({ ...g.settings, ...presetValues(p, DEFAULT_SETTINGS), twilight: !!p.settings.twilight })) === cur) b.classList.add('on');
    b.addEventListener('click', () => {
      if (!state.selected) return;
      Object.assign(state.selected.settings, presetValues(p, DEFAULT_SETTINGS), { twilight: !!p.settings.twilight });
      syncControls();
      changed();
    });
    if (p.user) {
      const x = document.createElement('span');
      x.className = 'x';
      x.textContent = '×';
      x.title = 'Delete style';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        userPresets = userPresets.filter((o) => o.id !== p.id);
        save('hdr.presets', userPresets);
        if (defaultPresetId === p.id) { defaultPresetId = 'natural'; save('hdr.defaultPreset', defaultPresetId); }
        renderPresets();
      });
      b.append(x);
    }
    list.append(b);
  }
  const sel = $('#defaultPreset');
  sel.innerHTML = '';
  for (const p of allPresets()) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.append(o);
  }
  sel.value = defaultPresetId;
}
$('#savePresetBtn').addEventListener('click', () => {
  $('#savePresetForm').hidden = false;
  $('#savePresetBtn').hidden = true;
  $('#presetName').focus();
});
$('#savePresetForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#presetName').value.trim();
  if (!name || !state.selected) return;
  const look = lookOf(state.selected.settings);
  const settings = {};
  for (const [k, v] of Object.entries(look)) if (v !== DEFAULT_SETTINGS[k]) settings[k] = v;
  userPresets.push({ id: 'u' + Date.now(), name, settings, user: true });
  save('hdr.presets', userPresets);
  $('#presetName').value = '';
  $('#savePresetForm').hidden = true;
  $('#savePresetBtn').hidden = false;
  renderPresets();
  toast(`Saved style “${name}”. Pick it under “Style for new shots” to use it by default.`);
});
$('#defaultPreset').addEventListener('change', (e) => {
  defaultPresetId = e.target.value;
  save('hdr.defaultPreset', defaultPresetId);
});

// ---------- Compare interactions ----------

for (const b of $$('.seg button')) {
  b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    $$('.seg button').forEach((o) => o.classList.toggle('on', o === b));
    applySplit();
  });
}
{
  const frame = $('#frame');
  let dragging = false;
  const move = (e) => {
    const r = frame.getBoundingClientRect();
    state.split = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    applySplit();
  };
  frame.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'split') return;
    dragging = true;
    frame.setPointerCapture(e.pointerId);
    move(e);
  });
  frame.addEventListener('pointermove', (e) => { if (dragging) move(e); });
  frame.addEventListener('pointerup', () => { dragging = false; });
}
window.addEventListener('resize', layoutFrame);
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select')) return;
  const i = state.groups.indexOf(state.selected);
  if (e.key === 'ArrowDown' && i < state.groups.length - 1) { select(state.groups[i + 1]); e.preventDefault(); }
  if (e.key === 'ArrowUp' && i > 0) { select(state.groups[i - 1]); e.preventDefault(); }
});

// ---------- File input & drag/drop ----------

for (const id of ['#fileInput', '#fileInput2']) {
  $(id).addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
}
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; $('#dropOverlay').hidden = false; } });
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropOverlay').hidden = true; });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropOverlay').hidden = true;
  if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});

$('#groupMode').addEventListener('change', (e) => {
  state.groupMode = e.target.value;
  if (state.items.length) { regroup(); processAll(); }
});
$('#processAllBtn').addEventListener('click', processAll);
$('#clearBtn').addEventListener('click', () => {
  state.items = [];
  regroup();
});

async function loadSamples() {
  for (const b of ['#sampleBtn', '#sampleBtn2']) { $(b).disabled = true; $(b).textContent = 'Generating…'; }
  try {
    const { makeSamples } = await import('./sample.js');
    const items = await makeSamples();
    state.items.push(...items);
    regroup();
    toast('Loaded 2 sample shots (3 brackets each). The second is an exterior: try “Replace sky”.');
    processAll();
  } finally {
    for (const b of ['#sampleBtn', '#sampleBtn2']) { $(b).disabled = false; $(b).textContent = 'Try sample brackets'; }
  }
}
$('#sampleBtn').addEventListener('click', loadSamples);
$('#sampleBtn2').addEventListener('click', loadSamples);

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}
