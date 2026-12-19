import Anthropic from "https://esm.sh/@anthropic-ai/sdk@1.23.0";

const MODEL = "claude-sonnet-5-5";
const MAX_OCR_SIDE = 2000;   // frame size used for text recognition
const MAX_AI_SIDE = 1568;    // photo size sent to Claude

const $ = (s) => document.querySelector(s);
const video = $("#video");
const view = $("#view");
const stage = $("#stage");

// ---------- Settings & history (stored on the phone) ----------

const DEFAULTS = { apiKey: "", length: "medium", tone: "plain", example: true };
let settings = { ...DEFAULTS, ...readJSON("settings", {}) };
let history = readJSON("history", []);

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const saveSettings = () => localStorage.setItem("settings", JSON.stringify(settings));
const saveHistory = () => localStorage.setItem("history", JSON.stringify(history));

// ---------- Camera ----------

let stream = null;
let torchOn = false;
let mode = "live"; // "live" | "frozen"

async function startCamera() {
  $("#start").hidden = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: "environment", width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
    video.srcObject = stream;
    await video.play();
    $("#hint").hidden = mode !== "live";
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities?.() ?? {};
    $("#btn-torch").hidden = !caps.torch;
    if (torchOn && caps.torch) track.applyConstraints({ advanced: [{ torch: true }] });
  } catch (err) {
    console.warn("camera", err);
    stream = null;
    if (mode === "live") { $("#start").hidden = false; $("#hint").hidden = true; }
  }
}

function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function toggleTorch() {
  const track = stream?.getVideoTracks()[0];
  if (!track) return;
  torchOn = !torchOn;
  try { await track.applyConstraints({ advanced: [{ torch: torchOn }] }); } catch { torchOn = false; }
  $("#btn-torch").classList.toggle("on", torchOn);
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopCamera();
  else if (mode === "live") startCamera();
});

// ---------- Frozen frame + text recognition ----------

let frame = null;      // canvas holding the frozen photo
let ocr = null;        // { words, lines } once recognized
let ocrPromise = null;
let selection = null;  // [firstWordIndex, lastWordIndex]
let ocrWorker = null;
let fit = "cover";     // camera frames fill the screen like the live view; gallery photos fit inside it

function getWorker() {
  ocrWorker ??= Tesseract.createWorker("eng");
  return ocrWorker;
}

function freezeFrom(source, sw, sh, fitMode = "cover") {
  fit = fitMode;
  const scale = Math.min(1, MAX_OCR_SIDE / Math.max(sw, sh));
  frame = document.createElement("canvas");
  frame.width = Math.round(sw * scale);
  frame.height = Math.round(sh * scale);
  frame.getContext("2d").drawImage(source, 0, 0, frame.width, frame.height);
  mode = "frozen";
  selection = null;
  ocr = null;
  video.pause();
  view.hidden = false;
  $("#btn-live").hidden = false;
  $("#start").hidden = true;
  $("#hint").hidden = true;
  drawView();
  ocrPromise = recognize(frame);
}

async function recognize(canvas) {
  showStatus("Reading the page…");
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    if (canvas !== frame) return null; // a newer photo replaced this one
    const words = [], lines = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs ?? [])
        for (const l of p.lines ?? []) {
          const idx = [];
          for (const w of l.words ?? []) {
            if (!w.text.trim()) continue;
            idx.push(words.length);
            words.push({ text: w.text, bbox: w.bbox, line: lines.length });
          }
          if (idx.length) lines.push({ words: idx });
        }
    ocr = { words, lines };
    hideStatus();
    if (!words.length) flashStatus("No text found. Try holding the phone steadier or closer.");
    return ocr;
  } catch (err) {
    console.error("ocr", err);
    ocrWorker = null; // retry loading next time
    flashStatus("Couldn't read the page. Check your connection the first time you use the app.");
    return null;
  }
}

function backToLive() {
  mode = "live";
  frame = ocr = ocrPromise = selection = null;
  view.hidden = true;
  $("#btn-live").hidden = true;
  $("#hint").hidden = false;
  closeSheet();
  hideStatus();
  if (stream) video.play(); else startCamera();
}

// Maps between screen points and image pixels for a picture drawn with cover or contain fit.
function coverTransform(iw, ih, mode = fit) {
  const W = stage.clientWidth, H = stage.clientHeight;
  const s = mode === "cover" ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  return { s, dx: (W - iw * s) / 2, dy: (H - ih * s) / 2 };
}
function toImage(x, y, iw, ih, mode = fit) {
  const t = coverTransform(iw, ih, mode);
  return { x: (x - t.dx) / t.s, y: (y - t.dy) / t.s };
}

function drawView() {
  if (!frame) return;
  const dpr = window.devicePixelRatio || 1;
  const W = stage.clientWidth, H = stage.clientHeight;
  view.width = W * dpr; view.height = H * dpr;
  const ctx = view.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#14161c";
  ctx.fillRect(0, 0, W, H);
  const t = coverTransform(frame.width, frame.height);
  ctx.drawImage(frame, t.dx, t.dy, frame.width * t.s, frame.height * t.s);
  if (ocr && selection) {
    ctx.fillStyle = "rgba(255, 214, 74, 0.45)";
    for (let i = selection[0]; i <= selection[1]; i++) {
      const b = ocr.words[i].bbox, pad = 3;
      ctx.fillRect(t.dx + b.x0 * t.s - pad, t.dy + b.y0 * t.s - pad, (b.x1 - b.x0) * t.s + pad * 2, (b.y1 - b.y0) * t.s + pad * 2);
    }
  }
}
window.addEventListener("resize", drawView);

// Nearest real word to an image point, or -1 if the tap was nowhere near text.
function wordAt(p) {
  if (!ocr?.words.length) return -1;
  let best = -1, bestD = Infinity, heights = 0;
  ocr.words.forEach((w, i) => {
    const b = w.bbox;
    heights += b.y1 - b.y0;
    if (!/\p{L}/u.test(w.text)) return;
    const dx = Math.max(b.x0 - p.x, 0, p.x - b.x1);
    const dy = Math.max(b.y0 - p.y, 0, p.y - b.y1);
    const d = Math.hypot(dx, dy);
    if (d < bestD) { bestD = d; best = i; }
  });
  const avgH = heights / ocr.words.length;
  return bestD <= avgH * 1.2 ? best : -1;
}

// ---------- Tap and drag ----------

let down = null;

stage.addEventListener("pointerdown", (e) => {
  if (!$("#start").hidden) return;
  down = { x: e.clientX, y: e.clientY, dragging: false };
  stage.setPointerCapture(e.pointerId);
});

stage.addEventListener("pointermove", (e) => {
  if (!down || mode !== "frozen" || !ocr) return;
  if (!down.dragging && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 14) return;
  down.dragging = true;
  const range = rangeBetween(down, { x: e.clientX, y: e.clientY });
  if (range) { selection = range; drawView(); }
});

stage.addEventListener("pointerup", async (e) => {
  if (!down) return;
  const start = down; down = null;
  if (mode === "live") {
    if (!stream || !video.videoWidth) return;
    const p = toImage(start.x, start.y, video.videoWidth, video.videoHeight, "cover");
    const scale = Math.min(1, MAX_OCR_SIDE / Math.max(video.videoWidth, video.videoHeight));
    freezeFrom(video, video.videoWidth, video.videoHeight);
    await lookupAt({ x: p.x * scale, y: p.y * scale });
    return;
  }
  if (start.dragging && ocr) {
    const range = rangeBetween(start, { x: e.clientX, y: e.clientY });
    if (range) lookup(range);
    return;
  }
  lookupAt(toImage(start.x, start.y, frame.width, frame.height));
});

function rangeBetween(a, b) {
  const i = wordAt(toImage(a.x, a.y, frame.width, frame.height));
  const j = wordAt(toImage(b.x, b.y, frame.width, frame.height));
  if (i < 0 || j < 0) return null;
  const lo = Math.min(i, j), hi = Math.max(i, j);
  return hi - lo > 15 ? null : [lo, hi];
}

async function lookupAt(p) {
  if (!ocr) await ocrPromise;
  if (!ocr) return;
  const i = wordAt(p);
  if (i < 0) { flashStatus("Tap right on a word"); return; }
  lookup([i, i]);
}

// ---------- Asking Claude ----------

const SYSTEM = `You are a literary dictionary inside a phone app. The reader is reading poetry, often older poetry, in a printed book. They photograph the page and tap a word (or drag across a phrase) they want explained.

You receive the photo, with the tapped text boxed in red, and the page text from OCR with the tapped text marked like ⟦this⟧. OCR can misread old typefaces (long s, ligatures, worn print), so trust the photo over the OCR text.

Your first answer is a plain dictionary entry, as a good dictionary would give it, with nothing about this poem. The reader can ask for the meaning in context, the line, or the origin afterwards.

Answer in this Markdown format and nothing else:

## headword
*part of speech*
**Definition** the word's dictionary senses, numbered if there are several, most common first.
**Examples** a short example sentence for each main sense. (Only include this section when the reader's preferences ask for it.)

Rules:
- The headword is the tapped word in its dictionary form. If the tapped word is part of a set phrase, idiom or archaic construction (such as "would fain", "ere long", "methinks"), make the whole phrase the headword and define it.
- Include archaic, obsolete and poetic senses and label them as such, since the reader meets them in older poetry.
- Don't mention the poem, the line or how the word is used on the page in this first answer.
- If the tapped text isn't something to define (a page number, a smudge), say so in one sentence.

For follow-up questions, use the photo and page text: if you recognize the poem or poet, use that knowledge, but don't spend words naming it unless it helps.`;

const PREFS = {
  length: {
    short: "Keep it very brief: one short sentence per sense or section, and only the main senses.",
    medium: "Keep it concise: two or three sentences per section at most.",
    detailed: "Be thorough: cover nuances, connotations and multiple senses.",
  },
  tone: {
    plain: "Use plain, everyday language.",
    literary: "Use a literary, scholarly register, like the notes in an annotated edition.",
  },
};

const FOLLOWUPS = {
  context: { label: "In context", prompt: "Explain what the word means as the poet uses it here, in the context of the line and the poem, and which of the senses above it is (or how it differs from them). Start with **In context** and use the same style and length preferences." },
  line: { label: "The line", prompt: "Explain the line: paraphrase it in plain modern English (the whole sentence if it runs over several lines), then briefly say what it is doing in the poem. Start with **The line** and use the same style and length preferences." },
  origin: { label: "Origin", prompt: "Give the word's origin: its etymology, and how its meaning has shifted over time, including when the sense used here was current. Start with **Origin** and use the same style and length preferences." },
};

let client = null, clientKey = null;
function getClient() {
  if (!client || clientKey !== settings.apiKey) {
    client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });
    clientKey = settings.apiKey;
  }
  return client;
}

async function streamClaude(messages, onText) {
  const s = getClient().beta.messages.stream({
    model: MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    output_config: { effort: "low" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages,
  });
  let text = "";
  s.on("text", (d) => { text += d; onText(text); });
  const msg = await s.finalMessage();
  if (msg.stop_reason === "refusal") text += "\n\n_The AI declined to answer this one._";
  return text;
}

function errorText(err) {
  if (err instanceof Anthropic.AuthenticationError) return "Your API key was rejected. Check it in Settings.";
  if (err instanceof Anthropic.PermissionDeniedError) return "This API key isn't allowed to use the model.";
  if (err instanceof Anthropic.RateLimitError) return "Too many requests right now. Try again in a moment.";
  if (err instanceof Anthropic.APIConnectionError) return "No connection. Check your internet and try again.";
  if (err instanceof Anthropic.APIError) return `The AI service returned an error: ${err.message}`;
  return `Something went wrong: ${err.message ?? err}`;
}

function preferences() {
  return [
    PREFS.length[settings.length],
    PREFS.tone[settings.tone],
    settings.example ? "Include the Examples section." : "Leave out the Examples section.",
  ].join(" ");
}

// Photo for Claude: downscaled, with the selection boxed in red.
function markedPhoto(range) {
  const scale = Math.min(1, MAX_AI_SIDE / Math.max(frame.width, frame.height));
  const c = document.createElement("canvas");
  c.width = Math.round(frame.width * scale);
  c.height = Math.round(frame.height * scale);
  const ctx = c.getContext("2d");
  ctx.drawImage(frame, 0, 0, c.width, c.height);
  const ws = ocr.words.slice(range[0], range[1] + 1).map((w) => w.bbox);
  const pad = 6;
  ctx.strokeStyle = "#e11";
  ctx.lineWidth = Math.max(2, c.width / 400);
  // One box per line the selection touches.
  const byLine = new Map();
  ocr.words.slice(range[0], range[1] + 1).forEach((w, k) => {
    const b = ws[k], cur = byLine.get(w.line);
    byLine.set(w.line, cur ? { x0: Math.min(cur.x0, b.x0), y0: Math.min(cur.y0, b.y0), x1: Math.max(cur.x1, b.x1), y1: Math.max(cur.y1, b.y1) } : { ...b });
  });
  for (const b of byLine.values())
    ctx.strokeRect(b.x0 * scale - pad, b.y0 * scale - pad, (b.x1 - b.x0) * scale + pad * 2, (b.y1 - b.y0) * scale + pad * 2);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

function pageText(range) {
  return ocr.lines.map((l) => l.words.map((i) => {
    let t = ocr.words[i].text;
    if (i === range[0]) t = "⟦" + t;
    if (i === range[1]) t = t + "⟧";
    return t;
  }).join(" ")).join("\n");
}

function linesOf(range) {
  const first = ocr.words[range[0]].line, last = ocr.words[range[1]].line;
  return ocr.lines.slice(first, last + 1).map((l) => l.words.map((i) => ocr.words[i].text).join(" ")).join(" / ");
}

const cleanWord = (s) => s.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");

let current = null; // { entry, messages, busy }

async function lookup(range) {
  selection = range;
  drawView();
  if (!settings.apiKey) { openPanel("settings", true); return; }

  const tapped = cleanWord(ocr.words.slice(range[0], range[1] + 1).map((w) => w.text).join(" "));
  const line = linesOf(range);
  const entry = { id: Date.now(), ts: new Date().toISOString(), word: tapped, tapped, line, answer: "", followups: [], retired: false };
  const messages = [{
    role: "user",
    content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: markedPhoto(range) } },
      { type: "text", text: `Page text (OCR):\n"""\n${pageText(range)}\n"""\n\nTapped: ⟦${tapped}⟧\nIn the line: "${line}"\n\nReader's preferences: ${preferences()}` },
    ],
  }];
  current = { entry, messages, busy: true };
  openSheet(entry, true);
  const body = $("#sheet-body");
  body.innerHTML = `<div class="answer"><p class="muted">Looking up…</p></div>`;
  const out = body.firstElementChild;

  try {
    // The answer starts with its own headword, so the title is only a placeholder.
    const text = await streamClaude(messages, (t) => {
      if (current?.entry !== entry) return;
      $("#sheet-title").textContent = "";
      render(out, t);
    });
    if (current?.entry !== entry) return;
    render(out, text);
    entry.answer = text;
    entry.word = headword(text) || tapped;
    messages.push({ role: "assistant", content: text });
    history.unshift(entry);
    saveHistory();
  } catch (err) {
    console.error(err);
    if (current?.entry === entry) out.innerHTML = `<p class="error">${esc(errorText(err))}</p>`;
  } finally {
    if (current?.entry === entry) { current.busy = false; updateChips(); }
  }
}

async function followUp(kind) {
  const cur = current;
  if (!cur || cur.busy || !cur.entry.answer) return;
  const f = FOLLOWUPS[kind];
  cur.busy = true;
  updateChips();
  const sec = document.createElement("div");
  sec.className = "answer followup";
  sec.innerHTML = `<p class="muted">Thinking…</p>`;
  $("#sheet-body").append(sec);
  sec.scrollIntoView({ behavior: "smooth", block: "nearest" });
  const messages = [...cur.messages, { role: "user", content: f.prompt }];
  try {
    const text = await streamClaude(messages, (t) => render(sec, t));
    render(sec, text);
    cur.messages = [...messages, { role: "assistant", content: text }];
    cur.entry.followups.push({ kind, text });
    saveHistory();
  } catch (err) {
    sec.innerHTML = `<p class="error">${esc(errorText(err))}</p>`;
  } finally {
    cur.busy = false;
    updateChips();
  }
}

function headword(md) {
  const m = md.match(/^##\s+(.+)$/m);
  return m ? m[1].replace(/[*_]/g, "").trim() : "";
}

// ---------- Small Markdown renderer ----------

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
  .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, "$1<em>$2</em>")
  .replace(/(^|\W)_(?!\s)(.+?)_(?=\W|$)/g, "$1<em>$2</em>");

function markdown(md) {
  let html = "", list = null;
  const close = () => { if (list) { html += `</${list}>`; list = null; } };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    let m;
    if (!line) { close(); continue; }
    if ((m = line.match(/^#{1,6}\s+(.*)$/))) { close(); html += `<h3>${inline(m[1])}</h3>`; continue; }
    if ((m = line.match(/^(?:[-*•])\s+(.*)$/)) || (m = line.match(/^\d+[.)]\s+(.*)$/))) {
      const kind = /^\d/.test(line) ? "ol" : "ul";
      if (list !== kind) { close(); html += `<${kind}>`; list = kind; }
      html += `<li>${inline(m[1])}</li>`;
      continue;
    }
    close();
    html += `<p>${inline(line)}</p>`;
  }
  close();
  return html;
}

let renderQueued = new Map();
function render(el, text) {
  renderQueued.set(el, text);
  if (renderQueued.size > 1) return;
  requestAnimationFrame(() => {
    for (const [e, t] of renderQueued) e.innerHTML = markdown(t);
    renderQueued = new Map();
  });
}

// ---------- Answer card ----------

function openSheet(entry, live) {
  $("#sheet").hidden = false;
  $("#sheet-title").textContent = live ? entry.tapped : "";
  $("#followups").hidden = !live;
  updateChips();
}

function closeSheet() {
  $("#sheet").hidden = true;
  current = null;
}

function updateChips() {
  const used = new Set(current?.entry.followups.map((f) => f.kind));
  document.querySelectorAll("#followups .chip").forEach((b) => {
    b.hidden = used.has(b.dataset.kind);
    b.disabled = !current || current.busy || !current.entry.answer;
  });
}

function showEntry(entry) {
  closePanels();
  current = null;
  openSheet(entry, false);
  $("#sheet-body").innerHTML =
    `<div class="answer">${markdown(entry.answer)}</div>` +
    entry.followups.map((f) => `<div class="answer followup">${markdown(f.text)}</div>`).join("");
}

// ---------- Panels: history, review, settings ----------

function openPanel(name, needKey = false) {
  closePanels();
  if (name === "history") renderHistory();
  if (name === "review") startReview();
  if (name === "settings") renderSettings(needKey);
  $("#" + name).hidden = false;
}
function closePanels() {
  for (const id of ["history", "review", "settings"]) $("#" + id).hidden = true;
}

function highlightLine(entry) {
  const line = esc(entry.line);
  const word = esc(entry.tapped);
  const i = word ? line.toLowerCase().indexOf(word.toLowerCase()) : -1;
  return i < 0 ? line : `${line.slice(0, i)}<mark>${line.slice(i, i + word.length)}</mark>${line.slice(i + word.length)}`;
}

function renderHistory() {
  const ul = $("#history-list");
  if (!history.length) { ul.innerHTML = `<li class="muted">No lookups yet.</li>`; return; }
  ul.innerHTML = history.map((h) => `
    <li>
      <button class="item" data-id="${h.id}">
        <div class="word">${esc(h.word)}</div>
        <div class="line">${highlightLine(h)}</div>
      </button>
      <button class="del" data-del="${h.id}" aria-label="Delete">&times;</button>
    </li>`).join("");
}

$("#history-list").addEventListener("click", (e) => {
  const del = e.target.closest("[data-del]");
  if (del) {
    history = history.filter((h) => h.id !== Number(del.dataset.del));
    saveHistory();
    renderHistory();
    return;
  }
  const item = e.target.closest("[data-id]");
  if (item) showEntry(history.find((h) => h.id === Number(item.dataset.id)));
});

let deck = [], deckPos = 0;

function startReview() {
  deck = history.filter((h) => !h.retired && h.answer);
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  deckPos = 0;
  renderCard(false);
}

function renderCard(revealed) {
  const body = $("#review-body");
  if (!deck.length) { body.innerHTML = `<p class="muted">Nothing to review yet. Words you look up will show up here.</p>`; return; }
  if (deckPos >= deck.length) {
    body.innerHTML = `<p class="card-line">That's all of them.</p><div class="card-actions"><button class="btn" data-act="again">Shuffle again</button></div>`;
    return;
  }
  const h = deck[deckPos];
  body.innerHTML = `
    <p class="muted">${deckPos + 1} / ${deck.length}</p>
    <p class="card-line">${highlightLine(h)}</p>
    ${revealed
      ? `<div class="answer">${markdown(h.answer)}</div>
         <div class="card-actions"><button class="btn ghost" data-act="got">Got it</button><button class="btn" data-act="next">Next</button></div>`
      : `<div class="card-actions"><button class="btn" data-act="show">Show meaning</button></div>`}`;
}

$("#review-body").addEventListener("click", (e) => {
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "show") renderCard(true);
  if (act === "next") { deckPos++; renderCard(false); }
  if (act === "got") {
    deck[deckPos].retired = true;
    saveHistory();
    deckPos++;
    renderCard(false);
  }
  if (act === "again") startReview();
});

function renderSettings(needKey) {
  $("#key-note").hidden = !needKey;
  $("#set-key").value = settings.apiKey;
  document.querySelectorAll(".seg").forEach((seg) => {
    const val = String(settings[seg.dataset.setting]);
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.value === val));
  });
}

$("#set-key").addEventListener("change", (e) => {
  settings.apiKey = e.target.value.trim();
  saveSettings();
});

document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const key = seg.dataset.setting;
  settings[key] = key === "example" ? b.dataset.value === "true" : b.dataset.value;
  saveSettings();
  renderSettings(false);
}));

$("#clear-history").addEventListener("click", () => {
  if (!confirm("Delete all saved lookups?")) return;
  history = [];
  saveHistory();
});

// ---------- Status messages ----------

let statusTimer = null;
function showStatus(text) {
  clearTimeout(statusTimer);
  $("#status").textContent = text;
  $("#status").hidden = false;
}
function hideStatus() { $("#status").hidden = true; }
function flashStatus(text) {
  showStatus(text);
  statusTimer = setTimeout(hideStatus, 2200);
}

// ---------- Wiring ----------

$("#btn-history").onclick = () => openPanel("history");
$("#btn-review").onclick = () => openPanel("review");
$("#btn-settings").onclick = () => openPanel("settings");
$("#btn-live").onclick = backToLive;
$("#btn-torch").onclick = toggleTorch;
$("#start-btn").onclick = startCamera;
$("#sheet-close").onclick = () => { closeSheet(); selection = null; drawView(); };
document.querySelectorAll("[data-close]").forEach((b) => b.onclick = closePanels);
document.querySelectorAll("#followups .chip").forEach((b) => b.onclick = () => followUp(b.dataset.kind));

$("#photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const img = await createImageBitmap(file, { imageOrientation: "from-image" });
  closeSheet();
  freezeFrom(img, img.width, img.height, "contain");
  $("#hint").hidden = false;
  $("#hint").textContent = "Tap a word";
});

if ("serviceWorker" in navigator) {
  // When an updated version takes over, reload once so it's used right away.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController) location.reload(); });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
}

startCamera();
getWorker(); // load text recognition in the background
