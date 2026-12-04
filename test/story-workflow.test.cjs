const assert = require("node:assert/strict");
const { resolveObjectURL } = require("node:buffer");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const load = (name) => fs.readFileSync(path.join(__dirname, "..", name), "utf8");
const scripts = ["story-local.js", "story-gemini.js", "story-planner.js", "sidepanel.js"].map((name) =>
  new vm.Script(load(name), { filename: name })
);
const markdown = load("story-template.md");
const still = "https://flow.example/first.png";
const cdnStill = "https://flow-content.google/image/first.webp";
const motion = "https://flow.example/first.mp4";
const closeUp = "https://flow.example/second.png";
const frameData = "data:image/png;base64,c3RpbGw=";
const cdnFrameData = "data:image/webp;base64,Y2RuLWZyYW1l";
const geminiEndpoint = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";

function harness({
  noFrame = false, pendingDownload = false, source = markdown, original = "",
  files = [{ name: "Linh.png" }, { name: "Cau-thang-V4.png" }], LanguageModel, Translator, i18n,
  frameSource = still, contentReadFails = false, mediaResults, imageData = {},
  engine = "local", apiKey = "", geminiFetch,
  ignoredSubmissions = 0, acceptancePolls = 0, initialSubmitFocus = true,
  refCountOverride = null,
} = {}) {
  const events = [];
  const nodes = new Map();
  const downloadListeners = new Set();
  let mode = "image";
  let target;
  let searchOpen = false;
  let selectedName;
  let attachedName;
  let attachedNames = [];
  let refVerifyCalls = 0;
  let selectedMode;
  let typed;
  let editorText = "";
  let activated = false;
  let submitAttempts = 0;
  let pendingAcceptance = null;
  let generated = 0;
  let downloads = 0;
  let observeDownload;
  const firstDownload = new Promise((resolve) => { observeDownload = resolve; });

  const element = () => ({
    dataset: {}, files: [], style: {}, value: "", callbacks: {},
    addEventListener(name, listener) { this.callbacks[name] = listener; },
    appendChild() {},
  });
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  get("storyMarkdown").files = source === null ? [] : [{ text: async () => source }];
  get("storyScript").value = original;
  get("storyRefs").files = files;
  get("storyEngine").value = "local";
  get("serial").checked = true;
  get("folder").value = "Scenes";

  const ok = { ok: true };
  const at = (x) => ({ ok: true, x, y: 0 });
  const submit = (method) => {
    submitAttempts++;
    events.push(["submit-attempt", mode, typed, method]);
    if (ignoredSubmissions > 0) {
      ignoredSubmissions--;
      return ok;
    }
    activated = true;
    events.push(["submit", mode, typed]);
    if (acceptancePolls > 0) pendingAcceptance = acceptancePolls;
    else editorText = "";
    return ok;
  };
  const tab = (msg) => {
    switch (msg.type) {
      case "PING": return { ...ok, hasInput: true };
      case "RESET_RUN":
        events.push(["reset"]);
        return ok;
      case "GET_BOX": return at(10);
      case "STORY_SUBMIT_UI":
        return !msg.prompt || editorText === msg.prompt
          ? { ...at(11), focused: Boolean(msg.focus && (initialSubmitFocus || submitAttempts > 0)) }
          : { ok: false };
      case "STORY_SUBMIT_STATE":
        if (pendingAcceptance != null && pendingAcceptance-- <= 0) {
          editorText = "";
          pendingAcceptance = null;
        }
        return { state: !editorText ? "accepted" : editorText === msg.prompt ? "pending" : "changed", activated };
      case "GET_MODE_BTN": return mode === msg.mediaType
        ? { ...ok, alreadyMatched: true }
        : { ...at(12), needSwitch: true };
      case "GET_MODE_OPTION":
        selectedMode = msg.mediaType;
        return mode === msg.mediaType ? { ...ok, alreadyMatched: true } : at(13);
      case "GET_PROJECT_UPLOAD":
        return msg.step === "consent" ? ok : at(14);
      case "STORY_CLEAR_REFS":
        attachedName = undefined;
        attachedNames = [];
        return { ...ok, before: 0, after: 0 };
      case "STORY_REF_STATE": {
        const call = refVerifyCalls++;
        const count = typeof refCountOverride === "function"
          ? refCountOverride({ call, attachedNames: [...attachedNames], target })
          : attachedNames.length;
        return {
          ...ok,
          count,
          startFrame: target === "start-frame" && count > 0,
          chips: [...attachedNames],
        };
      }
      case "STORY_FRAME_UI":
        if (msg.kind === "settings") return at(15);
        if (msg.kind === "frames") return { ...ok, alreadyMatched: true };
        return { ok: target === "start-frame" && Boolean(attachedName) };
      case "GET_REF_BTN":
        target = msg.target;
        return at(16);
      case "GET_ASSET_UI":
        if (msg.kind === "search") return searchOpen ? at(17) : null;
        if (msg.kind === "row") return msg.exact && msg.name === selectedName ? at(18) : null;
        if (msg.kind === "add") return searchOpen ? at(19) : null;
        if (msg.kind === "attached") return { ok: msg.name === attachedName };
        return null;
      case "WAIT_MEDIA": {
        events.push(["wait", msg.mediaType, msg.pauseOnFailure]);
        const index = generated++;
        if (mediaResults) return mediaResults[index]
          ? { ...ok, src: mediaResults[index] }
          : { ok: false, timeout: true };
        if (noFrame && index === 0) return { ok: false, timeout: true };
        const src = noFrame ? closeUp : [frameSource, motion, closeUp][index];
        return { ...ok, src };
      }
      case "TODATAURL":
        events.push(["convert", msg.src]);
        if (contentReadFails) return { error: "CORS blocked" };
        return imageData[msg.src] ? { dataUrl: imageData[msg.src] }
          : msg.src === frameSource ? { dataUrl: frameData } : null;
      case "STOP":
        events.push(["stop"]);
        return ok;
      default: throw new Error(`Unexpected tab message ${msg.type}`);
    }
  };
  const bg = (msg) => {
    switch (msg.type) {
      case "DEBUG_ENTER": return submit("enter");
      case "DEBUG_CLICK":
        if (msg.x === 11) return submit("click");
        if (msg.x === 13) mode = selectedMode;
        if (msg.x === 16) searchOpen = true;
        if (msg.x === 19) {
          attachedName = selectedName;
          attachedNames.push(attachedName);
          searchOpen = false;
          events.push(["attach", target, attachedName]);
        }
        return ok;
      case "DEBUG_TYPE":
        if (msg.x === 10) {
          editorText = typed = msg.text;
          activated = false;
          pendingAcceptance = null;
        }
        if (msg.x === 17) selectedName = msg.text;
        return ok;
      case "DEBUG_UPLOAD":
        events.push(["upload", msg.files[0].name, msg.files[0].dataUrl]);
        return ok;
      case "DEBUG_ESCAPE":
      case "DEBUG_DETACH":
        return ok;
      default: throw new Error(`Unexpected background message ${msg.type}`);
    }
  };
  const context = vm.createContext({
    AbortController, AbortSignal, Blob, console, DOMException, Headers, LanguageModel, Response, Translator, URL,
    crypto: { randomUUID: () => "abcdefgh-1234" },
    fetch: async (url, options) => {
      const address = new URL(url);
      if (address.origin === new URL(geminiEndpoint).origin) {
        events.push(["gemini-fetch", address.href]);
        assert.ok(geminiFetch, "only Gemini workflow tests should call the cloud API");
        return geminiFetch(address, options);
      }
      events.push(["fetch", address.href]);
      assert.equal(address.href, cdnStill);
      assert.equal(options.credentials, "include");
      return { ok: true, blob: async () => ({ dataUrl: cdnFrameData }) };
    },
    setTimeout(fn, delay) {
      const timer = { cancelled: false };
      // Chạy nhanh các khoảng nghỉ UI. Các deadline của AI được kiểm tra bằng đồng hồ giả riêng.
      if (delay <= 2000) queueMicrotask(() => { if (!timer.cancelled) fn(); });
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cancelled = true; },
    setInterval() {},
    document: { getElementById: get, createElement: element },
    FileReader: class {
      readAsDataURL(file) {
        this.result = file.dataUrl || `data:image/png;base64,${Buffer.from(file.name).toString("base64")}`;
        this.onload();
      }
    },
    chrome: {
      i18n,
      storage: Object.fromEntries(["local", "session", "sync"].map((area) => [area, {
        get: async () => ({ promptList: [] }),
        set: async (values) => { events.push(["storage", area, values]); },
      }])),
      tabs: {
        query: async () => [{ id: 42, url: "https://flow.google.com/project/story" }],
        sendMessage: (id, msg, done) => { assert.equal(id, 42); done(tab(msg)); },
      },
      runtime: { sendMessage: (msg, done) => done(bg(msg)) },
      downloads: {
        download: async (options) => {
          events.push(["download", options.url, options.filename]);
          const file = resolveObjectURL(options.url);
          if (file) events.push(["markdown", await file.text()]);
          return ++downloads;
        },
        search: async ({ id }) => {
          events.push(["download-search", id]);
          observeDownload();
          if (!pendingDownload) queueMicrotask(() => {
            events.push(["completed", id]);
            for (const listener of downloadListeners) listener({ id, state: { current: "complete" } });
          });
          return [{ state: "in_progress" }];
        },
        onChanged: {
          addListener: (listener) => downloadListeners.add(listener),
          removeListener: (listener) => downloadListeners.delete(listener),
        },
      },
    },
  });
  for (const script of scripts) script.runInContext(context);
  get("storyEngine").value = engine;
  get("storyGeminiKey").value = apiKey;
  get("storyEngine").callbacks.change?.();
  return {
    get, events, downloadListeners, firstDownload,
    start: () => get("storyRun").callbacks.click(),
    analyze: () => get("storyAnalyze").callbacks.click(),
    execute: () => get("storyExecute").callbacks.click(),
    exportPack: () => get("storyExportPack").callbacks.click(),
    exportMd: () => get("storyExportMd").callbacks.click(),
    importFile: (name, text) => get("storyImportFile").callbacks.change({
      target: { files: [{ name, text: async () => text }], value: "" },
    }),
    downloadLog: () => get("storyDownloadLog").callbacks.click(),
  };
}

const generatedRefMarkdown = [
  "# Hành lang",
  "## Tạo ảnh tham chiếu",
  "### Cầu thang",
  "Loại: Bối cảnh",
  "Ảnh: Wide shot of the staircase",
  "## Cảnh 1 — Ánh đèn [00:00.0 - 00:03.0] [IMAGE]",
  "Ảnh: A lamp glows on the staircase",
  "Ref: [Cầu thang]",
].join("\n");

test("retries an ignored ref submit with a click before waiting for its generated image", { timeout: 2000 }, async () => {
  const h = harness({
    source: generatedRefMarkdown, files: [], ignoredSubmissions: 1, mediaResults: [still, closeUp],
  });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => ["submit-attempt", "submit", "wait"].includes(event)).slice(0, 4), [
    ["submit-attempt", "image", "Wide shot of the staircase", "enter"],
    ["submit-attempt", "image", "Wide shot of the staircase", "click"],
    ["submit", "image", "Wide shot of the staircase"],
    ["wait", "image", true],
  ]);
  assert.deepEqual(h.events.filter(([event]) => event === "submit").map(([, , prompt]) => prompt),
    ["Wide shot of the staircase", "A lamp glows on the staircase"]);
});

test("uses Enter when Flow ignores the first ref click and can then focus the submit button", { timeout: 2000 }, async () => {
  const h = harness({
    source: generatedRefMarkdown, files: [], initialSubmitFocus: false,
    ignoredSubmissions: 1, mediaResults: [still, closeUp],
  });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => ["submit-attempt", "submit", "wait"].includes(event)).slice(0, 4), [
    ["submit-attempt", "image", "Wide shot of the staircase", "click"],
    ["submit-attempt", "image", "Wide shot of the staircase", "enter"],
    ["submit", "image", "Wide shot of the staircase"],
    ["wait", "image", true],
  ]);
});

test("reports an unsubmitted ref without waiting for an image or starting the scene", { timeout: 2000 }, async () => {
  const h = harness({ source: generatedRefMarkdown, files: [], ignoredSubmissions: Infinity });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "submit-attempt").map(([, , , method]) => method),
    ["enter", "click"]);
  assert.equal(h.events.some(([event]) => ["submit", "wait"].includes(event)), false);
  assert.match(h.get("storyStatus").textContent, /Đã tải 0\/2 tệp/);
  assert.equal(h.get("storyStatus").dataset.error, "true");
});

test("does not submit again when Flow takes time to clear an accepted ref prompt", { timeout: 2000 }, async () => {
  const h = harness({
    source: generatedRefMarkdown, files: [], acceptancePolls: 1, mediaResults: [still, closeUp],
  });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "submit-attempt").map(([, , prompt]) => prompt),
    ["Wide shot of the staircase", "A lamp glows on the staircase"]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 2\/2 tệp/);
});

test("does not retry a ref when Flow saw the submit action but acceptance stayed uncertain", { timeout: 2000 }, async () => {
  const h = harness({ source: generatedRefMarkdown, files: [], acceptancePolls: Infinity });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "submit-attempt").map(([, , , method]) => method),
    ["enter"]);
  assert.equal(h.events.some(([event]) => event === "wait"), false);
  assert.match(h.get("storyStatus").textContent, /Đã tải 0\/2 tệp/);
});

test("imports the Markdown, uploads references once, and chains the exact first image into video", async () => {
  const h = harness();
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "download"), [
    ["download", still, "Scenes/001_00-00.0_00-02.0_start.png"],
    ["download", motion, "Scenes/002_00-00.0_00-02.0.mp4"],
    ["download", closeUp, "Scenes/003_00-02.0_00-04.0.png"],
  ]);
  const submissions = h.events.filter(([event]) => event === "submit");
  assert.deepEqual(submissions.map(([, type]) => type), ["image", "video", "image"]);
  assert.match(submissions[1][2], /Slow dolly forward/);
  assert.deepEqual(h.events.filter(([event]) => event === "convert"), [["convert", still]]);
  const uploads = h.events.filter(([event]) => event === "upload");
  assert.equal(uploads.length, 3);
  assert.equal(uploads[2][2], frameData);
  assert.deepEqual(h.events.filter(([event, target]) => event === "attach" && target === "start-frame"),
    [["attach", "start-frame", uploads[2][1]]]);
  assert.deepEqual(h.events.filter(([event]) => event === "completed").map(([, id]) => id), [1, 2, 3]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 3\/3 tệp/);
});

test("skips dependent video after an image timeout and downloads the independent next scene", async () => {
  const h = harness({ noFrame: true });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "submit").map(([, type]) => type), ["image", "image"]);
  assert.deepEqual(h.events.filter(([event]) => event === "download").map(([, url]) => url), [closeUp]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 1\/3 tệp/);
  assert.equal(h.get("storyStatus").dataset.error, "true");
});

test("loads the exact start frame from a trusted Flow CDN when the tab cannot read it", async () => {
  const h = harness({ frameSource: cdnStill, contentReadFails: true });
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "fetch"), [["fetch", cdnStill]]);
  assert.deepEqual(h.events.filter(([event, name]) => event === "upload" && name.startsWith("flow-frame-")),
    [["upload", "flow-frame-abcdefgh-canh-001.webp", cdnFrameData]]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 3\/3 tệp/);
});

test("does not fetch a start frame from an untrusted URL when the tab cannot read it", async () => {
  const h = harness({ contentReadFails: true });
  await h.start();
  assert.equal(h.events.some(([event]) => event === "fetch"), false);
  assert.deepEqual(h.events.filter(([event]) => event === "submit").map(([, type]) => type), ["image", "image"]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 2\/3 tệp/);
});

test("stops while waiting for Chrome to complete the first download", { timeout: 2000 }, async () => {
  const h = harness({ pendingDownload: true });
  const run = h.start();
  const downloadStarted = await Promise.race([run.then(() => false), h.firstDownload.then(() => true)]);
  assert.equal(downloadStarted, true, h.get("storyStatus").textContent);
  await h.get("stop").callbacks.click();
  await run;
  assert.equal(h.events.filter(([event]) => event === "submit").length, 1);
  assert.equal(h.downloadListeners.size, 0);
  assert.equal(h.get("storyStatus").textContent, "Đã dừng kịch bản.");
  assert.equal(h.get("storyRun").disabled, false);
});

test("combines the SOP and locally translated Vietnamese story through Chrome's local model", async () => {
  const source = "# Master SOP v1.0 (Universal)\n\n## 5. AI Imagery\nCreate one portrait.";
  const original = "Linh tìm thấy chiếc chìa khóa dưới chân cầu thang.";
  const translated = "Linh finds a key under the stairs.";
  const ref = "https://flow.example/portrait.png";
  const refData = "data:image/png;base64,bGluaA==";
  let destroyed = false;
  let translatorDestroyed = false;
  const h = harness({
    source, original, files: [],
    mediaResults: [ref, still],
    imageData: { [ref]: refData },
    i18n: { detectLanguage: async () => ({ languages: [{ language: "vi" }] }) },
    Translator: {
      availability: async () => "available",
      create: async ({ sourceLanguage, targetLanguage }) => {
        assert.equal(sourceLanguage, "vi");
        assert.equal(targetLanguage, "en");
        return {
          translate: async (text) => {
            assert.equal(text, original);
            return translated;
          },
          destroy: () => { translatorDestroyed = true; },
        };
      },
    },
    LanguageModel: {
      availability: async () => "available",
      create: async () => ({
        prompt: async ([message], { responseConstraint }) => {
          const input = JSON.parse(message.content[0].value);
          assert.equal(input.story, translated);
          assert.match(input.sop, /Create one portrait/);
          assert.ok(responseConstraint.required.includes("referenceImages"));
          return JSON.stringify({
            title: "Linh's key", characters: ["Linh"], settings: ["Staircase"],
            style: "Watercolor",
            referenceImages: [{
              name: "Linh", role: "character", imagePrompt: "Watercolor portrait of Linh", basedOn: [],
            }],
            scenes: [{
              title: "Discovery", mediaType: "image", startTime: "", endTime: "",
              imagePrompt: "Watercolor image of Linh holding a key", videoPrompt: "", references: ["Linh"],
            }],
          });
        },
        destroy: () => { destroyed = true; },
      }),
    },
  });
  await h.start();
  assert.equal(destroyed, true);
  assert.equal(translatorDestroyed, true);
  assert.match(h.get("storyStatus").textContent, /Đã tải 2\/2 tệp ảnh và video\.$/);
  assert.deepEqual(h.events.filter(([event]) => event === "download").map(([, url]) => url), [ref, still]);
  assert.deepEqual(h.events.filter(([event]) => event === "submit"),
    [["submit", "image", "Watercolor portrait of Linh"], ["submit", "image", "Watercolor image of Linh holding a key"]]);
  assert.deepEqual(h.events.filter(([event]) => event === "upload").map(([, , data]) => data), [refData]);
});

const scriptOnlyDraft = {
  title: "The stairwell",
  style: "Hand-drawn watercolor illustration",
  characters: ["Linh"],
  settings: ["Stairwell"],
  referenceImages: [
    { name: "Linh", role: "character", imagePrompt: "Portrait of Linh in a green coat.", basedOn: [] },
    { name: "Stairwell", role: "location", imagePrompt: "Wide stairwell with an amber lamp.", basedOn: [] },
    {
      name: "Stairwell reverse", role: "location",
      imagePrompt: "Reverse view of the same stairwell and lamp.", basedOn: ["Stairwell"],
    },
  ],
  scenes: [
    {
      title: "Discovery", mediaType: "video", startTime: "00:00.0", endTime: "00:02.0",
      imagePrompt: "Linh freezes near the stairs.", videoPrompt: "A slow camera dolly toward Linh.",
      references: ["Linh", "Stairwell reverse"],
    },
    {
      title: "Aftermath", mediaType: "image", startTime: "00:02.0", endTime: "00:04.0",
      imagePrompt: "An empty stairwell lit from above.", videoPrompt: "", references: ["Stairwell"],
    },
  ],
};
const scriptOnlyOriginal = "Linh thinks no one is on the stairs until she sees a second shadow.";
const portrait = "https://flow.example/person.png";
const stairwell = "https://flow.example/stairwell.png";
const reverse = "https://flow.example/reverse.png";
const portraitData = "data:image/png;base64,bGluaA==";
const stairwellData = "data:image/png;base64,c3RhaXJ3ZWxs";
const reverseData = "data:image/png;base64,cmV2ZXJzZQ==";

function scriptOnlyHarness(mediaResults) {
  return harness({
    source: null, original: scriptOnlyOriginal, files: [], mediaResults,
    imageData: { [portrait]: portraitData, [stairwell]: stairwellData, [reverse]: reverseData },
    LanguageModel: {
      availability: async () => "available",
      create: async () => ({
        prompt: async ([message], { responseConstraint }) => {
          const input = JSON.parse(message.content[0].value);
          assert.equal(input.story, scriptOnlyOriginal);
          assert.equal(input.selectedFiles.length, 0);
          assert.ok(input.sop.length > 0);
          assert.ok(responseConstraint.required.includes("referenceImages"));
          return JSON.stringify(scriptOnlyDraft);
        },
        destroy() {},
      }),
    },
  });
}

test("uses only pasted script to save a Markdown plan, make refs, and generate the scenes", async () => {
  const h = scriptOnlyHarness([portrait, stairwell, reverse, still, motion, closeUp]);
  await h.start();
  const downloads = h.events.filter(([event]) => event === "download");
  assert.equal(downloads[0][2], "Scenes/The-stairwell-ke-hoach.md");
  assert.ok(downloads.slice(1, 4).every(([, , name]) => name.startsWith("Scenes/refs/")));
  assert.deepEqual(downloads.slice(1).map(([, url]) => url), [portrait, stairwell, reverse, still, motion, closeUp]);
  const [, plan] = h.events.find(([event]) => event === "markdown");
  assert.match(plan, /## Câu chuyện/);
  assert.match(plan, /Linh thinks no one is on the stairs/);
  assert.match(plan, /## Nhân vật/);
  assert.match(plan, /## Bối cảnh/);
  assert.match(plan, /\[00:00\.0 - 00:02\.0\].*\[VIDEO - Image-to-Video\]/);
  assert.match(plan, /Stairwell reverse/);
  const submissions = h.events.filter(([event]) => event === "submit");
  assert.deepEqual(submissions.map(([, type]) => type), ["image", "image", "image", "image", "video", "image"]);
  assert.ok(h.events.filter(([event]) => event === "wait").every(([, , pause]) => pause === false));
  assert.deepEqual(h.events.filter(([event]) => event === "upload").map(([, , data]) => data),
    [stairwellData, portraitData, reverseData, frameData]);
  assert.equal(h.get("progress").textContent, "2 cảnh · 3 ref · 6/6 lượt xong");
  assert.match(h.get("storyStatus").textContent, /2 cảnh.*3 ảnh ref.*Đã tải 6\/6 tệp.*Đã lưu kế hoạch/);
});

test("skips a scene with a missing generated reference and keeps independent scenes", async () => {
  const h = scriptOnlyHarness([null, stairwell, reverse, closeUp]);
  await h.start();
  assert.deepEqual(h.events.filter(([event]) => event === "submit").map(([, type]) => type),
    ["image", "image", "image", "image"]);
  assert.deepEqual(h.events.filter(([event, , filename]) => event === "download" && !filename.endsWith(".md"))
    .map(([, url]) => url), [stairwell, reverse, closeUp]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 3\/6 tệp/);
});

test("uses the optional Gemini API to plan and run a story without Gemini Nano", async () => {
  const apiKey = "test-only-gemini-key";
  const mediaResults = [portrait, stairwell, reverse, still, motion, closeUp];
  let sent;
  const h = harness({
    source: null, original: scriptOnlyOriginal, files: [], engine: "gemini", apiKey, mediaResults,
    imageData: { [portrait]: portraitData, [stairwell]: stairwellData, [reverse]: reverseData },
    geminiFetch: (address, request) => {
      sent = { address, request };
      return Response.json({
        candidates: [{
          finishReason: "STOP",
          content: { parts: [{ text: JSON.stringify(scriptOnlyDraft) }] },
        }],
      });
    },
  });

  await h.start();

  assert.equal(h.events.filter(([event]) => event === "gemini-fetch").length, 1);
  const { address, request } = sent;
  assert.equal(address.href, geminiEndpoint);
  assert.equal(request.method, "POST");
  assert.equal(new Headers(request.headers).get("x-goog-api-key"), apiKey);
  assert.equal(request.body.includes(apiKey), false);
  const body = JSON.parse(request.body);
  const input = JSON.parse(body.contents[0].parts[0].text);
  assert.deepEqual(input.selectedFiles, []);
  assert.equal(input.story, scriptOnlyOriginal);
  assert.ok(input.sop);
  assert.equal(body.generationConfig.responseFormat.text.mimeType, "APPLICATION_JSON");
  assert.ok(body.generationConfig.responseFormat.text.schema.required.includes("referenceImages"));
  const downloads = h.events.filter(([event]) => event === "download");
  assert.equal(downloads[0][2], "Scenes/The-stairwell-ke-hoach.md");
  assert.deepEqual(downloads.slice(1).map(([, url]) => url), mediaResults);
  assert.deepEqual(h.events.filter(([event]) => event === "upload").map(([, , data]) => data),
    [stairwellData, portraitData, reverseData, frameData]);
  assert.equal(JSON.stringify(h.events).includes(apiKey), false);
  assert.match(h.get("storyStatus").textContent, /Đã tải 6\/6 tệp/);
});

const durationSop = [
  "# Master SOP v1.0 (Universal)",
  "",
  "**Default output:** 9:16 (1080×1920) · 30 fps · 00:40–00:58 · **3–4s Dread Intro (Cold Open)**",
  "",
  "## 5. AI Imagery",
  "Vary the angle and composition of each shot.",
].join("\n");

function draftWithTimecodes(timecodes) {
  return {
    ...scriptOnlyDraft,
    referenceImages: [],
    scenes: timecodes.slice(1).map((endTime, index) => ({
      title: `Stairwell shot ${index + 1}`,
      mediaType: "image",
      startTime: timecodes[index],
      endTime,
      imagePrompt: `A view of the stairwell from angle ${index + 1}.`,
      videoPrompt: "",
      references: [],
    })),
  };
}

const shortDraft = draftWithTimecodes(["00:00.0", "00:02.5", "00:05.0", "00:07.5", "00:10.0"]);
const repairedDraft = draftWithTimecodes([
  "00:00.0", "00:03.5", "00:06.5", "00:09.5", "00:12.5", "00:15.5", "00:18.5", "00:21.5", "00:24.5",
  "00:27.5", "00:30.5", "00:33.5", "00:36.5", "00:39.5", "00:42.5", "00:45.5", "00:48.0",
]);

function durationHarness(engine, drafts) {
  const requests = [];
  const respond = (input) => {
    const draft = drafts[requests.length];
    requests.push(JSON.parse(input));
    assert.ok(draft, "unexpected extra planning attempt");
    return JSON.stringify(draft);
  };
  const h = harness({
    source: durationSop, original: scriptOnlyOriginal, engine, files: [],
    mediaResults: repairedDraft.scenes.map((_, index) => `https://flow.example/shot-${index + 1}.png`),
    ...(engine === "local" ? {
      LanguageModel: {
        availability: async () => "available",
        create: async () => ({
          prompt: async ([message]) => respond(message.content[0].value),
          destroy() {},
        }),
      },
    } : {
      apiKey: "test-only-gemini-key",
      geminiFetch: (_address, request) => {
        const [part] = JSON.parse(request.body).contents[0].parts;
        return Response.json({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: respond(part.text) }] } }],
        });
      },
    }),
  });
  return { ...h, requests };
}

for (const engine of ["local", "gemini"]) {
  test(`${engine} replans a 10s draft against the SOP duration before starting Flow`, async () => {
    const h = durationHarness(engine, [shortDraft, repairedDraft]);
    let lastQueueItem;
    h.get("queue").appendChild = (item) => { lastQueueItem = item; };
    await h.start();

    assert.equal(h.requests.length, 2);
    for (const request of h.requests) {
      assert.deepEqual(request.duration, { minSeconds: 40, maxSeconds: 58 });
      assert.equal(request.story, scriptOnlyOriginal);
    }
    assert.equal(h.requests[0].timelineFeedback, undefined);
    assert.match(h.requests[1].timelineFeedback, /\b10\b/);
    assert.match(h.requests[1].timelineFeedback, /\b40\b.*\b58\b/);
    assert.match(lastQueueItem?.innerHTML ?? "", /<span class="time">00:45\.5 - 00:48\.0<\/span>/);
    assert.equal(h.events.filter(([event]) => event === "reset").length, 1);
    assert.equal(h.events.filter(([event]) => event === "submit").length, repairedDraft.scenes.length);
    const downloads = h.events.filter(([event]) => event === "download");
    assert.equal(downloads.length, repairedDraft.scenes.length);
    assert.ok(downloads.every(([, , filename]) => filename.endsWith(".png")));
    assert.match(h.get("storyStatus").textContent, /16 cảnh · 48 giây.*Đã tải 16\/16 tệp ảnh và video\.$/);
    assert.equal(h.get("storyStatus").dataset.error, "false");
  });

  test(`${engine} reports an invalid repaired duration without saving a plan or starting Flow`, async () => {
    const h = durationHarness(engine, [shortDraft, shortDraft]);
    await h.start();

    assert.equal(h.requests.length, 2);
    assert.equal(h.events.some(([event]) => ["download", "reset", "submit-attempt", "wait"].includes(event)), false);
    assert.equal(h.get("storyStatus").dataset.error, "true");
    assert.match(h.get("storyStatus").textContent, /\b10\b/);
    assert.match(h.get("storyStatus").textContent, /\b40\b.*\b58\b/);
    assert.equal(h.get("storyRun").disabled, false);
  });
}

test("keeps reference image bytes out of Gemini requests and sends them to Flow", async () => {
  const filename = "Linh.png";
  const h = harness({
    source: null, original: scriptOnlyOriginal, engine: "gemini", apiKey: "test-only-gemini-key",
    files: [{ name: filename, dataUrl: portraitData }], mediaResults: [still],
    geminiFetch: (_address, request) => {
      assert.equal(request.body.includes(portraitData), false);
      const [part] = JSON.parse(request.body).contents[0].parts;
      const { selectedFiles } = JSON.parse(part.text);
      assert.deepEqual(selectedFiles, [filename]);
      return Response.json({
        candidates: [{
          finishReason: "STOP",
          content: { parts: [{ text: JSON.stringify({
            title: scriptOnlyDraft.title,
            characters: scriptOnlyDraft.characters,
            settings: scriptOnlyDraft.settings,
            scenes: [{ ...scriptOnlyDraft.scenes[1], references: [filename] }],
          }) }] },
        }],
      });
    },
  });

  await h.start();

  assert.equal(h.events.filter(([event]) => event === "gemini-fetch").length, 1);
  assert.deepEqual(h.events.filter(([event]) => event === "upload").map(([, , data]) => data), [portraitData]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 1\/1 tệp/);
});

test("needs a key for Gemini analysis and leaves structured Markdown on the local parser", async () => {
  const withoutKey = harness({
    source: null, files: [], original: scriptOnlyOriginal, engine: "gemini",
  });
  await withoutKey.start();
  assert.match(withoutKey.get("storyStatus").textContent, /key|khóa/i);
  assert.equal(withoutKey.get("storyStatus").dataset.error, "true");
  assert.equal(withoutKey.events.some(([event]) => event === "gemini-fetch" || event === "submit"), false);

  const structured = harness({ engine: "gemini" });
  await structured.start();
  assert.equal(structured.events.some(([event]) => event === "gemini-fetch"), false);
  assert.match(structured.get("storyStatus").textContent, /Đã tải 3\/3 tệp/);
});

test("previews a Gemini SOP v4.4 plan, exports Markdown, and executes without calling Gemini twice", async () => {
  const apiKey = "secret-preview-key-12345";
  const sopV44 = [
    "# Master SOP v4.4 (Universal): Ghost Stories",
    "## 5. AI Imagery",
    "Put [STYLE] FIRST.",
    "## 6. Google Flow Safety Filter",
    "No banned words.",
  ].join("\n\n");
  const draftWithBrackets = {
    title: "Năm đôi dép",
    style: "Hand-drawn 2D indie webcomic horror illustration",
    characters: ["Linh"],
    settings: ["Hành lang"],
    referenceImages: [
      { name: "[V1 Establishing]", role: "location", imagePrompt: "Wide hall with a hanging lamp.", basedOn: [] },
      { name: "[Linh]", role: "character", imagePrompt: "Portrait of Linh.", basedOn: [] },
    ],
    scenes: [
      {
        title: "Cảnh 1", mediaType: "image", startTime: "00:00.0", endTime: "00:02.0",
        imagePrompt: "Linh freezes near the doorway.", videoPrompt: "",
        references: ["[V1]", "[Linh]"],
      },
    ],
  };
  let geminiCalls = 0;
  const h = harness({
    source: sopV44,
    original: "Nhà bốn người nhưng có năm đôi dép.",
    files: [],
    engine: "gemini",
    apiKey,
    mediaResults: [stairwell, portrait, still],
    imageData: { [stairwell]: stairwellData, [portrait]: portraitData },
    geminiFetch: () => {
      geminiCalls++;
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(draftWithBrackets) }] } }],
      });
    },
  });

  await h.analyze();
  assert.equal(geminiCalls, 1);
  assert.equal(h.get("storyPreview").hidden, false);
  assert.equal(h.get("previewTitle").textContent, "Năm đôi dép");
  // Cảnh báo bộ lọc an toàn (hanging -> hang) xuất hiện ở bước xem trước
  assert.equal(h.get("previewWarnings").hidden, false);
  assert.match(h.get("previewWarnings").innerHTML, /hanging \(hang\)/);
  // Chưa chạy trên Flow ở bước xem trước
  assert.equal(h.events.some(([event]) => event === "submit" || event === "reset"), false);

  // Xuất kế hoạch .md trực tiếp kể cả khi dùng file SOP
  await h.exportMd();
  const exportedMd = h.events.filter(([event, , filename]) => event === "download" && filename.endsWith("-ke-hoach.md"));
  assert.equal(exportedMd.length, 1);

  // Chạy trên Flow dùng đúng kế hoạch đã xem trước (không gọi lại Gemini)
  await h.execute();
  assert.equal(geminiCalls, 1);
  assert.deepEqual(h.events.filter(([event]) => event === "submit").map(([, type]) => type), ["image", "image", "image"]);
  assert.match(h.get("storyStatus").textContent, /Đã tải 3\/3 tệp.*Đã lưu kế hoạch/);

  // Tải log chẩn đoán không được lộ API key
  await h.downloadLog();
  const logDownload = h.events.find(([event, , filename]) => event === "download" && /flow-diag-.*\.txt$/.test(filename));
  assert.ok(logDownload, "diagnostic log should be downloaded");
  const logText = h.events.find(([event, text]) => event === "markdown" && text.includes("plan.ready"))?.[1] || "";
  assert.match(logText, /plan\.ready/);
  assert.match(logText, /ref\.verify/);
  assert.equal(logText.includes(apiKey), false, "diagnostic log must never contain API key");
});

test("retries ref attachment once when Flow drops a chip and succeeds on retry", async () => {
  let droppedOnce = false;
  const h = harness({
    refCountOverride: ({ attachedNames }) => {
      if (!droppedOnce && attachedNames.length === 2) {
        droppedOnce = true;
        return 1; // Flow mới gắn 1/2 chip
      }
      return attachedNames.length;
    },
  });
  await h.start();
  assert.equal(droppedOnce, true);
  assert.match(h.get("storyStatus").textContent, /Đã tải 3\/3 tệp/);
  // Cảnh 1 gắn 2 ref × 2 lần (lần đầu thiếu chip + 1 lần retry) + 1 start-frame + 2 ref cảnh 2 = 7
  assert.equal(h.events.filter(([event]) => event === "attach").length, 7);
});

test("stops the queue when Flow chip count still mismatches after retry", async () => {
  const h = harness({
    refCountOverride: () => 0, // Flow không nhận bất kỳ chip ref nào
  });
  await h.start();
  // Không bao giờ được gửi prompt khi ref chưa gắn đủ
  assert.equal(h.events.some(([event]) => event === "submit"), false);
  assert.equal(h.events.some(([event]) => event === "download"), false);
  // Chỉ thử 1 lần + 1 retry ở cảnh 1 rồi dừng hẳn (không nhảy sang cảnh 2)
  assert.equal(h.events.filter(([event]) => event === "attach").length, 4);
  assert.equal(h.get("storyStatus").dataset.error, "true");
  assert.match(h.get("storyStatus").textContent, /Đã tải 0\/3 tệp/);
});

test("remembers Gemini API key only when the user opts in", async () => {
  const apiKey = "opt-in-remember-key";
  const h = harness({ engine: "gemini", apiKey });
  assert.equal(h.events.some(([event]) => event === "storage"), false);

  h.get("storyRememberKey").checked = true;
  h.get("storyRememberKey").callbacks.change();
  const saved = h.events.find(([event, area, values]) => event === "storage" && area === "local" && values.geminiApiKey === apiKey);
  assert.ok(saved, "key should be saved when checkbox is checked");

  h.get("storyRememberKey").checked = false;
  h.get("storyRememberKey").callbacks.change();
  const cleared = h.events.findLast(([event, area, values]) => event === "storage" && area === "local");
  assert.equal(cleared[2].geminiApiKey, "");
});

test("replans automatically when Gemini stretches a shot to 13 seconds against SOP v4.4 pacing", async () => {
  const sopWithPacing = [
    "# Master SOP v4.4 (Universal): Ghost Stories",
    "**Default output:** 9:16 · 30 fps · 00:40–00:58",
    "## 5. AI Imagery",
    "Budget 14–20 shots: Intro 1.8–2.0s/shot · Beat 2–3 at 2.0–3.0s/shot · Beat 4 at 2.5–4.5s/shot · Climax at 2.0–3.0s/shot · Ending 2.5–5.0s.",
  ].join("\n\n");
  const stretchedDraft = {
    ...scriptOnlyDraft,
    referenceImages: [],
    scenes: [
      { title: "Intro", mediaType: "image", startTime: "00:00.0", endTime: "00:04.0", imagePrompt: "A", videoPrompt: "", references: [] },
      { title: "Setup", mediaType: "image", startTime: "00:04.0", endTime: "00:15.0", imagePrompt: "B", videoPrompt: "", references: [] },
      { title: "Reversal", mediaType: "image", startTime: "00:15.0", endTime: "00:27.0", imagePrompt: "C", videoPrompt: "", references: [] },
      { title: "Climax Confrontation", mediaType: "video", startTime: "00:27.0", endTime: "00:40.0", imagePrompt: "D", videoPrompt: "Slow dolly-in.", references: [] },
      { title: "Ending", mediaType: "image", startTime: "00:40.0", endTime: "00:45.0", imagePrompt: "E", videoPrompt: "", references: [] },
    ],
  };
  const requests = [];
  const drafts = [stretchedDraft, repairedDraft];
  const h = harness({
    source: sopWithPacing,
    original: scriptOnlyOriginal,
    files: [],
    engine: "gemini",
    apiKey: "test-pacing-key",
    geminiFetch: (_address, request) => {
      const [part] = JSON.parse(request.body).contents[0].parts;
      const parsed = JSON.parse(part.text);
      const draft = drafts[requests.length];
      requests.push(parsed);
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(draft) }] } }],
      });
    },
  });

  await h.analyze();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].pacing, { minShots: 14, maxShots: 20, maxShotSeconds: 5 });
  assert.match(requests[1].timelineFeedback, /Climax Confrontation \(13s\)/);
  assert.equal(h.get("storyPreview").hidden, false);
  assert.equal(h.get("previewScenesCount").textContent, "16 cảnh");
});

test("saves a prompt pack on machine 1 and imports & runs it on machine 2 with zero AI calls", async () => {
  // Máy 1: phân tích bằng Gemini rồi lưu bộ prompt (.json)
  const machine1 = harness({
    source: null,
    original: scriptOnlyOriginal,
    files: [],
    engine: "gemini",
    apiKey: "machine-1-only-key",
    geminiFetch: () => Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(scriptOnlyDraft) }] } }],
    }),
  });
  await machine1.analyze();
  await machine1.exportPack();
  const packDownload = machine1.events.find(([event, , filename]) =>
    event === "download" && filename.endsWith("-bo-prompt.json")
  );
  assert.ok(packDownload, "should download portable .json prompt pack");
  const packJson = machine1.events.find(([event, text]) =>
    event === "markdown" && text.includes('"h2dev-flow-story-pack"')
  )?.[1];
  assert.ok(packJson, "exported .json content should be present");

  // Máy 2: KHÔNG API key, KHÔNG SOP, KHÔNG kịch bản -> nạp file .json và chạy thẳng trên Flow
  const mediaResults = [portrait, stairwell, reverse, still, motion, closeUp];
  const machine2 = harness({
    source: null,
    original: "",
    files: [],
    engine: "gemini",
    apiKey: "",
    mediaResults,
    imageData: { [portrait]: portraitData, [stairwell]: stairwellData, [reverse]: reverseData },
  });
  await machine2.importFile("The-stairwell-bo-prompt.json", packJson);
  assert.equal(machine2.get("storyPreview").hidden, false);
  assert.equal(machine2.get("previewTitle").textContent, "The stairwell");
  assert.equal(machine2.events.some(([event]) => event === "gemini-fetch"), false);

  await machine2.execute();
  assert.equal(machine2.events.some(([event]) => event === "gemini-fetch"), false);
  assert.deepEqual(
    machine2.events.filter(([event]) => event === "download").map(([, url]) => url),
    mediaResults
  );
  assert.deepEqual(
    machine2.events.filter(([event]) => event === "upload").map(([, , data]) => data),
    [stairwellData, portraitData, reverseData, frameData]
  );
  assert.match(machine2.get("storyStatus").textContent, /Đã tải 6\/6 tệp/);
});

test("switches between automatic story mode and manual prompt mode and persists preference", async () => {
  const run = harness();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(run.get("story").hidden, false);
  assert.equal(run.get("manual").hidden, true);
  assert.equal(run.get("modeAuto").dataset.active, "true");
  assert.equal(run.get("modeManual").dataset.active, "false");

  run.get("modeManual").callbacks.click();
  assert.equal(run.get("story").hidden, true);
  assert.equal(run.get("manual").hidden, false);
  assert.equal(run.get("modeAuto").dataset.active, "false");
  assert.equal(run.get("modeManual").dataset.active, "true");
  assert.ok(
    run.events.some(([event, area, values]) => event === "storage" && area === "local" && values.workMode === "manual")
  );

  run.get("modeAuto").callbacks.click();
  assert.equal(run.get("story").hidden, false);
  assert.equal(run.get("manual").hidden, true);
  assert.equal(run.get("modeAuto").dataset.active, "true");
  assert.equal(run.get("modeManual").dataset.active, "false");
  assert.ok(
    run.events.some(([event, area, values]) => event === "storage" && area === "local" && values.workMode === "auto")
  );
});
