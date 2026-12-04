// Gọi Gemini API từ side panel khi người dùng chọn chế độ dùng khóa API.
globalThis.StoryGemini = (() => {
  const apiBase = "https://generativelanguage.googleapis.com/v1beta/models";
  const primaryModel = "gemini-3.5-flash-lite";
  const fallbackModel = "gemini-3.8-flash";
  const timeoutMs = 120000;

  function errorMessage(status, error) {
    const invalidKey = Array.isArray(error?.details) &&
      error.details.some((detail) => detail?.reason === "API_KEY_INVALID");
    if (status === 401 || invalidKey) return "Gemini API không xác thực được khóa. Kiểm tra lại khóa trong Google AI Studio.";
    if (status === 403) return "Khóa hoặc dự án chưa có quyền gọi Gemini API. Kiểm tra quyền và giới hạn của khóa.";
    if (status === 429) return "Đã chạm hạn mức Gemini API. Kiểm tra hạn mức của dự án rồi thử lại.";
    if (status === 404) return "Dự án chưa truy cập được mô hình Gemini được yêu cầu.";
    if (status === 503) return "Cả hai mô hình Gemini đều đang quá tải. Hãy thử lại sau.";
    return `Gemini API từ chối yêu cầu (HTTP ${status}).`;
  }

  function parsePlan(payload) {
    const candidate = payload?.candidates?.[0];
    if (payload?.promptFeedback?.blockReason || candidate?.finishReason === "SAFETY") {
      throw new Error("Gemini API đã chặn nội dung kịch bản.");
    }
    if (candidate?.finishReason === "MAX_TOKENS") {
      throw new Error("Gemini API chưa hoàn thành kế hoạch. Hãy thử với kịch bản ngắn hơn.");
    }
    if (candidate?.finishReason && candidate.finishReason !== "STOP") {
      throw new Error("Gemini API dừng trước khi hoàn thành kế hoạch.");
    }
    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts)
      ? parts.filter((part) => !part?.thought && typeof part?.text === "string")
        .map((part) => part.text).join("")
      : "";
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Gemini API trả về kế hoạch sai định dạng.");
    }
  }

  function buildBody(modelId, request) {
    const { sop, story, selectedFiles, libraryReferences, duration, pacing, timelineFeedback } = request.input;
    const base = {
      systemInstruction: { parts: [{ text: request.systemPrompt }] },
      contents: [{
        role: "user",
        parts: [{ text: JSON.stringify({ sop, story, selectedFiles, libraryReferences, duration, pacing, timelineFeedback }) }],
      }],
    };
    if (/^gemini-3\./i.test(modelId)) {
      return JSON.stringify({
        ...base,
        generationConfig: {
          responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: request.schema } },
        },
        store: false,
      });
    }
    return JSON.stringify({
      ...base,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: request.schema,
      },
    });
  }

  async function listModels({ apiKey, signal } = {}) {
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!key) throw new Error("Hãy nhập khóa Gemini API.");
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("Khóa Gemini API chứa ký tự không hợp lệ.");
    const timeout = AbortSignal.timeout(15000);
    const fetchSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    let payload;
    try {
      response = await fetch(`${apiBase}?pageSize=100`, {
        method: "GET",
        headers: { "x-goog-api-key": key },
        credentials: "omit",
        redirect: "error",
        signal: fetchSignal,
      });
      payload = await response.json().catch(() => null);
    } catch {
      signal?.throwIfAborted();
      if (timeout.aborted) throw new Error("Tải danh sách model Gemini quá 15 giây.");
      throw new Error("Không kết nối được Gemini API để tải danh sách model.");
    }
    if (!response.ok) throw new Error(errorMessage(response.status, payload?.error));
    const list = Array.isArray(payload?.models) ? payload.models : [];
    return list
      .filter((entry) => Array.isArray(entry?.supportedGenerationMethods) &&
        entry.supportedGenerationMethods.includes("generateContent") &&
        typeof entry?.name === "string" && /^models\/gemini-/i.test(entry.name))
      .map((entry) => {
        const id = entry.name.replace(/^models\//, "");
        return { id, label: entry.displayName ? `${entry.displayName} (${id})` : id };
      });
  }

  async function analyze({ apiKey, request, signal, onStatus, model = "auto", onLog }) {
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!key) throw new Error("Hãy nhập khóa Gemini API.");
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error("Khóa Gemini API chứa ký tự không hợp lệ.");
    signal.throwIfAborted();

    const selectedModel = typeof model === "string" && model.trim() && model !== "auto" ? model.trim() : "";
    const firstModel = selectedModel || primaryModel;
    const canFallback = !selectedModel;
    let statusBase = selectedModel
      ? `Đang lập kế hoạch bằng ${selectedModel}…`
      : "Đang lập kế hoạch bằng Gemini API…";
    onStatus(statusBase);

    const startedAt = Date.now();
    let timer = null;
    if (typeof setInterval === "function" && typeof clearInterval === "function") {
      timer = setInterval(() => {
        if (signal.aborted) return;
        const secs = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        onStatus(`${statusBase} (${secs}s)`);
      }, 1000);
    }

    const timeout = AbortSignal.timeout(timeoutMs);
    const fetchSignal = AbortSignal.any([signal, timeout]);
    const makeOptions = (modelId) => ({
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      credentials: "omit",
      redirect: "error",
      signal: fetchSignal,
      body: buildBody(modelId, request),
    });

    let activeModel = firstModel;
    let response;
    let payload;
    try {
      const firstStarted = Date.now();
      const firstOptions = makeOptions(firstModel);
      onLog?.("gemini.request", { model: firstModel });
      response = await fetch(`${apiBase}/${firstModel}:generateContent`, firstOptions);
      onLog?.("gemini.response", { model: firstModel, status: response.status, ms: Date.now() - firstStarted });
      if (canFallback && response.status === 503) {
        await response.body?.cancel().catch(() => {});
        fetchSignal.throwIfAborted();
        activeModel = fallbackModel;
        statusBase = "Gemini 3.5 Flash-Lite đang quá tải. Đang thử Gemini 3.8 Flash…";
        onStatus(statusBase);
        const fallbackStarted = Date.now();
        onLog?.("gemini.request", { model: fallbackModel, fallback: true });
        response = await fetch(`${apiBase}/${fallbackModel}:generateContent`, firstOptions);
        onLog?.("gemini.response", { model: fallbackModel, status: response.status, ms: Date.now() - fallbackStarted });
      }
      payload = await response.json().catch(() => null);
      fetchSignal.throwIfAborted();
    } catch {
      signal.throwIfAborted();
      onLog?.("gemini.error", { model: activeModel, timeout: timeout.aborted, ms: Date.now() - startedAt });
      if (timeout.aborted) {
        throw new Error(`Gemini API (${activeModel}) chưa phản hồi sau 120 giây. Hãy thử chọn model khác hoặc thử lại.`);
      }
      throw new Error("Không kết nối được Gemini API. Hãy kiểm tra mạng rồi thử lại.");
    } finally {
      if (timer !== null) clearInterval(timer);
    }
    if (!response.ok) {
      const reason = payload?.error?.status || payload?.error?.details?.[0]?.reason || "";
      onLog?.("gemini.http_error", { model: activeModel, status: response.status, reason });
      throw new Error(errorMessage(response.status, payload?.error));
    }
    const plan = parsePlan(payload);
    onLog?.("gemini.parsed", {
      model: activeModel,
      finishReason: payload?.candidates?.[0]?.finishReason || "",
      ms: Date.now() - startedAt,
    });
    return plan;
  }

  return { analyze, listModels };
})();
