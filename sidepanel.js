// ============================================================
//  Flow Batch — sidepanel.js
//  Điều phối: đọc prompt -> gửi từng cái cho content.js trên
//  tab Flow -> nhận ảnh -> tải về -> nghỉ ngẫu nhiên -> lặp.
// ============================================================

const $ = (id) => document.getElementById(id);
const FLOW_MEDIA_HOSTS = new Set([
  "flow.google.com",
  "labs.google",
  "flow-content.google",
  "lh3.googleusercontent.com",
]);
const els = {
  modeAuto: $("modeAuto"),
  modeManual: $("modeManual"),
  storyPanel: $("story"),
  manualPanel: $("manual"),
  storyMarkdown: $("storyMarkdown"),
  storyScript: $("storyScript"),
  storyEngine: $("storyEngine"),
  storyGeminiKeyPanel: $("storyGeminiKeyPanel"),
  storyGeminiKey: $("storyGeminiKey"),
  storyRememberKey: $("storyRememberKey"),
  storyGeminiModel: $("storyGeminiModel"),
  storyLoadModels: $("storyLoadModels"),
  storyRefs: $("storyRefs"),
  storyImportPack: $("storyImportPack"),
  storyImportFile: $("storyImportFile"),
  storyAnalyze: $("storyAnalyze"),
  storyRun: $("storyRun"),
  storyStop: $("storyStop"),
  storyStatus: $("storyStatus"),
  storyTemplate: $("storyTemplate"),
  storyDiagBar: $("storyDiagBar"),
  storyDiagCount: $("storyDiagCount"),
  storyDownloadLog: $("storyDownloadLog"),
  storyPreview: $("storyPreview"),
  storyClearPreview: $("storyClearPreview"),
  previewTitle: $("previewTitle"),
  previewMeta: $("previewMeta"),
  previewWarnings: $("previewWarnings"),
  previewRefsWrap: $("previewRefsWrap"),
  previewRefsCount: $("previewRefsCount"),
  previewRefs: $("previewRefs"),
  previewScenesCount: $("previewScenesCount"),
  previewScenes: $("previewScenes"),
  storyExecute: $("storyExecute"),
  storyExportPack: $("storyExportPack"),
  storyExportMd: $("storyExportMd"),
  plist: $("plist"),
  count: $("count"),
  addPrompt: $("addPrompt"),
  clearAll: $("clearAll"),
  copyAll: $("copyAll"),
  exportTxt: $("exportTxt"),
  uploadPrompt: $("uploadPrompt"),
  uploadFile: $("uploadFile"),
  modal: $("modal"),
  modalText: $("modalText"),
  modalCount: $("modalCount"),
  modalAdd: $("modalAdd"),
  modalCancel: $("modalCancel"),
  loadTxt: $("loadTxt"),
  txtFile: $("txtFile"),
  editModal: $("editModal"),
  editTitle: $("editTitle"),
  editText: $("editText"),
  editRefs: $("editRefs"),
  addRef: $("addRef"),
  editSave: $("editSave"),
  editCancel: $("editCancel"),
  folder: $("folder"),
  serial: $("serial"),
  delayMin: $("delayMin"),
  delayMax: $("delayMax"),
  start: $("start"),
  restart: $("restart"),
  stop: $("stop"),
  queue: $("queue"),
  progress: $("progress"),
  pfill: $("pfill"),
  conn: $("conn"),
  connText: $("connText"),
};

let running = false;
let activeRun = false;
let runTabId = null;
let storyController = null;
let preparedStory = null;
let diagLogs = [];
let items = []; // [{raw, prompt, mediaType, timeRange, fileTimestamp, status}]
let workMode = "auto"; // "auto" | "manual"

function setWorkMode(mode, { persist = true } = {}) {
  workMode = mode === "manual" ? "manual" : "auto";
  const isAuto = workMode === "auto";
  if (els.storyPanel) els.storyPanel.hidden = !isAuto;
  if (els.manualPanel) els.manualPanel.hidden = isAuto;
  if (els.modeAuto) {
    if (els.modeAuto.dataset) els.modeAuto.dataset.active = String(isAuto);
    els.modeAuto.setAttribute?.("aria-selected", String(isAuto));
  }
  if (els.modeManual) {
    if (els.modeManual.dataset) els.modeManual.dataset.active = String(!isAuto);
    els.modeManual.setAttribute?.("aria-selected", String(!isAuto));
  }
  if (persist) {
    chrome.storage.local.set({ workMode });
  }
}

const ROLE_LABELS = {
  character: "Nhân vật",
  location: "Bối cảnh",
  object: "Đạo cụ",
};

function sanitizeDiagText(text) {
  const secret = els.storyGeminiKey?.value?.trim() || "";
  if (secret.length >= 6) {
    return String(text).split(secret).join("[REDACTED_KEY]");
  }
  return String(text);
}

function updateDiagBar() {
  if (!els.storyDiagBar || !els.storyDiagCount) return;
  els.storyDiagBar.hidden = diagLogs.length === 0;
  els.storyDiagCount.textContent = `${diagLogs.length} dòng log`;
}

function resetDiagLog() {
  diagLogs = [];
  updateDiagBar();
}

function diag(step, detail) {
  let serialized = "";
  if (detail !== undefined) {
    try {
      serialized = typeof detail === "string" ? detail : JSON.stringify(detail);
    } catch (_) {
      serialized = String(detail);
    }
  }
  diagLogs.push({
    t: new Date().toISOString(),
    step,
    detail: sanitizeDiagText(serialized),
  });
  if (diagLogs.length > 1500) diagLogs.shift();
  updateDiagBar();
}

function formatDiagLog() {
  return diagLogs.map((entry) =>
    entry.detail ? `[${entry.t}] ${entry.step}: ${entry.detail}` : `[${entry.t}] ${entry.step}`
  ).join("\n") + "\n";
}

async function downloadDiagLog() {
  if (!diagLogs.length) return;
  const text = formatDiagLog();
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const filename = `${downloadFolder()}/flow-diag-${formatTimestamp()}.txt`;
  try {
    if (chrome.downloads?.download) {
      await chrome.downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false });
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.download = `flow-diag-${formatTimestamp()}.txt`;
      a.click();
    }
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

const TIME_TOKEN_SRC = "\\d{1,2}:\\d{2}(?::\\d{2})?(?:[.,]\\d+)?";
const TIMESTAMP_RANGE_RE = new RegExp(
  `\\[\\s*(${TIME_TOKEN_SRC})\\s*[-–—]\\s*(${TIME_TOKEN_SRC})\\s*\\]`,
  "g"
);
const VIDEO_PREFIX_RE = /^\[\s*VIDEO\s*[-–—]\s*Image-to-Video\s*\]\s*/i;
const IMAGE_PREFIX_RE = /^\[\s*IMAGE\s*\]\s*/i;

function sanitizeTimeToken(t) {
  return t.replace(/:/g, "-").replace(/,/g, ".");
}

// Dòng ảnh tham chiếu: [ref 1: tên ảnh trong thư viện Flow]
const REF_LINE_RE = /^\s*\[\s*ref\s*\d*\s*:\s*(.+?)\s*\]\s*$/i;

// Tách các dòng [ref N: ...] ra khỏi nội dung 1 khối prompt
function extractRefs(body) {
  const refs = [];
  const kept = [];
  for (const line of String(body).split(/\r?\n/)) {
    const m = line.match(REF_LINE_RE);
    if (m) refs.push(m[1].trim());
    else kept.push(line);
  }
  return { body: kept.join("\n"), refs };
}

function extractMediaAndPrompt(body, rawFallback) {
  let mediaType = "image";
  let text = body.trim();
  if (VIDEO_PREFIX_RE.test(text)) {
    mediaType = "video";
    text = text.replace(VIDEO_PREFIX_RE, "").trim();
  } else if (IMAGE_PREFIX_RE.test(text)) {
    mediaType = "image";
    text = text.replace(IMAGE_PREFIX_RE, "").trim();
  }
  const normalized = text.replace(/\s+/g, " ").trim();
  return {
    mediaType,
    prompt: normalized || rawFallback.replace(/\s+/g, " ").trim(),
  };
}

// ---------- Tách danh sách prompt ----------
// Nếu văn bản có mốc thời gian [MM:SS.s - MM:SS.s] thì chỉ khi gặp mốc thời gian
// mới tính là 1 prompt mới (bỏ qua mọi khoảng trắng / xuống dòng thừa).
// Nếu không có mốc thời gian nào thì giữ cách cũ: mỗi dòng là 1 prompt.
function parsePrompts(text) {
  text = text || "";
  const matches = [...text.matchAll(TIMESTAMP_RANGE_RE)];

  if (matches.length > 0) {
    const result = [];
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const startIdx = m.index;
      const endIdx = i + 1 < matches.length ? matches[i + 1].index : text.length;
      const rawBlock = text.slice(startIdx, endIdx).trim();
      const { body, refs } = extractRefs(text.slice(startIdx + m[0].length, endIdx));
      const startTime = m[1];
      const endTime = m[2];
      const timeRange = `${startTime} - ${endTime}`;
      const fileTimestamp = `${sanitizeTimeToken(startTime)}_${sanitizeTimeToken(endTime)}`;
      const { mediaType, prompt } = extractMediaAndPrompt(body, rawBlock);
      if (!prompt) continue;
      result.push({
        raw: rawBlock,
        prompt,
        mediaType,
        timeRange,
        fileTimestamp,
        refs,
        useRef: refs.length > 0,
      });
    }
    return result;
  }

  // Fallback: không có mốc thời gian -> mỗi dòng là 1 prompt (dòng [ref N: ...] gắn vào prompt trước)
  const out = [];
  for (const line of text.split("\n").map((s) => s.trim()).filter(Boolean)) {
    const rm = line.match(REF_LINE_RE);
    if (rm && out.length) {
      out[out.length - 1].refs.push(rm[1].trim());
      out[out.length - 1].useRef = true;
      continue;
    }
    const { mediaType, prompt } = extractMediaAndPrompt(line, line);
    out.push({
      raw: line,
      prompt,
      mediaType,
      timeRange: "",
      fileTimestamp: "",
      refs: [],
      useRef: false,
    });
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Danh sách prompt (kèm ảnh tham chiếu) ----------
let promptList = []; // [{prompt, mediaType, timeRange, fileTimestamp, useRef, refs}]

function splitRefs(s) {
  if (Array.isArray(s)) {
    return s.map((x) => String(x || "").trim()).filter(Boolean);
  }
  return (s || "")
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

// ---------- Lưu / khôi phục cài đặt ----------
function saveSettings() {
  chrome.storage.local.set({
    promptList,
    folder: els.folder.value,
    serial: els.serial.checked,
    delayMin: els.delayMin.value,
    delayMax: els.delayMax.value,
  });
}
function saveGeminiKeyPreference() {
  if (!els.storyRememberKey) return;
  if (els.storyRememberKey.checked) {
    const key = els.storyGeminiKey.value.trim();
    if (key) chrome.storage.local.set({ geminiApiKey: key });
    else chrome.storage.local.remove?.("geminiApiKey");
  } else {
    if (chrome.storage.local.remove) chrome.storage.local.remove("geminiApiKey");
    else chrome.storage.local.set({ geminiApiKey: "" });
  }
}

async function loadSettings() {
  const s = await chrome.storage.local.get();
  if (Array.isArray(s.promptList)) {
    promptList = s.promptList;
  } else if (typeof s.prompts === "string" && s.prompts.trim()) {
    // chuyển dữ liệu bản cũ sang danh sách mới
    promptList = parsePrompts(s.prompts);
  }
  if (s.folder) els.folder.value = s.folder;
  if (s.serial != null) els.serial.checked = s.serial;
  if (s.delayMin != null) els.delayMin.value = s.delayMin;
  if (s.delayMax != null) els.delayMax.value = s.delayMax;
  if (typeof s.geminiApiKey === "string" && s.geminiApiKey.trim()) {
    els.storyGeminiKey.value = s.geminiApiKey.trim();
    if (els.storyRememberKey) els.storyRememberKey.checked = true;
  }
  if (typeof s.geminiModel === "string" && s.geminiModel.trim() && els.storyGeminiModel) {
    const wanted = s.geminiModel.trim();
    const opts = els.storyGeminiModel.options ? [...els.storyGeminiModel.options] : [];
    if (opts.length && !opts.some((opt) => opt.value === wanted)) {
      const opt = document.createElement("option");
      opt.value = wanted;
      opt.textContent = wanted;
      els.storyGeminiModel.appendChild(opt);
    }
    els.storyGeminiModel.value = wanted;
  }
  if (s.lastStoryPack && !preparedStory) {
    try {
      const { plan, originalStory } = StoryPlanner.importPack(s.lastStoryPack);
      const restored = buildPreparedStory(plan, {
        automaticStory: "",
        hasMarkdownFile: false,
        originalInput: originalStory,
        fromPack: true,
      });
      preparedStory = restored;
      renderStoryPreview(restored);
      storyStatus(`Đã khôi phục bộ prompt “${plan.title}” (${restored.summary}). Bấm “Chạy trên Flow” để tiếp tục.`);
    } catch (_) {
      // Bỏ qua nếu dữ liệu lưu cũ không tương thích.
    }
  }
  const initialMode =
    s.workMode === "manual" || s.workMode === "auto"
      ? s.workMode
      : promptList.length > 0 && !s.lastStoryPack
        ? "manual"
        : "auto";
  setWorkMode(initialMode, { persist: false });
  renderPromptList();
  syncRunControls();
}

function renderPromptList() {
  els.count.textContent = `${promptList.length} prompt`;
  els.plist.innerHTML = "";
  if (!promptList.length) {
    els.plist.innerHTML = '<li class="empty">Chưa có prompt. Bấm “➕ Thêm prompt” để dán danh sách.</li>';
    return;
  }
  promptList.forEach((p, i) => {
    const li = document.createElement("li");
    li.className = "pitem" + (p.useRef ? " has-ref" : "");
    li.dataset.i = i;
    const kindLabel = p.mediaType === "video" ? "VIDEO" : "IMG";
    const time = p.timeRange ? `<span class="time">${escapeHtml(p.timeRange)}</span>` : "";
    const refs = splitRefs(p.refs);
    li.innerHTML = `
      <div class="pitem__top">
        <input type="checkbox" class="chk" title="Gắn ảnh tham chiếu" ${p.useRef ? "checked" : ""} />
        <span class="num">${i + 1}</span>
        <span class="kind kind--${p.mediaType}">${kindLabel}</span>
        ${time}
        <span class="txt" title="${escapeHtml(p.prompt)}">${escapeHtml(p.prompt)}</span>
        <button class="del" title="Xoá prompt này">✕</button>
      </div>
      ${
        p.useRef && refs.length
          ? `<div class="refline" title="${escapeHtml(refs.join(" · "))}">🖼 (${refs.length}) ${refs.map(escapeHtml).join(" · ")}</div>`
          : ""
      }`;
    els.plist.appendChild(li);
  });
}

// ---------- Đếm prompt ----------
function refreshCount() {
  els.modalCount.textContent = `${parsePrompts(els.modalText.value).length} prompt`;
}

// ---------- Tìm tab Google Flow ----------
async function getFlowTab() {
  // Flow có 2 miền: cũ labs.google/fx/.../tools/flow và mới flow.google.com/project/...
  const tabs = await chrome.tabs.query({
    url: ["https://labs.google/fx/*", "https://flow.google.com/*"],
  });
  return (
    tabs.find((t) => /\/tools\/flow|\/project\//.test(t.url || "")) ||
    tabs[0] ||
    null
  );
}

// ---------- Gửi tin nhắn tới content script ----------
function sendToTab(tabId, msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, msg, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp);
    });
  });
}

// gửi cho background (nơi điều khiển chrome.debugger)
function sendToBg(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(resp);
    });
  });
}

// ---------- Kiểm tra kết nối ----------
async function checkConnection() {
  const tab = await getFlowTab();
  if (!tab) return setConn(false, "Hãy mở một project Google Flow");

  // thử ping
  let resp = await sendToTab(tab.id, { type: "PING" });

  // không thấy content script -> tự tiêm lại rồi ping lần nữa (tự chữa)
  if (!resp) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"],
      });
      await new Promise((r) => setTimeout(r, 400));
      resp = await sendToTab(tab.id, { type: "PING" });
    } catch (e) {
      console.warn("[h2dev_flow] Không tiêm được content script:", e);
    }
  }

  if (!resp) return setConn(false, "Tải lại trang Flow (F5) rồi thử lại");
  // PING ok => coi như đã kết nối (lúc chạy bot sẽ focus để ô prompt hiện ra)
  if (resp.hasInput) setConn(true, "Đã kết nối với Google Flow");
  else setConn(true, "Đã kết nối (ô prompt sẽ nhận diện khi chạy)");
  return tab;
}
function setConn(on, text) {
  els.conn.className = "conn " + (on ? "conn--on" : "conn--off");
  els.connText.textContent = text;
}

// ---------- Vẽ hàng đợi ----------
function renderQueue() {
  els.queue.innerHTML = "";
  items.forEach((it, i) => {
    const li = document.createElement("li");
    li.className = "qitem " + it.status;
    const kindLabel = it.producesReference ? "REF" : it.mediaType === "video" ? "VIDEO" : "IMG";
    const timeBadge = it.timeRange
      ? `<span class="time">${escapeHtml(it.timeRange)}</span>`
      : "";
    const errLine = it.error
      ? `<div class="qerr" title="${escapeHtml(it.error)}">⚠ ${escapeHtml(it.error)}</div>`
      : "";
    li.innerHTML = `
      <span class="num">${i + 1}</span>
      <span class="kind kind--${it.mediaType}">${kindLabel}</span>
      ${timeBadge}
      <span class="txt">${escapeHtml(it.prompt)}</span>
      <span class="tag ${it.status}">${statusLabel(it.status)}</span>
      ${errLine}`;
    els.queue.appendChild(li);
  });
  const done = items.filter((i) => i.status === "done").length;
  const finished = items.filter((i) =>
    ["done", "error", "timeout"].includes(i.status)
  ).length;
  const sceneCount = new Set(items.filter((item) => item.sceneId && !item.producesReference)
    .map((item) => item.sceneId)).size;
  const refCount = items.filter((item) => item.producesReference).length;
  const progress = `${done}/${items.length} lượt xong`;
  els.progress.textContent = sceneCount
    ? `${sceneCount} cảnh · ${refCount} ref · ${progress}`
    : items.length ? progress : "—";
  if (els.pfill) {
    els.pfill.style.width = items.length
      ? Math.round((finished / items.length) * 100) + "%"
      : "0%";
  }
}
function statusLabel(s) {
  return {
    pending: "Chờ",
    generating: "Đang tạo",
    done: "Xong",
    error: "Lỗi",
    timeout: "Quá giờ",
  }[s] || s;
}
function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])
  );
}

// ---------- Tên file (theo mốc thời gian) ----------
function safeName(s) {
  return s
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, "-")
    .slice(0, 50)
    .replace(/-+$/, "");
}
function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    pad(date.getMonth() + 1) +
    pad(date.getDate()) +
    "_" +
    pad(date.getHours()) +
    pad(date.getMinutes()) +
    pad(date.getSeconds())
  );
}
function detectExtension(src, mediaType, mimeType) {
  const mime = (mimeType || "").toLowerCase();
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime") || mime.includes("mov")) return "mov";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "jpg";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("png")) return "png";

  const cleanUrl = (src || "").split(/[?#]/)[0].toLowerCase();
  const m = cleanUrl.match(/\.(mp4|webm|mov|png|jpe?g|webp)$/);
  if (m) return m[1] === "jpeg" ? "jpg" : m[1];

  return mediaType === "video" ? "mp4" : "png";
}
function downloadFolder() {
  return safeName(els.folder.value || "h2dev_flow") || "h2dev_flow";
}

function buildFilename(serial, fileTimestamp, ext, subfolder = "") {
  const folder = subfolder ? `${downloadFolder()}/${subfolder}` : downloadFolder();
  const num = els.serial.checked ? String(serial).padStart(3, "0") + "_" : "";
  const ts = fileTimestamp || formatTimestamp(new Date());
  return `${folder}/${num}${ts}.${ext}`;
}

// ---------- Tải ảnh / video ----------
async function downloadMedia(src, serial, item, tabId) {
  let url = src;
  let mimeType = "";
  // blob: thì nhờ content script đổi sang dataURL
  if (!/^https?:/i.test(src)) {
    const r = await sendToTab(tabId, { type: "TODATAURL", src });
    if (r && r.dataUrl) {
      url = r.dataUrl;
      mimeType = r.mimeType || "";
    } else {
      throw new Error(
        item.mediaType === "video"
          ? "Không tải được video blob"
          : "Không tải được ảnh blob"
      );
    }
  }
  const ext = detectExtension(src, item.mediaType, mimeType);
  return chrome.downloads.download({
    url,
    filename: buildFilename(serial, item.fileTimestamp, ext, item.producesReference ? "refs" : ""),
    conflictAction: "uniquify",
    saveAs: false,
  });
}

// ---------- Delay ngẫu nhiên ----------
function randDelay() {
  const a = Math.max(0, parseInt(els.delayMin.value) || 0);
  const b = Math.max(a, parseInt(els.delayMax.value) || 0);
  return (a + Math.random() * (b - a)) * 1000;
}

// ---------- Tự chuyển chế độ Ảnh ↔ Video bằng click thật (CDP) ----------
async function ensureFlowMode(tabId, mediaType, strict = false) {
  const info = await sendToTab(tabId, { type: "GET_MODE_BTN", mediaType });
  if (!info?.ok) return !strict;
  if (!info.needSwitch) return !strict || info.alreadyMatched === true;

  // Click thật vào nút pill (Nano Banana / Video · 720p...) để mở menu
  const openRes = await sendToBg({
    type: "DEBUG_CLICK",
    tabId,
    x: info.x,
    y: info.y,
  });
  if (!openRes || !openRes.ok) return false;
  await sleep(450);

  // Tìm toạ độ tab "Hình ảnh" / "Video" trong menu vừa mở
  let opt = await sendToTab(tabId, { type: "GET_MODE_OPTION", mediaType });
  if (!opt || !opt.ok) {
    await sleep(400);
    opt = await sendToTab(tabId, { type: "GET_MODE_OPTION", mediaType });
  }

  let clicked = false;
  let selected = opt?.alreadyMatched === true;
  if (opt?.ok) {
    clicked = selected || (await clickAt(tabId, opt))?.ok === true;
    await sleep(350);
    if (strict && clicked && !selected) {
      selected = (await sendToTab(tabId, { type: "GET_MODE_OPTION", mediaType }))?.alreadyMatched === true;
    }
  } else {
    console.warn("[h2dev_flow] Không tìm thấy tab chọn chế độ:", mediaType);
  }

  // Đóng menu trước khi focus lại ô prompt
  await sendToBg({ type: "DEBUG_ESCAPE", tabId });
  await sleep(250);
  if (!clicked || !strict || selected) return clicked;
  const state = await sendToTab(tabId, { type: "GET_MODE_BTN", mediaType });
  return state?.alreadyMatched === true;
}

// ---------- Gắn ảnh tham chiếu từ thư viện Flow (click thật qua CDP) ----------
async function waitUi(tabId, kind, name, tries, exact = false) {
  let lastDebug = null;
  for (let t = 0; t < tries && running; t++) {
    const r = await sendToTab(tabId, { type: "GET_ASSET_UI", kind, name, exact });
    if (r && r.ok) return r;
    if (r?.debug) lastDebug = r.debug;
    await sleep(400);
  }
  if (lastDebug) diag("attach.ui_not_found", { kind, name, exact, debug: lastDebug });
  return null;
}
const clickAt = (tabId, p) =>
  sendToBg({ type: "DEBUG_CLICK", tabId, x: p.x, y: p.y });

async function attachReferences(tabId, refsText, { exact = false, target } = {}) {
  const names = splitRefs(refsText);
  for (const name of names) {
    if (!running) return { ok: false, error: "Đã dừng" };
    diag("attach.start", { name, exact, target: target || "ref" });

    // 1) mở hộp thoại bằng nút "+"
    const plus = await sendToTab(tabId, { type: "GET_REF_BTN", target });
    if (!plus?.ok) {
      diag("attach.plus_missing", { name, target, resp: plus });
      return { ok: false, error: target === "start-frame"
        ? "Không thấy ô khung hình đầu trong Flow"
        : "Không thấy nút “+” thêm ảnh" };
    }
    const c1 = await clickAt(tabId, plus);
    if (!c1 || !c1.ok) {
      diag("attach.plus_click_failed", { name, resp: c1 });
      return { ok: false, error: "Lỗi debugger khi bấm “+”: " + (c1?.error || "đóng F12 rồi thử lại") };
    }
    await sleep(800);

    // 2) ô tìm kiếm (nếu chưa thấy thì thử chọn mục "thành phần/thư viện" trong menu)
    let search = await waitUi(tabId, "search", null, 4, exact);
    if (!search) {
      const menu = await waitUi(tabId, "menu", null, 3, exact);
      if (menu) {
        diag("attach.open_menu", { name });
        await clickAt(tabId, menu);
        await sleep(800);
        search = await waitUi(tabId, "search", null, 5, exact);
      }
    }
    if (!search) {
      diag("attach.search_missing", { name });
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      return { ok: false, error: "Không thấy ô “Tìm kiếm thành phần”" };
    }

    // 3) gõ tên ảnh rồi chọn dòng kết quả
    const query = exact ? name.replace(/\.(?:png|jpe?g|webp)$/i, "") : name;
    const typed = await sendToBg({ type: "DEBUG_TYPE", tabId, x: search.x, y: search.y, text: query });
    if (!typed || !typed.ok) {
      diag("attach.type_failed", { name, query, resp: typed });
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      return { ok: false, error: "Không gõ được tên ảnh: " + (typed?.error || "") };
    }
    await sleep(1100);
    let row = await waitUi(tabId, "row", name, exact ? 18 : 6, exact);
    if (!row && running && query !== name) {
      const searchAgain = await waitUi(tabId, "search", null, 1, exact);
      if (searchAgain) {
        diag("attach.retry_full_name", { name });
        await sendToBg({ type: "DEBUG_TYPE", tabId, x: searchAgain.x, y: searchAgain.y, text: name });
        row = await waitUi(tabId, "row", name, 6, exact);
      }
    }
    if (!row) {
      diag("attach.row_missing", { name, query });
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      return { ok: false, error: `Không tìm thấy ảnh “${name}” trong thư viện` };
    }
    if (!(await clickAt(tabId, row))?.ok) {
      diag("attach.row_click_failed", { name });
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      return { ok: false, error: `Không chọn được ảnh “${name}”` };
    }
    await sleep(600);
    const attachment = () => target === "start-frame"
      ? sendToTab(tabId, { type: "STORY_FRAME_UI", kind: "attached" })
      : waitUi(tabId, "attached", name, 1, true);
    if (exact && (await attachment())?.ok) {
      diag("attach.ok_direct", { name, target: target || "ref" });
      continue;
    }

    // 4) bấm "Thêm vào câu lệnh" (nếu hộp thoại tự đóng sau khi click ảnh thì coi như đã gắn)
    const add = await waitUi(tabId, "add", null, 3, exact);
    if (add) {
      if (!(await clickAt(tabId, add))?.ok) {
        diag("attach.add_click_failed", { name });
        await sendToBg({ type: "DEBUG_ESCAPE", tabId });
        return { ok: false, error: `Không thêm được ảnh “${name}” vào prompt` };
      }
      await sleep(900);
    } else if (await waitUi(tabId, "search", null, 1, exact)) {
      diag("attach.add_missing", { name });
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      return { ok: false, error: "Không thấy nút “Thêm vào câu lệnh”" };
    }

    // hộp thoại còn mở thì đóng
    if (await waitUi(tabId, "search", null, 1, exact)) {
      await sendToBg({ type: "DEBUG_ESCAPE", tabId });
      await sleep(300);
    }
    if (exact) {
      let attached = false;
      for (let attempt = 0; attempt < 4 && running; attempt++) {
        attached = (await attachment())?.ok === true;
        if (attached) break;
        await sleep(300);
      }
      if (!attached) {
        diag("attach.chip_not_confirmed", { name, target: target || "ref" });
        return { ok: false, error: `Flow chưa gắn ảnh “${name}”` };
      }
    }
    diag("attach.ok", { name, target: target || "ref" });
  }
  return { ok: true };
}

function syncRunControls() {
  const storyActive = !!storyController;
  const busy = activeRun || storyActive;
  els.start.disabled = busy;
  els.restart.disabled = busy;
  if (els.storyImportPack) els.storyImportPack.disabled = busy;
  if (els.storyAnalyze) els.storyAnalyze.disabled = busy;
  els.storyRun.disabled = busy;
  if (els.storyExecute) els.storyExecute.disabled = busy || !preparedStory;
  if (els.storyExportPack) els.storyExportPack.disabled = busy || !preparedStory;
  if (els.storyExportMd) els.storyExportMd.disabled = busy || !preparedStory;
  if (els.storyClearPreview) els.storyClearPreview.disabled = busy;
  els.storyStop.hidden = !storyActive;
  els.storyStop.disabled = !storyActive || storyController.signal.aborted;
  els.storyMarkdown.disabled = busy;
  els.storyScript.disabled = busy;
  els.storyRefs.disabled = busy;
  els.storyEngine.disabled = busy;
  const showKey = els.storyEngine.value === "gemini";
  els.storyGeminiKeyPanel.hidden = !showKey;
  els.storyGeminiKey.disabled = busy || !showKey;
  if (els.storyRememberKey) els.storyRememberKey.disabled = busy || !showKey;
  if (els.storyGeminiModel) els.storyGeminiModel.disabled = busy || !showKey;
  if (els.storyLoadModels) els.storyLoadModels.disabled = busy || !showKey;
  els.stop.disabled = !running && (!storyController || storyController.signal.aborted);
}

function storyStatus(message, error = false) {
  els.storyStatus.textContent = message;
  els.storyStatus.dataset.error = String(error);
}

function readFileDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function readStoryImage(tabId, source, signal) {
  const data = await sendToTab(tabId, { type: "TODATAURL", src: source });
  if (/^data:image\/(?:png|jpeg|webp);base64,/i.test(data?.dataUrl || "")) return data.dataUrl;

  const url = new URL(source);
  if (url.protocol === "https:" && FLOW_MEDIA_HOSTS.has(url.hostname)) {
    // Side panel có quyền đọc CDN khi tab Flow không đọc được ảnh khác miền.
    const response = await fetch(url, { credentials: "include", signal });
    if (response.ok) return readFileDataUrl(await response.blob());
  }
  throw new Error("Không đọc được ảnh đã tạo trên Flow.");
}

async function uploadStoryImage(tabId, stem, dataUrl, signal) {
  const format = /^data:image\/(png|jpeg|webp);base64,/i.exec(dataUrl || "")?.[1];
  if (!format) throw new Error("Flow cần ảnh PNG, JPEG hoặc WebP để tải lên.");
  const name = `${stem}.${format === "jpeg" ? "jpg" : format.toLowerCase()}`;
  diag("upload.start", { name, format, size: dataUrl.length });
  signal.throwIfAborted();
  const menu = await sendToTab(tabId, { type: "GET_PROJECT_UPLOAD", step: "menu" });
  if (!menu?.ok || !(await clickAt(tabId, menu))?.ok) {
    diag("upload.menu_failed", { name, menu });
    throw new Error(menu?.error || "Không mở được menu tải ảnh lên của dự án Flow.");
  }

  try {
    await sleep(300);
    const upload = await sendToTab(tabId, { type: "GET_PROJECT_UPLOAD", step: "upload" });
    if (!upload?.ok) {
      diag("upload.button_missing", { name, upload });
      throw new Error(upload?.error || "Không thấy nút tải ảnh lên trong dự án Flow.");
    }
    signal.throwIfAborted();
    const result = await sendToBg({
      type: "DEBUG_UPLOAD",
      tabId,
      x: upload.x,
      y: upload.y,
      files: [{ name, dataUrl }],
    });
    const consent = await sendToTab(tabId, {
      type: "GET_PROJECT_UPLOAD",
      step: "consent",
      uploadedName: result?.ok ? name : undefined,
    });
    if (!result?.ok || consent?.error) {
      diag("upload.failed", { name, result, consent });
      throw new Error(consent?.error || result?.error || "Không tải được ảnh lên Flow.");
    }
    diag("upload.ok", { name });
    return name;
  } catch (error) {
    const state = await sendToTab(tabId, { type: "GET_PROJECT_UPLOAD", step: "consent" });
    if (!state?.error) await sendToBg({ type: "DEBUG_ESCAPE", tabId });
    throw error;
  }
}

async function ensureFrameMode(tabId) {
  const settings = await sendToTab(tabId, { type: "STORY_FRAME_UI", kind: "settings" });
  if (!settings?.ok || !(await clickAt(tabId, settings))?.ok) {
    diag("frame_mode.settings_failed", settings);
    throw new Error("Không mở được cài đặt video để chọn Khung hình.");
  }
  try {
    await sleep(350);
    const frames = await sendToTab(tabId, { type: "STORY_FRAME_UI", kind: "frames" });
    if (!frames?.ok || (!frames.alreadyMatched && !(await clickAt(tabId, frames))?.ok)) {
      diag("frame_mode.option_failed", frames);
      throw new Error("Không chuyển được video sang chế độ Khung hình.");
    }
    if (!frames.alreadyMatched) {
      await sleep(350);
      const selected = await sendToTab(tabId, { type: "STORY_FRAME_UI", kind: "frames" });
      if (!selected?.alreadyMatched) {
        diag("frame_mode.not_confirmed", selected);
        throw new Error("Flow chưa xác nhận chế độ Khung hình.");
      }
    }
    diag("frame_mode.ok", { alreadyMatched: Boolean(frames.alreadyMatched) });
  } finally {
    await sendToBg({ type: "DEBUG_ESCAPE", tabId });
  }
}

async function verifyStoryRefState(tabId, { isStartFrame = false, expectedCount = 0 } = {}) {
  const state = await sendToTab(tabId, { type: "STORY_REF_STATE" });
  diag("ref.verify", { isStartFrame, expectedCount, state });
  if (!state?.ok) return { ok: true }; // tương thích nếu content script chưa có handler
  if (isStartFrame) {
    return state.startFrame === true
      ? { ok: true }
      : { ok: false, error: "Flow chưa gắn khung hình đầu vào ô prompt." };
  }
  if (state.count !== expectedCount) {
    return {
      ok: false,
      error: `Số ảnh ref trong ô prompt không khớp (cần ${expectedCount}, Flow đang có ${state.count}).`,
    };
  }
  return { ok: true };
}

async function prepareStoryItem(tabId, item, story) {
  const { signal } = storyController;
  if (item.frameFrom) await ensureFrameMode(tabId);
  signal.throwIfAborted();

  let frameName = "";
  const names = [];
  if (item.frameFrom) {
    const source = story.frames.get(item.frameFrom);
    if (!source) throw new Error("Ảnh đầu cảnh chưa tạo thành công.");
    const dataUrl = await readStoryImage(tabId, source, signal);
    frameName = await uploadStoryImage(tabId, `flow-frame-${story.id}-${item.frameFrom}`, dataUrl, signal);
    signal.throwIfAborted();
  } else {
    for (const id of item.referenceIds) {
      signal.throwIfAborted();
      const asset = story.assets.get(id);
      if (!asset) throw new Error("Thiếu ảnh tham chiếu của cảnh.");
      if (asset.source === "library") {
        names.push(asset.name);
      } else {
        if (!story.uploads.has(id)) {
          let dataUrl;
          if (asset.source === "generated") {
            const source = story.generatedReferences.get(id);
            if (!source) throw new Error(`Ảnh tham chiếu “${asset.name}” chưa tạo thành công.`);
            dataUrl = await readStoryImage(tabId, source, signal);
          } else {
            dataUrl = await readFileDataUrl(asset.file);
          }
          const stem = `flow-ref-${story.id}-${story.uploads.size + 1}`;
          story.uploads.set(id, await uploadStoryImage(tabId, stem, dataUrl, signal));
        }
        names.push(story.uploads.get(id));
      }
    }
  }

  const attachAndVerify = async () => {
    signal.throwIfAborted();
    const cleared = await sendToTab(tabId, { type: "STORY_CLEAR_REFS" });
    diag("ref.clear", { sceneId: item.sceneId, cleared });
    if (!cleared?.ok) return { ok: false, error: cleared?.error || "Không dọn được ảnh tham chiếu của prompt trước." };
    if (item.frameFrom) {
      const frame = await attachReferences(tabId, [frameName], { exact: true, target: "start-frame" });
      if (!frame.ok) return frame;
      return verifyStoryRefState(tabId, { isStartFrame: true, expectedCount: 1 });
    }
    if (names.length) {
      const result = await attachReferences(tabId, names, { exact: true });
      if (!result.ok) return result;
    }
    return verifyStoryRefState(tabId, { isStartFrame: false, expectedCount: names.length });
  };

  let attemptResult = await attachAndVerify();
  if (!attemptResult.ok && running) {
    diag("ref.retry", { sceneId: item.sceneId, reason: attemptResult.error });
    await sleep(500);
    if (running) attemptResult = await attachAndVerify();
  }
  if (!attemptResult.ok) {
    const error = new Error(attemptResult.error);
    error.stopQueue = true;
    throw error;
  }
}

function awaitDownload(downloadId, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      chrome.downloads.onChanged.removeListener(changed);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    }
    function onAbort() {
      finish(signal.reason);
    }
    function checkState(state) {
      if (state === "complete") finish();
      if (state === "interrupted") finish(new Error("Chrome đã gián đoạn quá trình tải file."));
    }
    function changed(event) {
      if (event.id === downloadId) checkState(event.state?.current);
    }
    if (signal.aborted) return onAbort();
    chrome.downloads.onChanged.addListener(changed);
    signal.addEventListener("abort", onAbort, { once: true });
    chrome.downloads.search({ id: downloadId })
      .then(([item]) => {
        if (item) checkState(item.state);
        else finish(new Error("Chrome không tìm thấy lượt tải file."));
      })
      .catch(finish);
  });
}

async function downloadStoryPlan(plan, original, signal) {
  const markdown = StoryPlanner.formatMarkdown(plan, original);
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const title = safeName(plan.title) || "kich-ban";
  try {
    const id = await chrome.downloads.download({
      url,
      filename: `${downloadFolder()}/${title}-ke-hoach.md`,
      conflictAction: "uniquify",
      saveAs: false,
    });
    await awaitDownload(id, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function waitForStorySubmission(tabId, prompt) {
  let state;
  for (let poll = 0; poll < 18 && running; poll++) {
    if (poll > 0) await sleep(300);
    if (!running) break;
    state = await sendToTab(tabId, { type: "STORY_SUBMIT_STATE", prompt });
    if (state?.state === "accepted" || state?.state === "changed") break;
  }
  return state;
}

async function submitQueuePrompt(tabId, box, prompt, story) {
  const initial = story && await sendToTab(tabId, { type: "STORY_SUBMIT_UI" });
  if (!running) return { ok: false };
  if (!story || initial?.legacy) {
    return sendToBg({ type: "DEBUG_SUBMIT", tabId, x: box.x, y: box.y, prompt });
  }

  const typed = await sendToBg({ type: "DEBUG_TYPE", tabId, x: box.x, y: box.y, text: prompt });
  if (!typed?.ok) return typed;
  const findButton = (focus) => sendToTab(tabId, { type: "STORY_SUBMIT_UI", prompt, focus });
  const canClick = (button) => Number.isFinite(button?.x) && Number.isFinite(button?.y);
  let button;
  for (let attempt = 0; attempt < 4 && running; attempt++) {
    button = await findButton(true);
    if (button?.ok && (button.focused || canClick(button))) break;
    if (attempt < 3) await sleep(300);
  }
  if (!running) return { ok: false };
  if (!button?.ok || (!button.focused && !canClick(button))) {
    return { ok: false, flowError: "Không tìm thấy nút tạo sẵn sàng cho prompt này trên Flow." };
  }

  const activate = (enter, target) => enter ? sendToBg({ type: "DEBUG_ENTER", tabId }) : clickAt(tabId, target);
  const canRetry = (result) => result?.state === "pending" && result.activated === false;
  const firstUsedEnter = button.focused;
  const sent = await activate(firstUsedEnter, button);
  if (!sent?.ok) return sent;
  let state = await waitForStorySubmission(tabId, prompt);
  if (state?.state === "accepted") return { ok: true };

  // Try the other input method only while the exact draft is still unsent.
  if (running && canRetry(state)) {
    button = await findButton(!firstUsedEnter);
    state = await sendToTab(tabId, { type: "STORY_SUBMIT_STATE", prompt });
    if (state?.state === "accepted") return { ok: true };
    const alternateReady = firstUsedEnter ? canClick(button) : button?.focused;
    if (running && canRetry(state) && button?.ok && alternateReady) {
      const retry = await activate(!firstUsedEnter, button);
      if (!retry?.ok) return retry;
      state = await waitForStorySubmission(tabId, prompt);
      if (state?.state === "accepted") return { ok: true };
    }
  }
  return { ok: false, flowError: "Flow chưa xác nhận đã gửi prompt. Hàng đợi đã dừng ở lượt này." };
}

// ---------- Vòng lặp chính ----------
async function run(fresh = false, story = null) {
  if (activeRun || (!story && storyController)) return;
  activeRun = true;
  syncRunControls();
  try {
    return await runQueue(fresh, story);
  } finally {
    activeRun = false;
    syncRunControls();
  }
}

async function runQueue(fresh, story) {
  const tab = await checkConnection();
  if (!tab) return;

  const list = story ? story.jobs : promptList;
  if (list.length === 0) {
    setConn(false, "Chưa có prompt nào");
    return;
  }

  // Tiếp tục từ chỗ dừng nếu hàng đợi cũ còn khớp danh sách prompt và còn mục chưa chạy
  const isOpen = (s) => s === "pending" || s === "generating";
  const canResume =
    !story && !fresh &&
    items.length === list.length &&
    items.length > 0 &&
    items.some((it) => isOpen(it.status)) &&
    items.some((it) => !isOpen(it.status)) &&
    items.every((it, k) => !it.sceneId && !it.producesReference &&
      it.prompt === list[k].prompt && it.mediaType === list[k].mediaType);

  if (canResume) {
    items.forEach((it) => {
      if (it.status === "generating") it.status = "pending";
    });
  } else {
    items = list.map((it) => ({ ...it, status: "pending", error: "" }));
  }
  renderQueue();

  storyController?.signal.throwIfAborted();
  running = true;
  runTabId = tab.id;
  syncRunControls();

  try {
    // Phiên mới thì khởi tạo bộ nhớ media đã thấy (tránh tải lặp); tiếp tục thì giữ nguyên
    if (!canResume) {
      const reset = await sendToTab(tab.id, { type: "RESET_RUN" });
      diag("queue.reset", { tabId: tab.id, total: items.length, reset });
      if (story && !reset?.ok) throw new Error("Không khởi tạo được nhận diện kết quả trên tab Flow.");
    }

    for (let i = 0; i < items.length; i++) {
      if (!running) break;
      if (!isOpen(items[i].status)) continue; // bỏ qua mục đã xong/lỗi khi tiếp tục

      const item = items[i];
      item.status = "generating";
      item.error = "";
      renderQueue();
      diag("job.start", {
        index: i + 1,
        total: items.length,
        sceneId: item.sceneId || "",
        producesReference: item.producesReference || "",
        frameFrom: item.frameFrom || "",
        mediaType: item.mediaType,
        timeRange: item.timeRange || "",
        refCount: (item.referenceIds || []).length,
      });

      try {
        if (story && item.frameFrom && !story.frames.has(item.frameFrom)) {
          throw new Error("Bỏ qua video vì ảnh đầu cảnh chưa tạo được.");
        }
        const modeReady = await ensureFlowMode(tab.id, item.mediaType, !!story);
        diag("job.mode", { index: i + 1, mediaType: item.mediaType, modeReady });
        if (story && !modeReady) throw new Error("Flow chưa chuyển đúng chế độ tạo media.");
        if (story && running) await prepareStoryItem(tab.id, item, story);
      } catch (error) {
        item.status = running ? "error" : "pending";
        if (!running) break;
        item.error = error.message || String(error);
        diag("job.prepare_error", { index: i + 1, error: item.error, stopQueue: Boolean(error.stopQueue) });
        renderQueue();
        if (error.stopQueue) {
          setConn(false, item.error);
          break;
        }
        continue;
      }
      if (!running) { item.status = "pending"; break; }

      // Gắn ảnh cho danh sách prompt nhập thủ công.
      if (!story && item.useRef && splitRefs(item.refs).length) {
        const ref = await attachReferences(tab.id, items[i].refs);
        if (!running) { items[i].status = "pending"; break; }
        if (!ref.ok) {
          items[i].status = "error";
          items[i].error = "Ảnh tham chiếu: " + (ref.error || "lỗi không xác định");
          setConn(false, items[i].error);
          renderQueue();
          continue;
        }
      }

      const box = await sendToTab(tab.id, { type: "GET_BOX" });
      if (!running) { items[i].status = "pending"; break; }
      if (!box || !box.ok) {
        items[i].status = "error";
        items[i].error = (box && box.error) || "Không tìm thấy ô prompt";
        diag("job.box_missing", { index: i + 1, box });
        setConn(false, items[i].error);
        renderQueue();
        continue;
      }

      // 2) Gõ và gửi prompt qua chrome.debugger.
      const typed = await submitQueuePrompt(tab.id, box, item.prompt, story);
      diag("job.submit", { index: i + 1, ok: Boolean(typed?.ok), error: typed?.flowError || typed?.error || "" });
      if (!running) { items[i].status = "pending"; break; }
      if (!typed || !typed.ok) {
        items[i].status = "error";
        items[i].error = typed?.flowError || (
          typed?.error
            ? "Lỗi debugger: " + typed.error + " (đóng DevTools F12 trên tab Flow rồi thử lại)"
            : "Không gõ được (hãy đóng DevTools F12 trên tab Flow)"
        );
        setConn(false, items[i].error);
        renderQueue();
        // Preserve the draft and stop if submission failed or remains uncertain.
        break;
      }

      // 3) chờ ảnh/video mới rồi tải
      const waitStarted = Date.now();
      const resp = await sendToTab(tab.id, {
        type: "WAIT_MEDIA",
        mediaType: items[i].mediaType,
        pauseOnFailure: !story?.automatic,
        prompt: items[i].prompt,
      });
      diag("job.wait_media", {
        index: i + 1,
        ok: Boolean(resp?.ok),
        timeout: Boolean(resp?.timeout),
        ms: Date.now() - waitStarted,
        src: resp?.src ? String(resp.src).slice(0, 120) : "",
        tileKeys: resp?.tileKeys || [],
        error: resp?.error || "",
      });
      if (!running) { items[i].status = "pending"; break; }

      if (resp && resp.ok && resp.src) {
        try {
          if (story && item.producesReference) {
            story.generatedReferences.set(item.producesReference, resp.src);
          } else if (story && item.mediaType === "image") {
            story.frames.set(item.sceneId, resp.src);
          }
          const downloadId = await downloadMedia(resp.src, i + 1, item, tab.id);
          if (story) await awaitDownload(downloadId, storyController.signal);
          items[i].status = "done";
          diag("job.done", { index: i + 1, downloadId });
        } catch (e) {
          if (!running) { item.status = "pending"; break; }
          console.warn("Download lỗi:", e);
          items[i].status = "error";
          items[i].error = "Lỗi tải file: " + (e.message || e);
          diag("job.download_error", { index: i + 1, error: items[i].error });
        }
      } else if (resp && resp.timeout) {
        items[i].status = "timeout";
        items[i].error = "Hết thời gian chờ kết quả";
      } else {
        items[i].status = "error";
        items[i].error = (resp && resp.error) || "Không nhận được phản hồi từ tab Flow";
      }
      renderQueue();

      // nghỉ ngẫu nhiên trước prompt kế (trừ prompt cuối)
      if (i < items.length - 1 && running) {
        await sleep(randDelay());
      }
    }
  } finally {
    // xong hàng đợi -> tách debugger để thanh vàng biến mất
    await sendToBg({ type: "DEBUG_DETACH" });
    running = false;
    runTabId = null;
    syncRunControls();
    renderQueue();
  }
  return items;
}

async function stop() {
  storyController?.abort();
  if (!running) {
    syncRunControls();
    return;
  }
  running = false;
  syncRunControls();
  if (runTabId !== null) await sendToTab(runTabId, { type: "STOP" });
}

function parseTimeSec(value) {
  if (!value) return NaN;
  const parts = String(value).trim().replace(",", ".").split(":");
  if (parts.length < 2) return NaN;
  const sec = Number(parts.pop());
  const whole = parts.reduce((sum, p) => sum * 60 + Number(p), 0) * 60 + sec;
  return Number.isFinite(whole) ? whole : NaN;
}

function renderStoryPreview(prepared) {
  if (!els.storyPreview) return;
  if (!prepared) {
    els.storyPreview.hidden = true;
    return;
  }
  const { plan, summary, lint } = prepared;
  const assetById = new Map(plan.assets.map((asset) => [asset.id, asset]));
  els.storyPreview.hidden = false;
  els.previewTitle.textContent = plan.title;
  els.previewMeta.textContent = summary;

  const warningLines = [];
  for (const msg of lint.missingRefs) warningLines.push(`⚠ ${msg}`);
  for (const msg of lint.pacingIssues || []) warningLines.push(`⚠ Nhịp cảnh: ${msg}`);
  for (const hit of lint.safety) {
    warningLines.push(`⚠ Từ khóa rủi ro bộ lọc Flow — ${hit.target}: ${hit.matches.join(", ")}`);
  }
  if (lint.unreferencedScenes.length) {
    warningLines.push(`ℹ Cảnh chưa có ref: ${lint.unreferencedScenes.join(", ")}`);
  }
  if (warningLines.length) {
    els.previewWarnings.hidden = false;
    els.previewWarnings.innerHTML = `<strong>Cảnh báo trước khi chạy (${warningLines.length})</strong><ul>` +
      warningLines.map((line) => `<li>${escapeHtml(line)}</li>`).join("") + "</ul>";
  } else {
    els.previewWarnings.hidden = true;
    els.previewWarnings.innerHTML = "";
  }

  const generatedAssets = plan.assets.filter((asset) => asset.source === "generated");
  const otherAssets = plan.assets.filter((asset) => asset.source !== "generated");
  els.previewRefsWrap.hidden = plan.assets.length === 0;
  els.previewRefsCount.textContent = generatedAssets.length
    ? `${generatedAssets.length} ref tạo mới${otherAssets.length ? ` · ${otherAssets.length} ref có sẵn` : ""}`
    : `${otherAssets.length} ref có sẵn`;
  els.previewRefs.innerHTML = "";
  for (const asset of plan.assets) {
    const li = document.createElement("li");
    li.className = "pvitem";
    const parents = (asset.referenceIds || [])
      .map((id) => assetById.get(id)?.name)
      .filter(Boolean);
    const roleLabel = asset.source === "generated"
      ? (ROLE_LABELS[asset.role] || asset.role)
      : (asset.source === "local" ? "Ảnh máy" : "Thư viện Flow");
    const parentHtml = parents.length
      ? `<div class="pvitem__refs">${parents.map((p) => `<span class="refchip">← ${escapeHtml(p)}</span>`).join("")}</div>`
      : "";
    const promptHtml = asset.prompt
      ? `<div class="pvitem__prompt">${escapeHtml(asset.prompt)}</div>`
      : "";
    li.innerHTML = `
      <div class="pvitem__head">
        <span class="kind kind--image">${asset.source === "generated" ? "REF" : "FILE"}</span>
        <span class="pvitem__name">${escapeHtml(asset.name)}</span>
        <span class="pvitem__role">${escapeHtml(roleLabel)}</span>
      </div>
      ${parentHtml}
      ${promptHtml}`;
    els.previewRefs.appendChild(li);
  }

  els.previewScenesCount.textContent = `${plan.scenes.length} cảnh`;
  els.previewScenes.innerHTML = "";
  const maxShotSec = plan.pacing?.maxShotSeconds || 6;
  plan.scenes.forEach((scene, index) => {
    const li = document.createElement("li");
    li.className = "pvitem";
    const dur = scene.startTime && scene.endTime
      ? Number((parseTimeSec(scene.endTime) - parseTimeSec(scene.startTime)).toFixed(1))
      : NaN;
    const durText = Number.isFinite(dur) && dur > 0 ? ` (${dur}s)` : "";
    const timeClass = Number.isFinite(dur) && dur > maxShotSec ? "time time--warn" : "time";
    const timeBadge = scene.startTime
      ? `<span class="${timeClass}">${escapeHtml(scene.startTime)} - ${escapeHtml(scene.endTime)}${escapeHtml(durText)}</span>`
      : "";
    const kindLabel = scene.mediaType === "video" ? "VIDEO" : "IMG";
    const refChips = scene.assetIds
      .map((id) => assetById.get(id)?.name)
      .filter(Boolean)
      .map((name) => `<span class="refchip">🖼 ${escapeHtml(name)}</span>`);
    const missingChips = (scene.missingReferences || [])
      .map((name) => `<span class="refchip refchip--warn">⚠ Thiếu: ${escapeHtml(name)}</span>`);
    const refsHtml = refChips.length || missingChips.length
      ? `<div class="pvitem__refs">${refChips.join("")}${missingChips.join("")}</div>`
      : `<div class="pvitem__refs"><span class="refchip refchip--none">Không gắn ref</span></div>`;
    const motionHtml = scene.videoPrompt
      ? `<div class="pvitem__motion">🎬 ${escapeHtml(scene.videoPrompt)}</div>`
      : "";
    li.innerHTML = `
      <div class="pvitem__head">
        <span class="num">#${index + 1}</span>
        <span class="kind kind--${scene.mediaType}">${kindLabel}</span>
        ${timeBadge}
        <span class="pvitem__name">${escapeHtml(scene.title)}</span>
      </div>
      ${refsHtml}
      <div class="pvitem__prompt">${escapeHtml(scene.imagePrompt)}</div>
      ${motionHtml}`;
    els.previewScenes.appendChild(li);
  });
}

function invalidatePreparedStory() {
  if (!preparedStory) return;
  preparedStory = null;
  renderStoryPreview(null);
  syncRunControls();
}

async function planCurrentStory(signal, { allowUnresolved = false } = {}) {
  const file = els.storyMarkdown.files[0];
  const original = els.storyScript.value.trim();
  const useGemini = els.storyEngine.value === "gemini";
  if (!file && !original) {
    throw new Error("Chọn tệp Markdown hoặc nhập câu chuyện gốc.");
  }

  storyStatus("Đang đọc kịch bản…");
  const markdown = file ? await file.text() : "";
  const files = Array.from(els.storyRefs.files);
  const scriptOnly = !file && files.length === 0;
  diag("plan.start", {
    engine: useGemini ? "gemini" : "local",
    hasFile: Boolean(file),
    markdownLen: markdown.length,
    storyLen: original.length,
    localFiles: files.map((f) => f.name),
    allowUnresolved,
  });

  const analyzeStory = async (story, generateReferences) => {
    const duration = StoryPlanner.extractDurationRequirement(story) ||
      StoryPlanner.extractDurationRequirement(markdown);
    const pacing = StoryPlanner.extractPacingRequirement(markdown, story);
    const apiKey = useGemini ? els.storyGeminiKey.value.trim() : "";
    let preferredModel = (els.storyGeminiModel?.value || "auto").trim() || "auto";
    const onGeminiLog = (step, detail) => {
      diag(step, detail);
      if (step === "gemini.parsed" && detail?.model && preferredModel === "auto") {
        preferredModel = detail.model;
      }
    };
    const requestDraft = (timelineFeedback) => {
      signal.throwIfAborted();
      const input = { markdown, story, files, generateReferences, duration, pacing, timelineFeedback };
      const onStatus = (message) => {
        if (!signal.aborted) storyStatus(timelineFeedback ? `Đang lập lại timeline. ${message}` : message);
      };
      return useGemini
        ? StoryGemini.analyze({
            apiKey,
            request: StoryLocal.buildRequest(input),
            signal,
            onStatus,
            model: preferredModel,
            onLog: onGeminiLog,
          })
        : StoryLocal.analyze({ ...input, signal, onStatus });
    };
    const validate = (draft) => StoryPlanner.validateDraft(draft, files, story, {
      generateReferences,
      duration,
      pacing,
      allowUnresolved,
    });
    const draft = await requestDraft();
    try {
      return validate(draft);
    } catch (error) {
      if (error.code !== "INVALID_TIMELINE_DURATION") throw error;
      diag("plan.retry_duration", { reason: error.message });
      return validate(await requestDraft(error.message));
    }
  };

  let plan;
  let automaticStory = "";
  if (scriptOnly) {
    automaticStory = original;
    plan = await analyzeStory(original, true);
  } else {
    try {
      plan = StoryPlanner.analyzeMarkdown({ markdown, story: original, files });
    } catch (error) {
      if (error.code !== "NEEDS_STRUCTURED_STORY" || !error.story) throw error;
      const generateReferences = files.length === 0;
      if (generateReferences) automaticStory = error.story;
      plan = await analyzeStory(error.story, generateReferences);
    }
  }
  signal.throwIfAborted();

  const prepared = buildPreparedStory(plan, {
    automaticStory,
    hasMarkdownFile: Boolean(file),
    originalInput: automaticStory || original,
    fromPack: false,
  });
  const { jobs, lint, summary } = prepared;
  const assetById = new Map(plan.assets.map((asset) => [asset.id, asset]));
  diag("plan.ready", {
    title: plan.title,
    summary,
    jobs: jobs.length,
    refs: plan.assets.map((a) => ({
      id: a.id, name: a.name, source: a.source, role: a.role || "",
      basedOn: (a.referenceIds || []).map((id) => assetById.get(id)?.name || id),
    })),
    scenes: plan.scenes.map((s, idx) => ({
      n: idx + 1, mediaType: s.mediaType, time: s.startTime ? `${s.startTime}-${s.endTime}` : "",
      refs: s.assetIds.map((id) => assetById.get(id)?.name || id),
      missing: s.missingReferences || [],
    })),
    lint,
  });

  preparedStory = prepared;
  renderStoryPreview(prepared);
  persistLastStoryPack(prepared);
  return prepared;
}

function buildPreparedStory(plan, { automaticStory = "", hasMarkdownFile = false, originalInput = "", fromPack = false } = {}) {
  const jobs = StoryPlanner.buildQueue(plan);
  const lint = StoryPlanner.lintPlan(plan);
  const generatedCount = jobs.filter((job) => job.producesReference).length;
  const total = [`${plan.scenes.length} cảnh`];
  if (Number.isFinite(plan.durationSeconds)) total.push(`${plan.durationSeconds} giây`);
  total.push(`${plan.characters.length} nhân vật`, `${plan.settings.length} bối cảnh`);
  if (generatedCount) total.push(`${generatedCount} ảnh ref`);
  const summary = total.join(" · ");
  return {
    plan,
    jobs,
    summary,
    lint,
    automaticStory,
    hasMarkdownFile,
    originalInput,
    fromPack,
  };
}

function persistLastStoryPack(prepared) {
  if (!prepared?.plan) return;
  const hasLocal = (prepared.plan.assets || []).some((a) => a.source === "local");
  if (hasLocal) return;
  try {
    const pack = StoryPlanner.exportPack(prepared.plan, prepared.originalInput);
    chrome.storage.local.set({ lastStoryPack: pack });
  } catch (_) {}
}

function clearPreparedPreview() {
  if (activeRun || storyController) return;
  preparedStory = null;
  renderStoryPreview(null);
  if (chrome.storage.local.remove) chrome.storage.local.remove("lastStoryPack");
  else chrome.storage.local.set({ lastStoryPack: null });
  syncRunControls();
}

async function downloadStoryPack(plan, original, signal) {
  const pack = StoryPlanner.exportPack(plan, original);
  const text = JSON.stringify(pack, null, 2);
  const url = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
  const title = safeName(plan.title) || "kich-ban";
  try {
    const id = await chrome.downloads.download({
      url,
      filename: `${downloadFolder()}/${title}-bo-prompt.json`,
      conflictAction: "uniquify",
      saveAs: false,
    });
    await awaitDownload(id, signal);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function exportPreparedPack() {
  if (!preparedStory) return;
  const controller = new AbortController();
  try {
    await downloadStoryPack(preparedStory.plan, preparedStory.originalInput, controller.signal);
    storyStatus("Đã lưu bộ prompt (.json) vào thư mục tải xuống — có thể mang sang máy khác nạp lại.");
  } catch (error) {
    storyStatus("Không lưu được bộ prompt: " + (error.message || error), true);
  }
}

async function importStoryPackFile(file) {
  if (!file || activeRun || storyController) return;
  resetDiagLog();
  try {
    const text = await file.text();
    const files = Array.from(els.storyRefs.files);
    const trimmed = text.trim();
    const isJson = /\.json$/i.test(file.name || "") || trimmed.startsWith("{");
    let plan;
    let originalStory = "";
    if (isJson) {
      const imported = StoryPlanner.importPack(trimmed, files);
      plan = imported.plan;
      originalStory = imported.originalStory;
    } else {
      plan = StoryPlanner.analyzeMarkdown({ markdown: text, files });
    }
    const prepared = buildPreparedStory(plan, {
      automaticStory: "",
      hasMarkdownFile: true,
      originalInput: originalStory,
      fromPack: true,
    });
    preparedStory = prepared;
    renderStoryPreview(prepared);
    persistLastStoryPack(prepared);
    syncRunControls();
    diag("pack.imported", {
      file: file.name || "",
      format: isJson ? "json" : "markdown",
      title: plan.title,
      summary: prepared.summary,
      jobs: prepared.jobs.length,
    });
    storyStatus(`Đã nạp bộ prompt “${plan.title}” (${prepared.summary}). Bấm “Chạy trên Flow” để tự động tạo & tải về.`);
  } catch (error) {
    diag("pack.import_error", error.message || String(error));
    storyStatus(error.message || String(error), true);
  }
}

async function runPreparedStoryCore(prepared, signal, { savePlan = false } = {}) {
  const { plan, jobs, summary, automaticStory, originalInput, fromPack } = prepared;
  if (savePlan) {
    storyStatus("Đang lưu kế hoạch Markdown…");
    await downloadStoryPlan(plan, originalInput, signal);
    diag("plan.saved_md", { title: plan.title });
  }
  storyStatus(`${summary}. Đang chạy ${jobs.length} lượt tạo trên Flow…`);
  const result = await run(true, {
    id: crypto.randomUUID().slice(0, 8),
    automatic: Boolean(automaticStory || fromPack),
    jobs,
    assets: new Map(plan.assets.map((asset) => [asset.id, asset])),
    frames: new Map(),
    generatedReferences: new Map(),
    uploads: new Map(),
  });
  if (signal.aborted) storyStatus("Đã dừng kịch bản.");
  else if (!result) storyStatus("Hãy mở dự án Google Flow rồi chạy lại.", true);
  else {
    const done = result.filter((item) => item.status === "done").length;
    const planSaved = savePlan ? " Đã lưu kế hoạch .md." : "";
    storyStatus(`${summary}. Đã tải ${done}/${result.length} tệp ảnh và video.${planSaved}`, done !== result.length);
  }
}

async function analyzeStoryPreview() {
  if (activeRun || storyController) return;
  const file = els.storyMarkdown.files[0];
  const original = els.storyScript.value.trim();
  if (!file && !original) {
    storyStatus("Chọn tệp Markdown hoặc nhập câu chuyện gốc.", true);
    return;
  }
  resetDiagLog();
  storyController = new AbortController();
  const { signal } = storyController;
  syncRunControls();
  try {
    const prepared = await planCurrentStory(signal, { allowUnresolved: true });
    const warnCount = prepared.lint.missingRefs.length + prepared.lint.safety.length;
    storyStatus(
      warnCount
        ? `${prepared.summary}. Có ${warnCount} cảnh báo — kiểm tra bên dưới rồi bấm “Chạy trên Flow”.`
        : `${prepared.summary}. Đã sẵn sàng — kiểm tra bên dưới rồi bấm “Chạy trên Flow”.`,
      false
    );
  } catch (error) {
    diag("plan.error", error.message || String(error));
    storyStatus(signal.aborted ? "Đã dừng kịch bản." : error.message || String(error), !signal.aborted);
  } finally {
    storyController.abort();
    storyController = null;
    syncRunControls();
  }
}

async function executePreparedStory() {
  if (activeRun || storyController || !preparedStory) return;
  const prepared = preparedStory;
  storyController = new AbortController();
  const { signal } = storyController;
  syncRunControls();
  try {
    const savePlan = !prepared.fromPack && Boolean(prepared.automaticStory);
    await runPreparedStoryCore(prepared, signal, { savePlan });
  } catch (error) {
    diag("execute.error", error.message || String(error));
    storyStatus(signal.aborted ? "Đã dừng kịch bản." : error.message || String(error), !signal.aborted);
  } finally {
    storyController.abort();
    storyController = null;
    syncRunControls();
  }
}

async function exportPreparedPlan() {
  if (!preparedStory) return;
  const controller = new AbortController();
  try {
    await downloadStoryPlan(preparedStory.plan, preparedStory.originalInput, controller.signal);
    storyStatus("Đã tải tệp kế hoạch .md vào thư mục tải xuống.");
  } catch (error) {
    storyStatus("Không tải được tệp kế hoạch .md: " + (error.message || error), true);
  }
}

async function startStory() {
  if (activeRun || storyController) return;
  const file = els.storyMarkdown.files[0];
  const original = els.storyScript.value.trim();
  if (!file && !original) {
    storyStatus("Chọn tệp Markdown hoặc nhập câu chuyện gốc.", true);
    return;
  }

  resetDiagLog();
  storyController = new AbortController();
  const { signal } = storyController;
  syncRunControls();
  try {
    const prepared = await planCurrentStory(signal, { allowUnresolved: false });
    const savePlan = !prepared.hasMarkdownFile && Boolean(prepared.automaticStory);
    await runPreparedStoryCore(prepared, signal, { savePlan });
  } catch (error) {
    diag("story.error", error.message || String(error));
    storyStatus(signal.aborted ? "Đã dừng kịch bản." : error.message || String(error), !signal.aborted);
  } finally {
    storyController.abort();
    storyController = null;
    syncRunControls();
  }
}

// ---------- Sự kiện ----------
// Form thêm prompt
function openModal() {
  els.modalText.value = "";
  refreshCount();
  els.modal.hidden = false;
  els.modalText.focus();
}
function closeModal() {
  els.modal.hidden = true;
}
els.addPrompt.addEventListener("click", openModal);
els.modalCancel.addEventListener("click", closeModal);
els.modalText.addEventListener("input", refreshCount);
els.modalAdd.addEventListener("click", () => {
  const added = parsePrompts(els.modalText.value);
  if (added.length) {
    promptList = promptList.concat(added);
    saveSettings();
    renderPromptList();
  }
  closeModal();
});
// Xuất toàn bộ danh sách prompt ra đúng định dạng có thể dán lại vào form "Thêm prompt"
function promptListToText() {
  return promptList
    .map((p) => {
      const tag = p.mediaType === "video" ? "[VIDEO - Image-to-Video]" : "[IMAGE]";
      const head = p.timeRange ? `[${p.timeRange}] ${tag}` : tag;
      const refLines = p.useRef
        ? splitRefs(p.refs).map((r, k) => `\n[ref ${k + 1}: ${r}]`).join("")
        : "";
      return `${head}\n${p.prompt}${refLines}`;
    })
    .join("\n\n");
}
els.copyAll.addEventListener("click", async () => {
  if (!promptList.length) return;
  const text = promptListToText();
  try {
    await navigator.clipboard.writeText(text);
  } catch (_) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  const old = els.copyAll.textContent;
  els.copyAll.textContent = "✓ Đã chép " + promptList.length;
  setTimeout(() => (els.copyAll.textContent = old), 1500);
});
els.exportTxt.addEventListener("click", () => {
  if (!promptList.length) return;
  const blob = new Blob([promptListToText()], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `prompts_${formatTimestamp()}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

els.clearAll.addEventListener("click", () => {
  if (running) return;
  if (promptList.length && !confirm("Xoá toàn bộ danh sách prompt?")) return;
  promptList = [];
  saveSettings();
  renderPromptList();
});

// Tick / sửa / xoá từng prompt (event delegation)
els.plist.addEventListener("change", (e) => {
  const li = e.target.closest(".pitem");
  if (!li || !e.target.classList.contains("chk")) return;
  const i = +li.dataset.i;
  if (e.target.checked) {
    renderPromptList(); // trả ô tick về trạng thái cũ cho tới khi bấm Lưu
    openEdit(i);
  } else {
    promptList[i].useRef = false;
    promptList[i].refs = "";
    saveSettings();
    renderPromptList();
  }
});
els.plist.addEventListener("click", (e) => {
  const li = e.target.closest(".pitem");
  if (!li || running) return;
  const i = +li.dataset.i;
  if (e.target.classList.contains("del")) {
    promptList.splice(i, 1);
    saveSettings();
    renderPromptList();
  } else if (e.target.classList.contains("txt") || e.target.classList.contains("refline")) {
    openEdit(i);
  }
});

// Form sửa prompt + ảnh tham chiếu (không giới hạn số lượng)
let editIndex = -1;

function renumberRefRows() {
  [...els.editRefs.querySelectorAll(".refrow")].forEach((row, idx) => {
    const num = row.querySelector(".num");
    if (num) num.textContent = idx + 1;
    const inp = row.querySelector("input");
    if (inp) {
      inp.placeholder =
        idx === 0
          ? "Tên ảnh trong thư viện Flow, VD: Portrait of young man"
          : `Tên ảnh tham chiếu ${idx + 1}`;
    }
  });
}

function addRefRow(value = "", focus = false) {
  const row = document.createElement("div");
  row.className = "refrow";
  row.innerHTML = `
    <span class="num"></span>
    <input type="text" />
    <button type="button" class="del" title="Xoá ảnh này">✕</button>
  `;
  const input = row.querySelector("input");
  input.value = value;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addRefRow("", true);
    }
  });
  row.querySelector(".del").addEventListener("click", () => {
    if (els.editRefs.querySelectorAll(".refrow").length > 1) {
      row.remove();
      renumberRefRows();
    } else {
      input.value = "";
      input.focus();
    }
  });
  els.editRefs.appendChild(row);
  renumberRefRows();
  if (focus) {
    input.focus();
    row.scrollIntoView({ block: "nearest" });
  }
  return input;
}

function openEdit(i) {
  if (running) return;
  editIndex = i;
  const p = promptList[i];
  const refs = splitRefs(p.refs);
  els.editTitle.textContent = `Prompt #${i + 1}${p.timeRange ? " · " + p.timeRange : ""}`;
  els.editText.value = p.prompt;
  els.editRefs.innerHTML = "";
  let firstInput = null;
  if (refs.length) {
    refs.forEach((r, idx) => {
      const inp = addRefRow(r, false);
      if (idx === 0) firstInput = inp;
    });
  } else {
    firstInput = addRefRow("", false);
  }
  els.editModal.hidden = false;
  (refs.length ? els.editText : firstInput).focus();
}
function closeEdit() {
  els.editModal.hidden = true;
  editIndex = -1;
}
els.addRef.addEventListener("click", () => addRefRow("", true));
els.editCancel.addEventListener("click", closeEdit);
els.editSave.addEventListener("click", () => {
  if (editIndex < 0) return;
  const p = promptList[editIndex];
  const text = els.editText.value.replace(/\s+/g, " ").trim();
  if (text) p.prompt = text;
  const refs = [...els.editRefs.querySelectorAll("input")]
    .map((inp) => inp.value.trim())
    .filter(Boolean);
  p.refs = refs;
  p.useRef = refs.length > 0;
  saveSettings();
  renderPromptList();
  closeEdit();
});
[els.folder, els.serial, els.delayMin, els.delayMax].forEach((el) =>
  el.addEventListener("change", saveSettings)
);
// Upload file .txt đúng định dạng -> tự tách prompt + ảnh tham chiếu và thêm thẳng vào danh sách
els.uploadPrompt.addEventListener("click", () => {
  if (running) return;
  els.uploadFile.click();
});
els.uploadFile.addEventListener("change", (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    const added = parsePrompts(String(reader.result || ""));
    if (!added.length) {
      alert("Không đọc được prompt nào trong file. Kiểm tra lại định dạng [00:00.0 - 00:02.0] [VIDEO - Image-to-Video].");
      return;
    }
    promptList = promptList.concat(added);
    saveSettings();
    renderPromptList();
  };
  reader.readAsText(f);
});
els.loadTxt.addEventListener("click", () => els.txtFile.click());
els.txtFile.addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const reader = new FileReader();
  reader.onload = () => {
    els.modalText.value = reader.result;
    refreshCount();
  };
  reader.readAsText(f);
});
els.start.addEventListener("click", () => run(false));
els.restart.addEventListener("click", () => {
  if (running) return;
  if (items.some((it) => it.status === "done") && !confirm("Chạy lại từ prompt đầu tiên? Các file đã tải sẽ được tải lại.")) return;
  run(true);
});
async function loadGeminiModels() {
  if (activeRun || storyController || !els.storyGeminiModel) return;
  const apiKey = els.storyGeminiKey.value.trim();
  if (!apiKey) {
    storyStatus("Hãy nhập Gemini API key trước khi tải danh sách model.", true);
    return;
  }
  const previous = els.storyGeminiModel.value || "auto";
  if (els.storyLoadModels) els.storyLoadModels.disabled = true;
  storyStatus("Đang tải danh sách model Gemini…");
  try {
    const models = await StoryGemini.listModels({ apiKey });
    if (!models.length) {
      storyStatus("Không tìm thấy model Gemini hỗ trợ generateContent trên API key này.", true);
      return;
    }
    els.storyGeminiModel.innerHTML = "";
    const autoOpt = document.createElement("option");
    autoOpt.value = "auto";
    autoOpt.textContent = "Tự động (3.5 Flash-Lite → 3.8 Flash)";
    els.storyGeminiModel.appendChild(autoOpt);
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.label;
      els.storyGeminiModel.appendChild(opt);
    }
    if (previous === "auto" || models.some((m) => m.id === previous)) {
      els.storyGeminiModel.value = previous;
    } else {
      els.storyGeminiModel.value = models[0].id;
    }
    storyStatus(`Đã tải ${models.length} model Gemini khả dụng cho API key của bạn.`);
  } catch (error) {
    storyStatus(error.message || String(error), true);
  } finally {
    syncRunControls();
  }
}

els.modeAuto?.addEventListener("click", () => setWorkMode("auto"));
els.modeManual?.addEventListener("click", () => setWorkMode("manual"));
els.stop.addEventListener("click", stop);
els.storyEngine.addEventListener("change", syncRunControls);
els.storyRememberKey?.addEventListener("change", saveGeminiKeyPreference);
els.storyGeminiKey?.addEventListener("change", () => {
  if (els.storyRememberKey?.checked) saveGeminiKeyPreference();
});
els.storyGeminiModel?.addEventListener("change", () => {
  chrome.storage.local.set({ geminiModel: els.storyGeminiModel.value });
});
els.storyLoadModels?.addEventListener("click", loadGeminiModels);
els.storyMarkdown?.addEventListener("change", invalidatePreparedStory);
els.storyScript?.addEventListener("input", invalidatePreparedStory);
els.storyRefs?.addEventListener("change", invalidatePreparedStory);
els.storyImportPack?.addEventListener("click", () => {
  if (activeRun || storyController) return;
  els.storyImportFile?.click();
});
els.storyImportFile?.addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  if (e.target) e.target.value = "";
  if (f) return importStoryPackFile(f);
});
els.storyClearPreview?.addEventListener("click", clearPreparedPreview);
els.storyAnalyze?.addEventListener("click", analyzeStoryPreview);
els.storyExecute?.addEventListener("click", executePreparedStory);
els.storyExportPack?.addEventListener("click", exportPreparedPack);
els.storyExportMd?.addEventListener("click", exportPreparedPlan);
els.storyDownloadLog?.addEventListener("click", downloadDiagLog);
els.storyRun.addEventListener("click", startStory);
els.storyStop.addEventListener("click", stop);
els.storyTemplate.addEventListener("click", () => {
  const link = document.createElement("a");
  link.href = chrome.runtime.getURL("story-template.md");
  link.download = "mau-kich-ban-flow.md";
  link.click();
});

// ---------- Khởi động ----------
loadSettings();
syncRunControls();
checkConnection();
setInterval(checkConnection, 5000); // tự kiểm tra kết nối mỗi 5s
