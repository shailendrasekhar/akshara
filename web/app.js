// Akshara web prototype: PDF.js renders the pages, Kokoro (kokoro-js, in a
// worker) speaks them sentence by sentence, IndexedDB keeps the library.

import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.min.mjs";
import { pageText, splitSentences, speechText, rangeToItems, sentenceAt } from "./sentences.js";
import * as store from "./store.js";

pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const params = new URLSearchParams(location.search);

/** Tiny DOM builder: h("div", {class: "x"}, "text", child). Text is never parsed as HTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...children.filter((c) => c != null));
  return el;
}

const ICONS = {
  play: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 4.8v14.4a1 1 0 0 0 1.5.86l11.2-7.2a1 1 0 0 0 0-1.72L9.5 3.94A1 1 0 0 0 8 4.8z"/></svg>',
  pause: '<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1"/><rect x="14" y="4.5" width="4" height="15" rx="1"/></svg>',
  moon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 13.5A8 8 0 1 1 10.5 4a6.5 6.5 0 0 0 9.5 9.5z"/></svg>',
  sun: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></svg>',
  check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

let toastTimer = 0;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
}

/* =========================================================================
   Theme
   ========================================================================= */

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = $("#theme-btn");
  btn.innerHTML = theme === "dark" ? ICONS.sun : ICONS.moon;
  btn.setAttribute("aria-label", theme === "dark" ? "Switch to day reading" : "Switch to night reading");
}

function initTheme() {
  const saved = localStorage.getItem("ak-theme");
  const hour = new Date().getHours();
  setTheme(saved || (hour >= 6 && hour < 18 ? "light" : "dark"));   // like the desktop app
  $("#theme-btn").addEventListener("click", () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    localStorage.setItem("ak-theme", next);
    setTheme(next);
  });
}

/* =========================================================================
   Library
   ========================================================================= */

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const firstLetter = (title) => {
  const g = segmenter.segment(title.trim()).containing(0)?.segment || "·";
  return g.toLocaleUpperCase();
};
const coverClass = (id) => ["cover-soft", "cover-ink", "cover-sheet"][parseInt(id.slice(0, 2), 16) % 3];
/** How far through a book: page 1 is 0%, the last page 100%. */
const readPct = (b) => Math.min(100, Math.round(((b.lastPage - 1) / Math.max(1, b.pages - 1)) * 100));
const mb = (bytes) => `${Math.max(1, Math.round(bytes / 1e6))} MB`;   // decimal, like the sizes quoted in the dialog

function whenText(ts) {
  const days = Math.floor((startOfDay(Date.now()) - startOfDay(ts)) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }

async function renderLibrary() {
  const books = await store.listBooks();

  const cont = $("#continue");
  cont.hidden = books.length === 0;
  if (books.length) {
    const b = books[0];
    const cover = $("#continue-cover");
    cover.className = `cover serif ${coverClass(b.id)}`;
    cover.textContent = firstLetter(b.title);
    $("#continue-when").textContent = `Continue reading · last opened ${whenText(b.lastOpened)}`;
    $("#continue-title").textContent = b.title;
    $("#continue-author").textContent = b.author || "";
    const pct = readPct(b);
    $("#continue-fill").style.width = `${pct}%`;
    $("#continue-tick").style.left = `${pct}%`;
    $("#continue-pages").textContent = `Page ${b.lastPage} of ${b.pages}`;
    $("#continue-btn").onclick = () => openBook(b.id);
  }

  $("#shelf-label").textContent = `All books · ${books.length}`;
  $("#shelf-empty").hidden = books.length > 0;
  $("#grid").replaceChildren(...books.map((b) => {
    const pct = readPct(b);
    const status = b.lastPage <= 1 ? "Not started" : b.lastPage >= b.pages ? "Finished" : `Page ${b.lastPage} of ${b.pages}`;
    return h("div", { class: "book" },
      h("button", { class: "book-open", "aria-label": `Open ${b.title}`, onclick: () => openBook(b.id) },
        h("div", { class: `cover serif ${coverClass(b.id)}`, "aria-hidden": "true" }, firstLetter(b.title)),
        h("div", { class: "book-title" }, b.title),
        h("div", { class: "book-author" }, b.author || " "),
        h("div", { class: "progress-line" }, h("div", { class: "fill", style: `width:${pct}%` })),
        h("div", { class: "book-status" }, status)),
      h("button", {
        class: "book-remove", "aria-label": `Remove ${b.title} from this device`,
        onclick: async () => {
          if (!confirm(`Remove “${b.title}” from this device?`)) return;
          await store.removeBook(b.id);
          renderLibrary();
        },
      }, fromHTML(ICONS.close)));
  }));

  await renderWeek();
  $("#device-voice").textContent = localStorage.getItem("ak-voice-cached")
    ? `Voice downloaded · Kokoro, ${SIZE_MB[localStorage.getItem("ak-voice-cached")] || "?"} MB`
    : "Voice not downloaded yet";
  const bytes = books.reduce((sum, b) => sum + (b.size || 0), 0);
  $("#device-books").textContent = books.length
    ? `Books stored here · ${books.length}, ${mb(bytes)}` : "No books stored yet";
}

function fromHTML(html) {
  const t = document.createElement("template");
  t.innerHTML = html;   // only for our own static icon strings
  return t.content.firstChild;
}

async function renderWeek() {
  const now = new Date();
  const monday = new Date(now);
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const sessions = (await store.allSessions()).filter((s) => s.start >= monday.getTime());
  const perDay = Array(7).fill(0);
  for (const s of sessions) perDay[(new Date(s.start).getDay() + 6) % 7] += s.seconds;
  const total = perDay.reduce((a, b) => a + b, 0);
  const hours = Math.floor(total / 3600), mins = Math.round((total % 3600) / 60);
  const week = $("#week-total");
  week.replaceChildren(hours ? `${hours} h ${mins} m ` : `${mins} min `, h("small", {}, "focused"));
  const max = Math.max(25 * 60, ...perDay);
  $("#week-bars").replaceChildren(...perDay.map((s) => h("div", { style: `height:${Math.round((s / max) * 80)}px` })));
  const done = sessions.filter((s) => s.completed).length;
  $("#week-rounds").textContent = sessions.length
    ? `${done} of ${sessions.length} focus rounds finished` : "Start a focus round from the reader.";
}

async function openFile(file) {
  if (!file) return;
  if (!(file.type === "application/pdf" || /\.pdf$/i.test(file.name))) return toast("That file isn't a PDF.");
  try {
    const buf = await file.arrayBuffer();
    const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))]
      .slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
    if (!(await store.getBook(id))) {
      const task = pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) });
      const doc = await task.promise;
      const info = (await doc.getMetadata().catch(() => null))?.info || {};
      const fileTitle = file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").trim();
      const metaTitle = (info.Title || "").trim();
      const usable = metaTitle && !/^(microsoft word|untitled)|\.(docx?|tex|pdf|indd)$/i.test(metaTitle);
      const book = {
        id, title: usable ? metaTitle : fileTitle, author: (info.Author || "").trim(),
        pages: doc.numPages, lastPage: 1, size: file.size, addedAt: Date.now(), lastOpened: Date.now(),
      };
      await task.destroy();
      await store.addBook(book, new Blob([buf], { type: "application/pdf" }));
      store.persist();
    }
    await openBook(id);
  } catch (err) {
    console.error(err);
    toast(`Couldn't open that PDF: ${err.message}`);
  }
}

/* =========================================================================
   Reader: pages
   ========================================================================= */

const R = {
  book: null, task: null, doc: null, pages: [], models: new Map(), modelCache: new Map(),
  base: null, scale: 1, fit: true, zoom: 1, current: 0, layoutToken: 0, userScrollAt: 0,
};

async function openBook(id) {
  const book = await store.getBook(id);
  const blob = await store.getFile(id);
  if (!book || !blob) return toast("That book is no longer stored in this browser.");
  stopPlayback();
  if (R.task) await R.task.destroy();
  R.models.clear();
  R.modelCache.clear();
  R.book = book;
  R.task = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
  R.doc = await R.task.promise;
  R.base = (await R.doc.getPage(1)).getViewport({ scale: 1 });
  showScreen("reader");
  if (location.hash !== `#book/${id}`) history.pushState(null, "", `#book/${id}`);
  document.title = `${book.title} · Akshara`;
  $("#doc-name").textContent = book.title;
  $("#doc-author").textContent = book.author || "";
  $("#page-total").textContent = `/ ${book.pages}`;
  $("#page-input").max = book.pages;
  R.current = Math.min(book.pages, Math.max(1, book.lastPage)) - 1;
  layout();
  resetNowReading();
  store.updateBook(id, { lastOpened: Date.now() });
  // Voice already downloaded: load it now so pressing play starts speaking within a second or two.
  if (voice.choice === "neural" && voice.status === "none" && localStorage.getItem("ak-voice-cached") === voice.dtype) loadNeural();
}

function computeScale() {
  const avail = $("#pages").clientWidth - (matchMedia("(max-width: 900px)").matches ? 16 : 48);
  const fit = Math.max(0.4, Math.min(3, avail / R.base.width));
  return R.fit ? fit : R.zoom;
}

function layout() {
  const keep = R.current;
  R.layoutToken++;
  R.scale = computeScale();
  $("#zoom-label").textContent = R.fit ? "Fit width" : `${Math.round(R.scale * 100)}%`;
  const w = Math.floor(R.base.width * R.scale), ht = Math.floor(R.base.height * R.scale);
  R.pages = [];
  const nodes = [];
  for (let i = 0; i < R.doc.numPages; i++) {
    const div = h("div", { class: "page", "data-index": i, style: `width:${w}px;height:${ht}px;--scale-factor:${R.scale}` });
    nodes.push(div);
    R.pages.push({ div, rendered: false, rendering: null, textDivs: null, hlDivs: [] });
  }
  $("#pages").replaceChildren(...nodes);
  goToPage(keep, true);
  renderAround();
}

function goToPage(i, instant = false) {
  if (!R.pages.length) return;
  i = Math.max(0, Math.min(R.pages.length - 1, i));
  const box = $("#pages");
  box.scrollTo({ top: R.pages[i].div.offsetTop - 24, behavior: instant ? "instant" : "smooth" });
  setCurrent(i);
}

/** A page turn the reader asked for: reading stops pulling the view back for a few seconds. */
function turnPage(i) {
  R.userScrollAt = Date.now();
  goToPage(i);
}

function setCurrent(i) {
  if (i === R.current && $("#page-input").value == i + 1) return;
  R.current = i;
  $("#page-input").value = i + 1;
  $("#prev-page").disabled = i === 0;
  $("#next-page").disabled = i === R.pages.length - 1;
  clearTimeout(setCurrent.saveTimer);
  setCurrent.saveTimer = setTimeout(() => {
    if (R.book) store.updateBook(R.book.id, { lastPage: i + 1, lastOpened: Date.now() });
  }, 800);
}

function pageAtViewportMiddle() {
  const box = $("#pages");
  const mid = box.scrollTop + box.clientHeight / 2;
  let lo = 0, hi = R.pages.length - 1;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (R.pages[m].div.offsetTop <= mid) lo = m; else hi = m - 1;
  }
  return lo;
}

let scrollRaf = 0, renderTimer = 0;
function onScroll() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (R.pages.length) setCurrent(pageAtViewportMiddle());
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderAround, 60);
  });
}

function renderAround() {
  const c = R.current;
  for (let i = c - 1; i <= c + 2; i++) if (R.pages[i]) renderPage(i);
  R.pages.forEach((p, i) => { if (p.rendered && (i < c - 3 || i > c + 4)) releasePage(i); });
}

function releasePage(i) {
  const p = R.pages[i];
  p.div.replaceChildren();
  p.rendered = false;
  p.textDivs = null;
  p.hlDivs = [];
}

function renderPage(i) {
  const p = R.pages[i];
  if (p.rendered || p.rendering) return;
  const token = R.layoutToken;
  const scale = R.scale;
  p.rendering = (async () => {
    const page = await R.doc.getPage(i + 1);
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = h("canvas", { width: Math.floor(viewport.width * dpr), height: Math.floor(viewport.height * dpr) });
    await page.render({
      canvasContext: canvas.getContext("2d"), viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    }).promise;
    const model = await pageModel(i);
    const layer = h("div", { class: "textLayer" });
    const textLayer = new pdfjs.TextLayer({ textContentSource: model.content, container: layer, viewport });
    await textLayer.render();
    if (token !== R.layoutToken) return;
    p.div.style.width = `${Math.floor(viewport.width)}px`;
    p.div.style.height = `${Math.floor(viewport.height)}px`;
    p.div.replaceChildren(canvas, layer);
    p.textDivs = textLayer.textDivs;
    p.rendered = true;
    applyHighlight(i);
  })().catch((err) => console.warn(`page ${i + 1}:`, err)).finally(() => { p.rendering = null; });
}

/** Text, sentences and item map for a page (cached). */
function pageModel(i) {
  if (!R.models.has(i)) {
    R.models.set(i, (async () => {
      const page = await R.doc.getPage(i + 1);
      const content = await page.getTextContent();
      const items = content.items.filter((it) => it.str !== undefined);
      const { text, spans, breaks } = pageText(items);
      const sentences = splitSentences(text, breaks).map((r) => ({ ...r, say: speechText(text, r) }));
      const model = { content, items, text, spans, sentences };
      R.modelCache.set(i, model);
      return model;
    })());
  }
  return R.models.get(i);
}

/* ---------- highlight ---------- */

let hl = null;   // {page, idx}

function setHighlight(page, idx) {
  clearHighlight();
  hl = { page, idx };
  applyHighlight(page);
  follow();
}

function clearHighlight() {
  if (!hl) return;
  const p = R.pages[hl.page];
  if (p) {
    for (const [div, str] of p.hlDivs) div.textContent = str;
    p.hlDivs = [];
    p.div.querySelectorAll(".ak-band").forEach((b) => b.remove());
  }
  hl = null;
}

/**
 * One continuous band per line under the highlighted text, like a highlighter
 * pen. Per-span backgrounds would leave gaps where justified text spreads the words.
 */
function drawBands(p) {
  p.div.querySelectorAll(".ak-band").forEach((b) => b.remove());
  const base = p.div.getBoundingClientRect();
  const rects = [...p.div.querySelectorAll(".ak-hl")]
    .flatMap((s) => [...s.getClientRects()])
    .filter((r) => r.width > 0 && r.height > 0)
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const lines = [];
  for (const r of rects) {
    const line = lines.find((l) => Math.abs((l.top + l.bottom) / 2 - (r.top + r.bottom) / 2) < r.height / 2);
    if (line) Object.assign(line, { left: Math.min(line.left, r.left), right: Math.max(line.right, r.right), top: Math.min(line.top, r.top), bottom: Math.max(line.bottom, r.bottom) });
    else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
  }
  const layer = p.div.querySelector(".textLayer");
  for (const l of lines) {
    p.div.insertBefore(h("div", {
      class: "ak-band", "aria-hidden": "true",
      style: `left:${l.left - base.left - 2}px;top:${l.top - base.top}px;width:${l.right - l.left + 4}px;height:${l.bottom - l.top}px`,
    }), layer);
  }
}

function applyHighlight(i) {
  if (!hl || hl.page !== i) return;
  const p = R.pages[i], model = R.modelCache.get(i);
  if (!p?.rendered || !model) return;
  const sentence = model.sentences[hl.idx];
  if (!sentence) return;
  for (const { item, from, to } of rangeToItems(model.spans, sentence)) {
    const div = p.textDivs[item];
    if (!div) continue;
    const str = model.items[item].str;
    div.replaceChildren(str.slice(0, from), h("span", { class: "ak-hl" }, str.slice(from, to)), str.slice(to));
    p.hlDivs.push([div, str]);
  }
  drawBands(p);
}

/** Keep the spoken sentence in view, unless the reader has scrolled away on purpose. */
function follow() {
  if (!hl || Date.now() - R.userScrollAt < 6000) return;
  const p = R.pages[hl.page];
  const mark = p?.rendered && p.div.querySelector(".ak-hl");
  const box = $("#pages");
  if (!mark) { if (hl.page !== R.current) goToPage(hl.page); return; }
  const r = mark.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (r.top < b.top + 40 || r.bottom > b.bottom - 40) {
    box.scrollBy({ top: r.top - b.top - box.clientHeight / 3, behavior: "smooth" });
  }
}

/* =========================================================================
   Voice: Kokoro in a worker, or the system voice
   ========================================================================= */

// Download sizes. Measured in Edge on a 16-thread desktop: fp32 runs at 2.4× real time on
// WebGPU and 1.15× on the processor; q8 is smaller but only 0.64× on the processor; fp16
// returned NaNs (silence) for some sentences, so it is not offered.
const SIZE_MB = { fp32: 326, q8: 92, fp16: 163 };
const PHONE = /Android|iPhone|iPad|Mobi/i.test(navigator.userAgent);

const voice = {
  choice: localStorage.getItem("ak-voice"),   // "neural" | "system" | null (not asked yet)
  status: "none",                              // none | loading | ready | error
  device: null, dtype: null, loadMs: 0, isolated: false, error: "",
  gpuFault: localStorage.getItem("ak-webgpu-fault") || "",   // why WebGPU isn't used here
  progress: { loaded: 0, total: 0 },
  worker: null, ready: null, waiters: new Map(), nextId: 1,
  systemMeanwhile: false,
  stats: { sentences: [], gaps: [], firstAudioMs: null, bad: 0, dropped: [] },
};

async function detectDevice() {
  if (params.get("device")) return params.get("device");
  let adapter = null;
  // Asking for high performance is ignored by Edge on Windows (it hands out the GPU the
  // browser runs on), but other browsers may honour it.
  try { adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" }); } catch { /* no WebGPU */ }
  if (!adapter) return "wasm";
  const info = adapter.info || {};
  voice.gpuName = [info.vendor, info.architecture, info.description].filter(Boolean).join(" ") || "unknown GPU";
  // Skip only the graphics chip that failed the voice check before. A different one
  // (say, after setting the browser to use the dedicated GPU) is tested afresh.
  if (voice.gpuFault && localStorage.getItem("ak-webgpu-fault-gpu") === voice.gpuName) return "wasm";
  voice.gpuFault = "";
  return "webgpu";
}

/** Load Kokoro in a worker. If WebGPU gives faulty audio, fall back to the processor. */
function loadNeural() {
  if (voice.worker) return voice.ready;
  voice.status = "loading";
  voice.error = "";
  let resolve, reject;
  voice.ready = new Promise((res, rej) => { resolve = res; reject = rej; });
  voice.ready.catch(() => {});

  const start = () => {
    const worker = new Worker("tts-worker.js", { type: "module" });
    voice.worker = worker;
    worker.onmessage = ({ data: m }) => {
      if (worker !== voice.worker) return;     // a worker we have replaced
      if (m.type === "progress") {
        // files are discovered one by one, so the running total starts tiny: use the known model size
        if (!voice.switching) voice.progress = { loaded: m.loaded, total: Math.max(m.total, (SIZE_MB[voice.dtype] || 0) * 1e6) };
      } else if (m.type === "ready") {
        Object.assign(voice, { status: "ready", switching: false, loadMs: m.loadMs, warmupMs: m.warmupMs, isolated: m.isolated, threads: m.threads });
        localStorage.setItem("ak-voice-cached", voice.dtype);
        resolve();
      } else if (m.type === "load-error" && m.reason === "bad-output" && voice.device === "webgpu" && !params.get("device")) {
        // Seen on an AMD Vega iGPU: WebGPU returns noise. Use the processor, now and next time.
        worker.terminate();
        voice.gpuFault = m.message;
        localStorage.setItem("ak-webgpu-fault", m.message);
        localStorage.setItem("ak-webgpu-fault-gpu", voice.gpuName || "");
        voice.device = "wasm";
        voice.switching = true;   // same model files, already downloaded: only a reload
        start();
      } else if (m.type === "load-error") {
        worker.terminate();
        Object.assign(voice, { status: "error", error: m.message, worker: null });
        reject(new Error(m.message));
      } else if (m.type === "dropped") {
        voice.stats.dropped.push({ ms: m.ms, chars: m.chars });   // time a cancelled job kept the voice busy
      } else if (m.type === "audio" || m.type === "error") {
        const w = voice.waiters.get(m.id);
        voice.waiters.delete(m.id);
        if (m.type === "audio") w?.resolve(m); else w?.reject(new Error(m.message));
      }
      updateVoiceUI();
    };
    worker.onerror = (e) => {
      if (worker !== voice.worker) return;
      Object.assign(voice, { status: "error", error: e.message || "the voice worker failed", worker: null });
      updateVoiceUI();
      reject(new Error(voice.error));
    };
    worker.postMessage({ type: "load", device: voice.device, dtype: voice.dtype, voice: player.voice });
  };
  start();
  updateVoiceUI();
  return voice.ready;
}

function cancelNeuralDownload() {
  voice.worker?.terminate();
  Object.assign(voice, { worker: null, ready: null, status: "none", progress: { loaded: 0, total: 0 } });
}

function synth(text, generation) {
  const id = voice.nextId++;
  return new Promise((resolve, reject) => {
    voice.waiters.set(id, { resolve, reject, generation });
    voice.worker.postMessage({ type: "speak", id, text, voice: player.voice, speed: player.speed, generation });
  });
}

/** Tell the worker to drop queued work, and settle the promises waiting on it. */
function cancelGeneration() {
  player.generation++;
  voice.worker?.postMessage({ type: "cancel", generation: player.generation });
  for (const [id, w] of voice.waiters) {
    if (w.generation < player.generation) { w.resolve(null); voice.waiters.delete(id); }
  }
  player.pending.clear();
}

function speedLine() {
  const recent = voice.stats.sentences.slice(-6);
  if (!recent.length) return "";
  const audio = recent.reduce((s, x) => s + x.seconds, 0), made = recent.reduce((s, x) => s + x.ms, 0) / 1000;
  const ratio = audio / made;
  return ratio >= 1
    ? `Speech is ready ${ratio.toFixed(1)}× faster than it is spoken.`
    : `Speech is made at ${ratio.toFixed(1)}× speaking speed, so expect pauses between sentences.`;
}

function updateVoiceUI() {
  const status = $("#voice-status");
  if (voice.choice === "system") status.textContent = "Your device's system voice.";
  else if (voice.status === "loading") {
    const { loaded, total } = voice.progress;
    const verb = localStorage.getItem("ak-voice-cached") === voice.dtype ? "Loading" : "Downloading";
    status.textContent = voice.switching ? "The graphics chip gave faulty audio; moving the voice to the processor…"
      : !total ? "Loading Kokoro…"
      : loaded >= total ? "Checking the voice…"
      : `${verb} Kokoro · ${mb(loaded)} of ${mb(total)}`;
  } else if (voice.status === "ready") {
    status.textContent = voice.device === "webgpu"
      ? `Kokoro, running on the graphics chip (WebGPU: ${voice.gpuName}).`
      : `Kokoro, running on this device's processor (WebAssembly${voice.isolated ? "" : ", one thread"}).`
        + (voice.gpuFault ? ` WebGPU gave faulty audio on this graphics chip (${localStorage.getItem("ak-webgpu-fault-gpu") || "unknown"}). If the computer has a second, dedicated GPU, set the browser to use it in Windows graphics settings.` : "");
  } else if (voice.status === "error") status.textContent = `The neural voice failed to load (${voice.error}). Using the system voice.`;
  else status.textContent = "The voice loads the first time you press play.";
  $("#voice-speed").textContent = voice.choice === "system" ? "" : speedLine();
  $("#voice-select").disabled = voice.choice === "system";

  // dialog progress
  const { loaded, total } = voice.progress;
  const pct = total ? (loaded / total) * 100 : 0;
  $("#download-fill").style.width = `${pct}%`;
  $("#download-tick").style.left = `${pct}%`;
  $("#download-count").textContent = voice.switching ? "Moving to the processor…"
    : !total ? "Starting…" : loaded >= total ? "Checking the voice…" : `${mb(loaded)} of ${mb(total)}`;
  if (voice.status === "ready" && $("#voice-dialog").open && !$("#download").hidden) closeVoiceDialog(true);
  if (voice.status === "error" && $("#voice-dialog").open) {
    $("#download").hidden = true;
    $("#device-line").innerHTML = `${ICONS.info}<span></span>`;
    $("#device-line span").textContent = `The voice couldn't load: ${voice.error}`;
  }
}

/* ---------- first-run dialog ---------- */

let dialogResolve = null;

function openVoiceDialog() {
  const dlg = $("#voice-dialog");
  const neural = voice.choice !== "system";
  $(`input[name=voice-kind][value=${neural ? "neural" : "system"}]`).checked = true;
  $("#neural-size").textContent = `${SIZE_MB[voice.dtype] ?? "?"} MB, once. Natural speech, made on your device.`;
  const line = $("#device-line");
  line.innerHTML = voice.device === "webgpu"
    ? `${ICONS.check}<span>This browser has WebGPU. Akshara checks the voice sounds right on your graphics chip, and uses the processor if it does not.</span>`
    : `${ICONS.info}<span>${voice.gpuFault ? "WebGPU gave faulty audio on this graphics chip" : "No WebGPU in this browser"}, so the voice runs on the processor. A recent computer keeps up; older ones and phones pause between sentences.</span>`;
  $("#download").hidden = voice.status !== "loading";
  syncDialogButtons();
  dlg.showModal();
  return new Promise((resolve) => { dialogResolve = resolve; });
}

function syncDialogButtons() {
  const kind = $("input[name=voice-kind]:checked").value;
  const go = $("#voice-go");
  if (voice.status === "loading") {
    go.textContent = "Start with system voice";
    go.className = "btn btn-line btn-lg";
  } else {
    go.textContent = kind === "neural" ? "Download and start" : "Start reading";
    go.className = "btn btn-ink btn-lg";
  }
}

function closeVoiceDialog(ok) {
  const dlg = $("#voice-dialog");
  if (dlg.open) dlg.close();
  dialogResolve?.(ok);
  dialogResolve = null;
}

function initVoiceDialog() {
  $$("input[name=voice-kind]").forEach((r) => r.addEventListener("change", syncDialogButtons));
  $("#voice-go").addEventListener("click", () => {
    const kind = $("input[name=voice-kind]:checked").value;
    if (voice.status === "loading") {          // "Start with system voice" while downloading
      voice.systemMeanwhile = true;
      return closeVoiceDialog(true);
    }
    voice.choice = kind;
    localStorage.setItem("ak-voice", kind);
    voice.systemMeanwhile = false;
    if (kind === "system" || voice.status === "ready") { updateVoiceUI(); return closeVoiceDialog(true); }
    loadNeural();
    $("#download").hidden = false;
    syncDialogButtons();
  });
  $("#voice-cancel").addEventListener("click", () => {
    if (voice.status === "loading") cancelNeuralDownload();
    if (voice.status !== "ready" && voice.choice === "neural" && !voice.systemMeanwhile) {
      voice.choice = null;
      localStorage.removeItem("ak-voice");
    }
    closeVoiceDialog(false);
  });
  $("#voice-dialog").addEventListener("cancel", (e) => { e.preventDefault(); $("#voice-cancel").click(); });
  $("#voice-change").addEventListener("click", async () => {
    stopPlayback();
    voice.systemMeanwhile = false;
    await openVoiceDialog();
    updateVoiceUI();
  });
}

/* =========================================================================
   Player
   ========================================================================= */

const player = {
  state: "idle",            // idle | playing | paused
  cursor: null,             // {page, idx} being spoken
  run: 0,                   // bumped on stop/jump: older loops exit
  generation: 0,            // tag for worker jobs; bumped to cancel queued ones
  pending: new Map(),       // "page:idx" -> Promise<{buffer, seconds} | null>
  ctx: null, stopCurrent: null, lastEnd: 0,
  speed: Number(localStorage.getItem("ak-speed")) || 1,
  voice: localStorage.getItem("ak-voice-name") || "af_heart",
};
const keyOf = (c) => `${c.page}:${c.idx}`;

async function nextCursor(c) {
  const model = await pageModel(c.page);
  if (c.idx + 1 < model.sentences.length) return { page: c.page, idx: c.idx + 1 };
  return firstSentenceFrom(c.page + 1);
}

async function prevCursor(c) {
  if (c.idx > 0) return { page: c.page, idx: c.idx - 1 };
  for (let p = c.page - 1; p >= 0; p--) {
    const n = (await pageModel(p)).sentences.length;
    if (n) return { page: p, idx: n - 1 };
  }
  return null;
}

async function firstSentenceFrom(page) {
  for (let p = page; p < (R.doc?.numPages || 0); p++) {
    if ((await pageModel(p)).sentences.length) return { page: p, idx: 0 };
  }
  return null;
}

/**
 * Synthesize text into an AudioBuffer, recording how long it took. Resolves
 * null if cancelled, or {bad, text} if the worker found the audio faulty.
 */
function synthBuffer(text, gen) {
  return synth(text, gen).then((m) => {
    if (!m) return null;
    const seconds = m.samples.length / m.sampleRate;
    voice.stats.sentences.push({ ms: m.ms, seconds, chars: text.length });
    updateVoiceUI();
    if (m.bad) return { bad: m.bad, text };
    const buffer = player.ctx.createBuffer(1, m.samples.length, m.sampleRate);
    buffer.copyToChannel(m.samples, 0);
    return { buffer, seconds };
  });
}

/**
 * Audio for a sentence, as a list of pieces (promises); also queues the next
 * two sentences, so speech need not wait on synthesis when it can keep up.
 * `fresh`: nothing is ready yet, so start with a short piece.
 */
async function audioFor(cursor, fresh) {
  const gen = player.generation;   // a jump or speed change while this runs makes it stale
  let c = cursor;
  for (let ahead = 0; ahead < 3 && c; ahead++) {
    const key = keyOf(c);
    if (!player.pending.has(key)) {
      const s = (await pageModel(c.page)).sentences[c.idx];
      if (gen !== player.generation) return null;
      if (!player.pending.has(key)) {
        player.pending.set(key, piecesOf(s.say, fresh && ahead === 0).map((text) => synthBuffer(text, gen)));
      }
    }
    c = await nextCursor(c);
    if (gen !== player.generation) return null;
  }
  return player.pending.get(keyOf(cursor)) ?? null;
}

/**
 * How to cut a sentence's audio. The highlight always covers the whole
 * sentence; only synthesis is split, at clause breaks.
 * - Fresh start: a short first clause, so speech starts sooner.
 * - On the processor: clause-sized pieces throughout, so a jump never waits
 *   long on a job already running, and any pauses fall at commas.
 */
function piecesOf(text, fresh) {
  const onCpu = voice.device === "wasm";
  if (!fresh && !onCpu) return [text];
  const firstMin = fresh ? 24 : 45, restMin = onCpu ? 45 : 90;
  if (text.length < (fresh ? 80 : 90)) return [text];
  const parts = text.split(/(?<=[,;:—])\s+/);
  const pieces = [];
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur} ${part}` : part;
    if (cur.length >= (pieces.length ? restMin : firstMin)) { pieces.push(cur); cur = ""; }
  }
  if (cur) {
    if (pieces.length && cur.length < 24) pieces[pieces.length - 1] += ` ${cur}`;
    else pieces.push(cur);
  }
  return pieces;
}

function ensureAudio() {
  player.ctx ||= new AudioContext();
  if (player.ctx.state === "suspended") player.ctx.resume();
}

async function engineFor() {
  if (voice.choice === "system" || voice.status === "error") return "system";
  if (voice.status === "ready") return "neural";
  loadNeural();
  if (voice.systemMeanwhile) return "system";
  setStatus("Loading the voice…");
  try { await voice.ready; } catch { /* falls back below */ }
  return voice.status === "ready" ? "neural" : "system";
}

async function play(from) {
  if (!R.doc) return;
  ensureAudio();   // before any await, while the click still counts as a user gesture (Safari)
  if (!voice.choice || (voice.choice === "neural" && voice.status === "none" && !localStorage.getItem("ak-voice-cached"))) {
    if (!(await openVoiceDialog())) return;
  }
  stopPlayback(false);
  const run = player.run;
  player.cursor = from || (await firstSentenceFrom(R.current));
  if (!player.cursor) return toast("No text on this page to read. It may be a scanned image.");
  setState("playing");
  voice.stats.requestedAt = performance.now();
  voice.stats.firstAudioMs = null;
  let first = true;
  try {
    while (player.run === run && player.cursor) {
      const c = player.cursor;
      const model = await pageModel(c.page);
      const s = model.sentences[c.idx];
      setHighlight(c.page, c.idx);
      showNowReading(c, model);
      const engine = await engineFor();
      if (player.run !== run) break;
      if (player.state === "playing") setStatus(`Reading page ${c.page + 1} — Space pauses`);
      if (engine === "neural") {
        const parts = await audioFor(c, !player.pending.has(keyOf(c)));
        if (player.run !== run) break;
        if (!parts) continue;                      // a speed or voice change: ask again
        let stale = false;
        for (const part of parts) {
          const audio = await part;
          if (player.run !== run) break;
          if (!audio) { stale = true; break; }   // regenerated after a speed or voice change
          if (audio.bad) {
            // Never play noise: say this piece with the system voice instead.
            if (!voice.stats.bad++) toast(`The neural voice went wrong on a sentence (${audio.bad}), so the system voice read it.`);
            await speakSystem(audio.text);
          } else {
            if (first) { voice.stats.firstAudioMs = performance.now() - voice.stats.requestedAt; first = false; }
            else if (player.lastEnd) voice.stats.gaps.push(performance.now() - player.lastEnd);
            await playBuffer(audio.buffer);
          }
          if (player.run !== run) break;
        }
        if (player.run !== run) break;
        if (stale) continue;
      } else {
        await speakSystem(s.say);
      }
      if (player.run !== run) break;
      player.pending.delete(keyOf(c));
      player.cursor = await nextCursor(c);
    }
  } catch (err) {
    console.error(err);
    toast(`Reading stopped: ${err.message}`);
  }
  if (player.run === run) {
    player.cursor = null;
    setState("idle");
    clearHighlight();
    setStatus("Finished. Double-click a sentence to read from there");
  }
}

function playBuffer(buffer) {
  return new Promise((resolve) => {
    const src = player.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(player.ctx.destination);
    src.onended = () => { player.lastEnd = performance.now(); player.stopCurrent = null; resolve(); };
    player.stopCurrent = () => { src.onended = null; try { src.stop(); } catch { /* not started */ } resolve(); };
    src.start();
  });
}

let systemVoice = null;
function speakSystem(text) {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) { toast("This browser has no system voice."); return resolve(); }
    systemVoice ||= speechSynthesis.getVoices().find((v) => v.lang.startsWith("en") && v.localService)
      || speechSynthesis.getVoices().find((v) => v.lang.startsWith("en")) || null;
    const u = new SpeechSynthesisUtterance(text);
    u.voice = systemVoice;
    u.lang = systemVoice?.lang || "en-US";
    u.rate = player.speed;
    u.onend = u.onerror = () => { player.stopCurrent = null; resolve(); };
    player.stopCurrent = () => { u.onend = u.onerror = null; resolve(); };
    speechSynthesis.speak(u);
  });
}

function stopPlayback(reset = true) {
  player.run++;
  cancelGeneration();
  player.stopCurrent?.();
  player.stopCurrent = null;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (player.ctx?.state === "suspended") player.ctx.resume();
  if (reset) {
    player.cursor = null;
    setState("idle");
    clearHighlight();
    setStatus("Double-click a sentence to read from there");
  }
}

async function togglePause() {
  if (player.state === "playing") {
    setState("paused");
    await player.ctx?.suspend();
    if ("speechSynthesis" in window) speechSynthesis.pause();
    setStatus("Paused — Space resumes");
  } else if (player.state === "paused") {
    setState("playing");
    await player.ctx?.resume();
    if ("speechSynthesis" in window) speechSynthesis.resume();
    setStatus(`Reading page ${(player.cursor?.page ?? R.current) + 1} — Space pauses`);
  } else {
    play();
  }
}

async function jump(direction) {
  if (!player.cursor) return play();
  const target = direction > 0 ? await nextCursor(player.cursor) : await prevCursor(player.cursor);
  if (target) play(target);
}

function setSpeed(speed) {
  player.speed = speed;
  localStorage.setItem("ak-speed", speed);
  $$(".speeds .speed").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === speed)));
  $("#speed-cycle").textContent = `${speed}×`;
  $("#speed-cycle").setAttribute("aria-label", `Speed, ${speed} times`);
  if (player.state !== "idle") cancelGeneration();   // later sentences are regenerated at the new speed
}

function setState(state) {
  player.state = state;
  const btn = $("#play-btn");
  btn.innerHTML = state === "playing" ? ICONS.pause : ICONS.play;
  btn.setAttribute("aria-label", state === "playing" ? "Pause" : state === "paused" ? "Resume" : "Play");
  $("#stop-btn").disabled = state === "idle";
}

function setStatus(text) { $("#player-status").textContent = text; }

/* ---------- now reading ---------- */

function resetNowReading() {
  $$("[data-np=sentence]").forEach((el) => { el.textContent = "Press play, or double-click any sentence on the page to start there."; });
  $$("[data-np=next], [data-np=where]").forEach((el) => { el.textContent = ""; });
  $$("[data-np=ticks]").forEach((el) => el.replaceChildren());
}

async function showNowReading(c, model) {
  const s = model.sentences[c.idx];
  $$("[data-np=sentence]").forEach((el) => { el.textContent = s.say; });
  const next = await nextCursor(c);
  const nextText = next ? (await pageModel(next.page)).sentences[next.idx].say : "";
  $$("[data-np=next]").forEach((el) => {
    el.textContent = nextText ? `Next: ${nextText.length > 110 ? `${nextText.slice(0, 108)}…` : nextText}` : "";
  });
  const n = model.sentences.length;
  const shown = Math.min(n, 44);
  const ticks = Array.from({ length: shown }, (_, k) => {
    const idx = Math.floor((k * n) / shown);
    const nextIdx = Math.floor(((k + 1) * n) / shown);
    const cls = c.idx >= idx && c.idx < nextIdx ? "now" : idx < c.idx ? "done" : "";
    return cls;
  });
  $$("[data-np=ticks]").forEach((el) => el.replaceChildren(...ticks.map((cls) => h("span", { class: cls }))));
  const charsLeft = model.sentences.slice(c.idx).reduce((sum, x) => sum + x.say.length, 0);
  const st = voice.stats.sentences;
  const cps = st.length ? st.reduce((a, x) => a + x.chars, 0) / st.reduce((a, x) => a + x.seconds, 0) : 15 * player.speed;
  const minutes = Math.max(1, Math.round(charsLeft / cps / 60));
  $$("[data-np=where]").forEach((el) => {
    el.textContent = `Sentence ${c.idx + 1} of ${n} · about ${minutes} min left on this page`;
  });
}

/* =========================================================================
   Focus timer
   ========================================================================= */

const FOCUS_S = Number(params.get("focus")) || 25 * 60;
const focus = { phase: "focus", round: 1, total: FOCUS_S, remaining: FOCUS_S, running: false, focused: 0, started: 0, last: 0, timer: 0 };
const RING = 2 * Math.PI * 48;

function focusRender() {
  const r = Math.ceil(focus.remaining);
  const text = `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
  $("#focus-time").textContent = text;
  $("#focus-chip").textContent = text;
  $("#focus-chip").setAttribute("aria-label", `Focus timer, ${text} left`);
  $("#ring-fill").style.strokeDashoffset = String(RING * (1 - focus.remaining / focus.total));
  $(".ring").classList.toggle("break", focus.phase !== "focus");
  $("#focus-round").textContent = focus.phase === "focus" ? `Round ${focus.round} of 4` : focus.phase === "long" ? "Long break" : "Short break";
  $("#focus-toggle").textContent = focus.running ? "Pause" : focus.remaining < focus.total ? "Resume" : "Start";
}

function focusToggle() {
  if (focus.running) {
    focus.running = false;
    clearInterval(focus.timer);
  } else {
    focus.running = true;
    focus.started ||= Date.now();
    focus.last = Date.now();
    focus.timer = setInterval(focusTick, 250);
  }
  focusRender();
}

function focusTick() {
  const now = Date.now();
  const dt = (now - focus.last) / 1000;   // only running time counts, so pauses aren't logged as focus
  focus.last = now;
  focus.remaining = Math.max(0, focus.remaining - dt);
  if (focus.phase === "focus") focus.focused += dt;
  if (focus.remaining <= 0) focusFinish(true);
  focusRender();
}

async function focusFinish(completed) {
  clearInterval(focus.timer);
  focus.running = false;
  if (focus.phase === "focus" && focus.focused >= 30) {
    await store.addSession({ start: focus.started, end: Date.now(), seconds: Math.round(focus.focused), completed, bookId: R.book?.id || null });
  }
  if (focus.phase === "focus") {
    if (completed) toast(focus.round % 4 === 0 ? "Four rounds done. Take a long break." : "Focus round done. Take five.");
    focus.phase = focus.round % 4 === 0 ? "long" : "break";
    focus.total = focus.phase === "long" ? 15 * 60 : 5 * 60;
  } else {
    focus.phase = "focus";
    focus.round = (focus.round % 4) + 1;
    focus.total = FOCUS_S;
  }
  Object.assign(focus, { remaining: focus.total, focused: 0, started: 0 });
  focusRender();
}

/* =========================================================================
   Screens, input
   ========================================================================= */

function showScreen(name) {
  document.body.dataset.screen = name;
  $("#library").hidden = name !== "library";
  $("#reader").hidden = name !== "reader";
  if (name === "library") {
    stopPlayback();
    document.title = "Akshara";
    renderLibrary();
  }
}

/** The URL says what is on screen: #book/<id> or the library. Back and Forward work through this. */
async function route() {
  const m = location.hash.match(/^#book\/(\w+)$/);
  if (m && (await store.getBook(m[1]))) {
    if (R.book?.id !== m[1] || document.body.dataset.screen !== "reader") await openBook(m[1]);
  } else {
    showScreen("library");
  }
}

function initInput() {
  $$(".open-pdf").forEach((b) => b.addEventListener("click", () => $("#file-input").click()));
  $("#file-input").addEventListener("change", (e) => { openFile(e.target.files[0]); e.target.value = ""; });
  addEventListener("hashchange", route);   // the home link is a plain #library link

  // drag and drop anywhere
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("#drop-overlay").hidden = false; } });
  addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; $("#drop-overlay").hidden = true; } });
  addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    $("#drop-overlay").hidden = true;
    openFile(e.dataTransfer.files[0]);
  });

  // pages
  const box = $("#pages");
  box.addEventListener("scroll", onScroll, { passive: true });
  // The reader moving the view themselves (wheel, touch, scrollbar, keys): stop following the voice for a while.
  const userScrolled = () => { R.userScrollAt = Date.now(); };
  for (const type of ["wheel", "touchmove", "pointerdown"]) box.addEventListener(type, userScrolled, { passive: true });
  addEventListener("keydown", (e) => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(e.key)) userScrolled(); });
  box.addEventListener("dblclick", async (e) => {
    const pageEl = e.target.closest(".page");
    if (!pageEl) return;
    const i = Number(pageEl.dataset.index), p = R.pages[i];
    let div = e.target;
    while (div && div.parentElement && !div.parentElement.classList.contains("textLayer")) div = div.parentElement;
    const item = p.textDivs?.indexOf(div) ?? -1;
    if (item < 0) return;
    const model = await pageModel(i);
    getSelection()?.removeAllRanges();
    R.userScrollAt = 0;
    play({ page: i, idx: sentenceAt(model.sentences, model.spans[item][0]) });
  });
  addEventListener("resize", () => {
    clearTimeout(initInput.resizeTimer);
    initInput.resizeTimer = setTimeout(() => { if (R.doc && R.fit && !$("#reader").hidden) layout(); }, 150);
  });

  $("#prev-page").addEventListener("click", () => turnPage(R.current - 1));
  $("#next-page").addEventListener("click", () => turnPage(R.current + 1));
  $("#page-input").addEventListener("change", (e) => turnPage(Number(e.target.value) - 1));
  $("#zoom-in").addEventListener("click", () => { R.zoom = Math.min(3, R.scale * 1.15); R.fit = false; layout(); });
  $("#zoom-out").addEventListener("click", () => { R.zoom = Math.max(0.4, R.scale / 1.15); R.fit = false; layout(); });
  $("#zoom-label").addEventListener("click", () => { R.fit = true; layout(); });

  // player
  $("#play-btn").addEventListener("click", togglePause);
  $("#stop-btn").addEventListener("click", () => stopPlayback());
  $("#next-sentence").addEventListener("click", () => jump(1));
  $("#prev-sentence").addEventListener("click", () => jump(-1));
  $$(".speeds .speed").forEach((b) => b.addEventListener("click", () => setSpeed(Number(b.dataset.speed))));
  $("#speed-cycle").addEventListener("click", () => {
    const steps = [0.75, 1, 1.25, 1.5];
    setSpeed(steps[(steps.indexOf(player.speed) + 1) % steps.length]);
  });
  $("#voice-select").value = player.voice;
  $("#voice-select").addEventListener("change", (e) => {
    player.voice = e.target.value;
    localStorage.setItem("ak-voice-name", player.voice);
    if (player.state !== "idle") cancelGeneration();
  });
  $("#focus-toggle").addEventListener("click", focusToggle);
  $("#focus-chip").addEventListener("click", focusToggle);
  $("#focus-skip").addEventListener("click", () => focusFinish(false));

  addEventListener("keydown", (e) => {
    if (document.body.dataset.screen !== "reader" || $("#voice-dialog").open) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest("input, select, textarea")) return;
    if (e.key === " ") { e.preventDefault(); togglePause(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); turnPage(R.current + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); turnPage(R.current - 1); }
    else if (e.key === "Escape") stopPlayback();
  });
}

async function init() {
  initTheme();
  voice.device = await detectDevice();
  // fp32 on desktops: WebGPU and the processor fallback then share one download.
  voice.dtype = params.get("dtype") || (PHONE ? "q8" : "fp32");
  initVoiceDialog();
  initInput();
  setState("idle");
  setSpeed(player.speed);
  focusRender();
  updateVoiceUI();
  await route();
}

// for the automated checks and for poking at it from the console
window.akshara = { R, voice, player, focus, openFile, openBook, play, togglePause, stopPlayback };

init();
