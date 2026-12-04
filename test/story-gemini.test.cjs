const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = new vm.Script(
  fs.readFileSync(path.join(__dirname, "..", "story-gemini.js"), "utf8"),
  { filename: "story-gemini.js" },
);
const apiKey = "test-only-key";
const primaryUrl = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent";
const fallbackUrl = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent";
const request = {
  systemPrompt: "Return a structured story plan.",
  input: {
    sop: "Use image and video prompts.",
    story: "A lantern burns in an empty house.",
    selectedFiles: ["lantern.png"],
    libraryReferences: ["House"],
    localImageBytes: "test-image-bytes",
  },
  schema: { type: "object", properties: { title: { type: "string" } } },
};

function harness(fetch, AbortSignalImpl = AbortSignal) {
  const context = vm.createContext({ fetch, AbortSignal: AbortSignalImpl });
  script.runInContext(context);
  const controller = new AbortController();
  return {
    controller,
    start: () => context.StoryGemini.analyze({
      apiKey, request, signal: controller.signal, onStatus() {},
    }),
  };
}

test("Gemini API uses a key header, sends text only, and parses the structured reply", async () => {
  let calls = 0;
  const h = harness(async (url, options) => {
    calls++;
    assert.equal(url, primaryUrl);
    assert.equal(options.method, "POST");
    assert.equal(options.headers["x-goog-api-key"], apiKey);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.doesNotMatch(options.body, /test-only-key|test-image-bytes/);
    const body = JSON.parse(options.body);
    assert.equal(body.systemInstruction.parts[0].text, request.systemPrompt);
    assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), {
      sop: request.input.sop,
      story: request.input.story,
      selectedFiles: request.input.selectedFiles,
      libraryReferences: request.input.libraryReferences,
    });
    assert.deepEqual(body.generationConfig.responseFormat.text, {
      mimeType: "APPLICATION_JSON", schema: request.schema,
    });
    assert.equal(body.store, false);
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          finishReason: "STOP",
          content: { parts: [{ thought: true, text: "Internal" }, { text: '{"title":"Lantern"}' }] },
        }],
      }),
    };
  });
  assert.equal((await h.start()).title, "Lantern");
  assert.equal(calls, 1);
});

function errorResponse(status, reason) {
  return {
    ok: false,
    status,
    json: async () => ({ error: { message: `raw-${apiKey}`, details: [{ reason }] } }),
  };
}

test("Gemini API tries Gemini 3.8 Flash after Gemini 3.5 Flash-Lite returns HTTP 503", async () => {
  const calls = [];
  const h = harness(async (url, options) => {
    calls.push({ url, options });
    if (calls.length === 1) return errorResponse(503, "UNAVAILABLE");
    return {
      ok: true,
      json: async () => ({
        candidates: [{
          finishReason: "STOP",
          content: { parts: [{ text: '{"title":"Lantern"}' }] },
        }],
      }),
    };
  });

  assert.equal((await h.start()).title, "Lantern");
  assert.deepEqual(calls.map(({ url }) => url), [primaryUrl, fallbackUrl]);
  assert.deepEqual(calls[1].options.headers, calls[0].options.headers);
  assert.equal(calls[1].options.body, calls[0].options.body);
  assert.equal(calls[1].options.signal, calls[0].options.signal);
  assert.equal(calls[1].options.credentials, "omit");
  assert.equal(calls[1].options.redirect, "error");
});

test("Gemini API stops after both models return HTTP 503", async () => {
  const calls = [];
  const h = harness(async (url) => {
    calls.push(url);
    return errorResponse(503, "UNAVAILABLE");
  });

  await assert.rejects(h.start(), /quá tải/);
  assert.deepEqual(calls, [primaryUrl, fallbackUrl]);
});

test("Gemini API reports non-503 HTTP errors without trying another model or leaking the raw response", async () => {
  for (const [status, reason, message] of [
    [400, "API_KEY_INVALID", /không xác thực được khóa/],
    [401, "UNAUTHENTICATED", /không xác thực được khóa/],
    [403, "PERMISSION_DENIED", /chưa có quyền/],
    [429, "RESOURCE_EXHAUSTED", /hạn mức/],
    [500, "INTERNAL", /HTTP 500/],
  ]) {
    const calls = [];
    const h = harness(async (url) => {
      calls.push(url);
      return errorResponse(status, reason);
    });
    await assert.rejects(h.start(), (error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /raw-|test-only-key/);
      return true;
    });
    assert.deepEqual(calls, [primaryUrl]);
  }
});

test("Gemini API reports a network error without trying another model", async () => {
  const calls = [];
  const h = harness(async (url) => {
    calls.push(url);
    throw new TypeError(`raw-${apiKey}`);
  });

  await assert.rejects(h.start(), /Không kết nối được Gemini API/);
  assert.deepEqual(calls, [primaryUrl]);
});

test("Gemini API reports an unusable successful response without generating another plan", async () => {
  const calls = [];
  const h = harness(async (url) => {
    calls.push(url);
    return { ok: true, json: async () => ({ candidates: [] }) };
  });

  await assert.rejects(h.start(), /kế hoạch sai định dạng/);
  assert.deepEqual(calls, [primaryUrl]);
});

function pendingFetch(_url, { signal }) {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

test("Gemini API stops promptly when the user cancels the story", async () => {
  const h = harness(pendingFetch);
  const result = h.start();
  h.controller.abort();
  await assert.rejects(result, { name: "AbortError" });
});

test("Gemini API reports a timeout and leaves the parent workflow signal active", async () => {
  const timeout = new AbortController();
  const calls = [];
  const h = harness((url, options) => {
    calls.push(url);
    return pendingFetch(url, options);
  }, {
    any: AbortSignal.any,
    timeout(ms) {
      assert.equal(ms, 120000);
      return timeout.signal;
    },
  });
  const result = h.start();
  timeout.abort(new DOMException("Timed out", "TimeoutError"));
  await assert.rejects(result, /chưa phản hồi sau 120 giây/);
  assert.equal(h.controller.signal.aborted, false);
  assert.deepEqual(calls, [primaryUrl]);
});

test("Gemini API supports selecting a specific model directly and uses responseSchema for 2.5 models", async () => {
  const calls = [];
  const context = vm.createContext({
    fetch: async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return {
        ok: true,
        json: async () => ({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"title":"Direct"}' }] } }],
        }),
      };
    },
    AbortSignal,
  });
  script.runInContext(context);
  const controller = new AbortController();

  const res25 = await context.StoryGemini.analyze({
    apiKey, request, signal: controller.signal, onStatus() {}, model: "gemini-2.5-flash",
  });
  assert.equal(res25.title, "Direct");
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent");
  assert.equal(calls[0].body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(calls[0].body.generationConfig.responseSchema, request.schema);
  assert.equal(calls[0].body.store, undefined);

  const res38 = await context.StoryGemini.analyze({
    apiKey, request, signal: controller.signal, onStatus() {}, model: "gemini-3.8-flash",
  });
  assert.equal(res38.title, "Direct");
  assert.equal(calls[1].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(calls[1].body.generationConfig.responseFormat.text.mimeType, "APPLICATION_JSON");
  assert.equal(calls[1].body.store, false);
});

test("Gemini API lists generateContent-capable Gemini models for the user's key", async () => {
  const context = vm.createContext({
    fetch: async (url, options) => {
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100");
      assert.equal(options.headers["x-goog-api-key"], apiKey);
      return {
        ok: true,
        json: async () => ({
          models: [
            { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/embedding-001", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
      };
    },
    AbortSignal,
  });
  script.runInContext(context);
  const models = await context.StoryGemini.listModels({ apiKey });
  assert.deepEqual(Array.from(models, (m) => m.id), ["gemini-2.5-flash", "gemini-3.8-flash"]);
});
