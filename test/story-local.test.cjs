const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = new vm.Script(
  fs.readFileSync(path.join(__dirname, "..", "story-local.js"), "utf8"),
  { filename: "story-local.js" },
);
const story = "Bốn người tìm thấy một căn nhà cũ giữa rừng.";
const stalled = () => new Promise(() => {});
const flush = () => new Promise(setImmediate);

test("plans a story's timeline count independently from reference and start-frame work", () => {
  const context = vm.createContext({});
  script.runInContext(context);
  const inputs = { story: "Use exactly five scenes.", files: [], generateReferences: true };
  const base = context.StoryLocal.buildRequest({ ...inputs, markdown: "" });
  const withLegacySop = context.StoryLocal.buildRequest({
    ...inputs,
    markdown: "## 5. AI Imagery\n\nBudget 14–20 shots.",
  });
  assert.doesNotMatch(base.input.sop, /14[–-]20/);
  assert.equal(withLegacySop.input.story, inputs.story);
  assert.equal(withLegacySop.systemPrompt, base.systemPrompt);
  assert.match(withLegacySop.systemPrompt, /Follow a scene count explicitly requested in the story/);
  assert.match(withLegacySop.systemPrompt, /Reference images stay outside the scenes array/);
  assert.match(withLegacySop.systemPrompt, /static start frame and motion prompt belong to the same scene/);
});

test("extracts SOP v4.4 visual, Vietnam bank, Dread Intro, and safety sections while dropping CapCut and SEO", () => {
  const context = vm.createContext({});
  script.runInContext(context);
  const sopV44 = [
    "# Master SOP v4.4 (Universal): Ghost Stories",
    "## 2. Story Profile",
    "### 2.1. Vietnam Setting & Character Bank",
    "Chủ trọ (ANCHOR, human): tall gaunt landlord.",
    "## 3. Script",
    "### 3.2. The 4-Layer Dread Intro / Cold Open (00:00.0–00:04.0)",
    "Anomaly Legibility Rule: fills >= 20% of frame.",
    "### 3.3. 6-Beat Map + Retention Points",
    "00:00–00:04 Dread Intro.",
    "## 5. AI Imagery: Lock Kit",
    "Put [STYLE] FIRST in every prompt.",
    "## 6. Google Flow Safety Filter (Implied Horror)",
    "None of these words: blood, corpse, dead, hang, possessed.",
    "## 7. Editing & 3-Layer Audio Mix (CapCut PC)",
    "CapCut track 5 subtitles.",
    "## 9. SEO Metadata",
    "YouTube tags and description.",
  ].join("\n\n");
  const req = context.StoryLocal.buildRequest({
    markdown: sopV44,
    story: "Phòng 13 ở dãy trọ 12 phòng.",
    files: [],
    generateReferences: true,
  });
  assert.match(req.input.sop, /Chủ trọ \(ANCHOR/);
  assert.match(req.input.sop, /Anomaly Legibility Rule/);
  assert.match(req.input.sop, /00:00–00:04 Dread Intro/);
  assert.match(req.input.sop, /Put \[STYLE\] FIRST/);
  assert.match(req.input.sop, /blood, corpse, dead, hang, possessed/);
  assert.doesNotMatch(req.input.sop, /CapCut track 5/);
  assert.doesNotMatch(req.input.sop, /YouTube tags/);
  assert.match(req.systemPrompt, /NO square brackets/i);
  assert.match(req.systemPrompt, /matching location angle ref/i);
});

function harness({ LanguageModel, Translator, i18n } = {}) {
  let now = 0;
  let id = 0;
  const deadlines = new Map();
  const statuses = [];
  const controller = new AbortController();
  const context = vm.createContext({
    AbortController, AbortSignal, DOMException, LanguageModel, Translator, chrome: { i18n },
    Date: class extends Date { static now() { return now; } },
    performance: { now: () => now },
    setTimeout(fn, delay) {
      deadlines.set(++id, { at: now + delay, fn });
      return id;
    },
    clearTimeout(timer) { deadlines.delete(timer); },
  });
  script.runInContext(context);

  const firstDeadline = () => [...deadlines].sort((a, b) => a[1].at - b[1].at)[0];
  const advance = async (until) => {
    let next = firstDeadline();
    while (next && next[1].at <= until) {
      deadlines.delete(next[0]);
      now = next[1].at;
      next[1].fn();
      await flush();
      next = firstDeadline();
    }
    now = until;
  };

  return {
    controller, deadlines, statuses,
    start: () => context.StoryLocal.analyze({
      markdown: "", story, files: [], signal: controller.signal,
      onStatus: (message) => statuses.push(message),
    }),
    nextDeadline: () => firstDeadline()?.[1].at,
    advance,
  };
}

test("uses the original story when preparing the translator stalls", async () => {
  let translatorSignal;
  let input;
  const outputLanguages = [];
  const h = harness({
    i18n: { detectLanguage: async () => ({ languages: [{ language: "vi" }] }) },
    Translator: {
      availability: async () => "available",
      create: ({ signal }) => {
        translatorSignal = signal;
        return stalled();
      },
    },
    LanguageModel: {
      availability: async ({ expectedOutputs }) => {
        outputLanguages.push(expectedOutputs[0].languages?.[0]);
        return "available";
      },
      create: async ({ expectedOutputs }) => {
        outputLanguages.push(expectedOutputs[0].languages?.[0]);
        return {
          prompt: async ([message]) => {
            input = JSON.parse(message.content[0].value).story;
            return '{"title":"Story"}';
          },
          destroy() {},
        };
      },
    },
  });

  const result = h.start();
  await flush();
  assert.ok(translatorSignal);
  assert.ok(h.nextDeadline() > 0, "the translation needs a deadline");
  await h.advance(h.nextDeadline());
  assert.equal((await result).title, "Story");
  assert.equal(input, story);
  assert.deepEqual(outputLanguages, ["en", "en"]);
  assert.equal(translatorSignal.aborted, true);
  assert.equal(h.controller.signal.aborted, false);
  assert.equal(h.deadlines.size, 0);
});

test("extends the model setup deadline on download progress and times out after the download stalls", async () => {
  let report;
  let modelSignal;
  const h = harness({
    LanguageModel: {
      availability: async () => "downloadable",
      create: ({ signal, monitor }) => {
        modelSignal = signal;
        monitor({ addEventListener: (_event, listener) => { report = listener; } });
        return stalled();
      },
    },
  });

  const rejected = assert.rejects(h.start(), /mô hình/i);
  await flush();
  const firstDeadline = h.nextDeadline();
  assert.ok(firstDeadline > 0, "model setup needs a deadline");
  await h.advance(Math.floor(firstDeadline / 2));
  report({ loaded: 0.25, total: 1, lengthComputable: true });
  assert.match(h.statuses.at(-1), /25%/);
  const extendedDeadline = h.nextDeadline();
  assert.ok(extendedDeadline > firstDeadline, "real download progress extends the idle deadline");
  await h.advance(firstDeadline);
  assert.equal(modelSignal.aborted, false);
  report({ loaded: 0.25, total: 1, lengthComputable: true });
  assert.equal(h.nextDeadline(), extendedDeadline, "duplicate progress does not keep the stage alive");
  await h.advance(extendedDeadline);
  await rejected;
  assert.equal(modelSignal.aborted, true);
  assert.equal(h.deadlines.size, 0);
});

test("times out when checking Chrome model availability stalls", async () => {
  const h = harness({ LanguageModel: { availability: stalled } });
  const rejected = assert.rejects(h.start(), /Chrome|mô hình/i);
  await flush();
  assert.ok(h.nextDeadline() > 0, "model availability needs a deadline");
  await h.advance(h.nextDeadline());
  await rejected;
  assert.equal(h.deadlines.size, 0);
});

test("times out a stalled model prompt and destroys the model session", async () => {
  let promptSignal;
  let destroyed = false;
  const h = harness({
    LanguageModel: {
      availability: async () => "available",
      create: async () => ({
        prompt: (_messages, { signal }) => {
          promptSignal = signal;
          return stalled();
        },
        destroy: () => { destroyed = true; },
      }),
    },
  });

  const rejected = assert.rejects(h.start(), /phân tích|mô hình/i);
  await flush();
  assert.ok(h.nextDeadline() > 0, "model inference needs a deadline");
  await h.advance(h.nextDeadline());
  await rejected;
  assert.equal(promptSignal.aborted, true);
  assert.equal(destroyed, true);
  assert.equal(h.deadlines.size, 0);
});

test("keeps streaming analysis alive while Chrome produces more output", async () => {
  let nextChunk;
  const h = harness({
    LanguageModel: {
      availability: async () => "available",
      create: async () => ({
        promptStreaming: () => ({
          [Symbol.asyncIterator]() { return this; },
          next: () => new Promise((resolve) => { nextChunk = resolve; }),
        }),
        destroy() {},
      }),
    },
  });

  const result = h.start();
  await flush();
  const firstDeadline = h.nextDeadline();
  await h.advance(Math.floor(firstDeadline / 2));
  nextChunk({ value: '{"title":', done: false });
  await flush();
  assert.ok(h.nextDeadline() > firstDeadline);
  await h.advance(firstDeadline);
  nextChunk({ value: '"A story"}', done: false });
  await flush();
  nextChunk({ done: true });
  assert.equal((await result).title, "A story");
  assert.equal(h.deadlines.size, 0);
});

test("stops immediately when Chrome never resolves model setup", async () => {
  let modelSignal;
  let resolveModel;
  let destroyed = false;
  const h = harness({
    LanguageModel: {
      availability: async () => "available",
      create: ({ signal }) => {
        modelSignal = signal;
        return new Promise((resolve) => { resolveModel = resolve; });
      },
    },
  });

  const rejected = assert.rejects(h.start(), { name: "AbortError" });
  await flush();
  h.controller.abort();
  await rejected;
  assert.equal(modelSignal.aborted, true);
  assert.equal(h.deadlines.size, 0);
  resolveModel({ destroy: () => { destroyed = true; } });
  await flush();
  assert.equal(destroyed, true, "a session returned after cancellation is released");
});
