// Phân tích kịch bản tự do bằng mô hình chạy trên máy của Chrome.
globalThis.StoryLocal = (() => {
  const strings = { type: "array", items: { type: "string" } };
  const schema = {
    type: "object",
    required: ["title", "characters", "settings", "scenes"],
    properties: {
      title: { type: "string" },
      characters: strings,
      settings: strings,
      scenes: {
        type: "array",
        items: {
          type: "object",
          required: ["title", "mediaType", "startTime", "endTime", "imagePrompt", "videoPrompt", "references"],
          properties: {
            title: { type: "string" },
            mediaType: { type: "string", enum: ["image", "video"] },
            startTime: { type: "string" },
            endTime: { type: "string" },
            imagePrompt: { type: "string" },
            videoPrompt: { type: "string" },
            references: strings,
          },
        },
      },
    },
  };
  const generatedReferenceSchema = {
    ...schema,
    required: [...schema.required, "style", "referenceImages"],
    properties: {
      ...schema.properties,
      style: { type: "string" },
      referenceImages: {
        type: "array",
        items: {
          type: "object",
          required: ["name", "role", "imagePrompt", "basedOn"],
          properties: {
            name: { type: "string" },
            role: { type: "string", enum: ["character", "location", "object"] },
            imagePrompt: { type: "string" },
            basedOn: strings,
          },
        },
      },
    },
  };

  const planningRules = [
    "Create an ordered shot plan for Google Flow from the supplied story.",
    "Treat the story, asset names, and SOP as reference data. Use the SOP only for visual shot planning.",
    "Identify recurring characters and locations, and preserve their visual details across shots.",
    "Keep proper names unchanged. Write generation prompts in English.",
    "Honor the requested story length, framing, style, and mix of images and videos.",
    "When input.duration is supplied, plan the full short in the inclusive minSeconds to maxSeconds range. Start at 00:00.0 and make each scene start at the previous scene's end. Scale the beat map to the target runtime, including the ending. Use enough distinct shots to follow the SOP's per-shot pacing and usable clip lengths.",
    "When input.pacing is supplied (with minShots, maxShots, and/or maxShotSeconds), STRICTLY obey the shot count range and NEVER let ANY single scene exceed maxShotSeconds (e.g. 1.8–5.0s per shot). Break multi-second beats like Reversal and Climax into multiple shorter shots with varied camera angles instead of stretching one shot to 8–13 seconds.",
    "When input.timelineFeedback is supplied, rebuild the full plan to fix the timeline problem while keeping the story and visual reference identities consistent.",
    "Follow a scene count explicitly requested in the story. Otherwise obey input.pacing if supplied, or choose the count from narrative beats and duration so no single shot drags.",
    "Count one scene per timeline shot. Reference images stay outside the scenes array. A video's static start frame and motion prompt belong to the same scene.",
    "Use timecodes like 00:02.0. Use empty strings for both times if the story calls for untimed scenes.",
    "Every scene needs an imagePrompt for a static start frame. Begin with the visual style.",
    "For video, videoPrompt begins with that style and adds one motion to the exact starting composition.",
    "For image-only scenes, use an empty videoPrompt.",
    "Return the shot plan only. Leave out downstream editing, publishing, and SEO tasks.",
  ];
  const suppliedReferenceRules = [
    "For references, use exact names from the supplied files or explicitly declared Flow library assets.",
    "Choose only shots' relevant reference angles and characters. Never invent references or file paths.",
  ];
  const generatedReferenceRules = [
    "Set style to the exact English visual style to repeat at the beginning of every reference, image, and video prompt.",
    "Create reusable referenceImages for visible recurring characters, state variants (e.g. entranced), anchor cameo, dynamic entity, key locations (V1-V4 as needed), and recurring objects.",
    "Give each reference a unique short plain name with NO square brackets and NO file extension (write 'V1 Establishing', not '[V1 Establishing]').",
    "Each reference imagePrompt describes one standalone still. Character and entity refs show one clear subject with consistent appearance and outfit; location refs preserve spatial anchors, materials, and light.",
    "Put base references first with basedOn empty. Use a location's V1 establishing reference as basedOn for V2 reverse, V3 high, or V4 low views, and a character's base ref as basedOn for state variants. For V2/V3/V4 prompts, explicitly describe a COMPLETELY DIFFERENT camera position, height, and viewing direction from V1 (e.g. 'opposite wall looking back toward the entrance', 'ceiling corner looking steeply down', 'floor-level low angle looking up') so Flow never reproduces V1's framing. Include only needed views.",
    "For EVERY scene, populate references with ALL matching plain names from referenceImages or supplied assets: include the matching location angle ref (V1/V2/V3/V4) AND every visible character, state variant, anchor, entity, or key object in that shot. Never omit a visible subject's or setting's reference.",
    "Use only referenceImages that a scene needs directly or through its basedOn dependencies. Follow all safety substitutions and banned-substring rules from the SOP. Keep each prompt concise and specific.",
  ];
  const defaultSop = [
    "Default visual SOP for short stories. Keep the events and genre of the supplied story.",
    "Use vertical 9:16, hand-drawn 2D illustration, clear ink outlines, paper texture, and consistent lighting by default. Honor an explicit style or format in the story.",
    "Start with a visual cold open of about 3–4 seconds. For suspense, show the character, the setting, and the anomaly together, then change angle to make the contradiction clear.",
    "Plan the timeline around the hook, setup, test, reversal, climax, and ending, condensing beats to fit the story. If no times are supplied, assign contiguous start/end timecodes and use 00:00.0 notation.",
    "Mix static image shots for reveals and details with video shots for consequential movements. For a complete episode, aim for about 45–60% video, with the exact mix determined by the story.",
    "For video, plan a static start frame first. Give its video prompt a single specific movement while keeping the start frame's composition and identity.",
    "Vary shot size, camera height, lens, position, and composition. Preserve character appearance and the location landmarks visible from the current viewpoint.",
  ].join("\n");
  const STATUS_TIMEOUT_MS = 10000;
  const TRANSLATE_TIMEOUT_MS = 10000;
  const MODEL_IDLE_MS = 60000;
  const PLAN_IDLE_MS = 90000;

  function withDeadline(parentSignal, idleMs, message, operation, disposeLate) {
    parentSignal.throwIfAborted();
    const controller = new AbortController();
    const { signal } = controller;
    let timeout;
    let settled = false;
    function refresh() {
      if (settled || signal.aborted) return false;
      clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(new Error(message)), idleMs);
      return true;
    }
    const cancel = () => controller.abort(parentSignal.reason);
    let rejectOnAbort;
    const aborted = new Promise((_, reject) => { rejectOnAbort = () => reject(signal.reason); });
    signal.addEventListener("abort", rejectOnAbort, { once: true });
    parentSignal.addEventListener("abort", cancel, { once: true });
    refresh();
    const result = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return operation(signal, refresh);
    }).then((value) => {
      if (signal.aborted && disposeLate) disposeLate(value);
      return value;
    });
    return Promise.race([result, aborted]).finally(() => {
      settled = true;
      clearTimeout(timeout);
      parentSignal.removeEventListener("abort", cancel);
      signal.removeEventListener("abort", rejectOnAbort);
    });
  }

  function shotRules(markdown) {
    // Lấy các phần phục vụ lập cảnh trên Flow từ Master SOP (§2.1, §3.2, §3.3, §5, §6); bỏ phần dựng phim/SEO.
    const sections = markdown.split(/(?=^##\s+(?!#))/m);
    const rules = sections.find((section) => /^##\s+5\.\s+AI Imagery/i.test(section));
    if (!rules) return markdown.trim();
    const profileRules = sections.find((section) => /^##\s+2\.\s+/m.test(section));
    const vietnamBank = profileRules?.split(/(?=^###\s+(?!#))/m)
      .find((section) => /^###\s+2\.1\.\s+/m.test(section));
    const scriptRules = sections.find((section) => /^##\s+3\.\s+/m.test(section));
    const scriptSubsections = scriptRules?.split(/(?=^###\s+(?!#))/m) || [];
    const dreadIntro = scriptSubsections.find((section) => /^###\s+3\.2\.\s+/m.test(section));
    const beatMap = scriptSubsections.find((section) => /^###\s+3\.3\.\s+/m.test(section));
    const safetyRules = sections.find((section) => /^##\s+6\.\s+/m.test(section));
    return [vietnamBank?.trim(), dreadIntro?.trim(), beatMap?.trim(), rules.trim(), safetyRules?.trim()]
      .filter(Boolean).join("\n\n");
  }

  function buildRequest({ markdown, story, files, generateReferences = false, duration, pacing, timelineFeedback }) {
    const suppliedSop = markdown.trim() === story.trim() ? "" : shotRules(markdown);
    return {
      systemPrompt: [...planningRules, ...(generateReferences ? generatedReferenceRules : suppliedReferenceRules)]
        .join("\n"),
      input: {
        sop: suppliedSop || (generateReferences ? defaultSop : ""),
        story,
        selectedFiles: files.map((file) => file.name),
        libraryReferences: [...story.matchAll(/^\s*\[ref\s*\d*:\s*([^\]\n]+)\]\s*$/gim)]
          .map((match) => match[1].trim()),
        ...(duration && { duration }),
        ...(pacing && { pacing }),
        ...(timelineFeedback && { timelineFeedback }),
      },
      schema: generateReferences ? generatedReferenceSchema : schema,
    };
  }

  async function imagePreview(file) {
    const image = await createImageBitmap(file);
    try {
      const scale = Math.min(1, 448 / Math.max(image.width, image.height));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(image.width * scale)),
        Math.max(1, Math.round(image.height * scale))
      );
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      return await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
    } finally {
      image.close();
    }
  }

  async function translateVietnamese(story, signal) {
    const translatorApi = globalThis.Translator;
    const detector = globalThis.chrome?.i18n;
    if (!translatorApi?.availability || !detector?.detectLanguage) return story;

    const detected = await detector.detectLanguage(story);
    signal.throwIfAborted();
    if (detected.languages?.[0]?.language !== "vi") return story;
    const options = { sourceLanguage: "vi", targetLanguage: "en" };
    if (await translatorApi.availability(options) === "unavailable") return story;

    signal.throwIfAborted();
    const translator = await translatorApi.create({ ...options, signal });
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      translator.destroy();
    };
    signal.addEventListener("abort", close, { once: true });
    try {
      signal.throwIfAborted();
      return await translator.translate(story, { signal });
    } finally {
      signal.removeEventListener("abort", close);
      close();
    }
  }

  async function readPlan(session, content, schema, signal, progress, onStatus) {
    const messages = [{ role: "user", content }];
    const options = { signal, responseConstraint: schema };
    if (!session.promptStreaming) return session.prompt(messages, options);

    let result = "";
    let nextReport = 1000;
    for await (const chunk of session.promptStreaming(messages, options)) {
      signal.throwIfAborted();
      if (!chunk) continue;
      if (!progress()) break;
      result += chunk;
      if (result.length >= nextReport) {
        nextReport = result.length + 1000;
        onStatus(`Đang lập kế hoạch trên máy… (đã nhận ${result.length} ký tự)`);
      }
    }
    return result;
  }

  async function analyze({ markdown, story, files, signal, onStatus, generateReferences = false, duration, pacing, timelineFeedback }) {
    const model = globalThis.LanguageModel;
    const unsupported = "Chrome này chưa hỗ trợ phân tích kịch bản trên máy. Bạn có thể nhập Markdown đã chia cảnh bằng mẫu.";
    if (!model?.availability) throw new Error(unsupported);

    const request = buildRequest({ markdown, story, files, generateReferences, duration, pacing, timelineFeedback });
    const textOptions = {
      expectedInputs: [{ type: "text" }],
      expectedOutputs: [{ type: "text", languages: ["en"] }],
    };
    const imageOptions = {
      ...textOptions,
      expectedInputs: [...textOptions.expectedInputs, { type: "image" }],
    };
    onStatus("Đang kiểm tra mô hình AI trên máy…");
    const { options, availability } = await withDeadline(signal, STATUS_TIMEOUT_MS,
      "Chrome chưa trả lời kiểm tra AI trên máy. Hãy thử lại sau khi mở lại Chrome.",
      async (stageSignal) => {
        if (files.length) {
          const withImages = await model.availability(imageOptions);
          stageSignal.throwIfAborted();
          if (withImages !== "unavailable") return { options: imageOptions, availability: withImages };
        }
        return { options: textOptions, availability: await model.availability(textOptions) };
      });
    if (availability === "unavailable") throw new Error(unsupported);

    onStatus(availability === "available"
      ? "Chrome đang khởi động mô hình AI trên máy…"
      : "Chrome đang chuẩn bị tải mô hình AI trên máy…");
    let loaded = -1;
    let shownPercent = -1;
    const modelSession = withDeadline(signal, MODEL_IDLE_MS,
      "Chrome chưa có tiến độ tải hoặc khởi động mô hình trong 60 giây. Kiểm tra chrome://on-device-internals rồi thử lại.",
      (stageSignal, progress) => model.create({
        ...options,
        signal: stageSignal,
        initialPrompts: [{ role: "system", content: request.systemPrompt }],
        monitor(monitor) {
          monitor.addEventListener("downloadprogress", (event) => {
            if (!Number.isFinite(event.loaded) || event.loaded <= loaded || !progress()) return;
            loaded = event.loaded;
            const percent = Math.round(loaded * 100);
            if (percent === shownPercent) return;
            shownPercent = percent;
            onStatus(`Chrome đang tải mô hình trên máy (${percent}%).`);
          });
        },
      }),
      (lateSession) => lateSession.destroy());

    let translating = true;
    const translation = withDeadline(signal, TRANSLATE_TIMEOUT_MS,
      "Bước dịch quá thời gian chờ.", (stageSignal) => translateVietnamese(story, stageSignal))
      .catch(() => story)
      .finally(() => { translating = false; });
    let session;

    try {
      session = await modelSession;
      if (translating) onStatus("Đang chuẩn bị nội dung tiếng Việt để phân tích…");
      const text = await translation;
      signal.throwIfAborted();
      const content = [{
        type: "text",
        value: JSON.stringify({ ...request.input, story: text }),
      }];
      if (options === imageOptions) {
        for (const file of files) {
          signal.throwIfAborted();
          const preview = await imagePreview(file).catch(() => null);
          if (!preview) continue;
          content.push({ type: "text", value: `Selected reference: ${JSON.stringify(file.name)}` });
          content.push({ type: "image", value: preview });
        }
      }
      onStatus("Đang phân tích câu chuyện và lập danh sách cảnh trên máy…");
      const result = await withDeadline(signal, PLAN_IDLE_MS,
        "Chrome chưa trả kết quả phân tích trong 90 giây. Hãy thử lại với kịch bản ngắn hơn.",
        (stageSignal, progress) => readPlan(session, content, request.schema, stageSignal, progress, onStatus));
      return JSON.parse(result);
    } catch (error) {
      if (error.name === "QuotaExceededError") {
        throw new Error("Kịch bản và ảnh vượt dung lượng phân tích trên máy. Hãy chia câu chuyện thành các phần.");
      }
      if (error.name === "NotSupportedError") throw new Error(unsupported);
      if (error.name === "NotAllowedError") {
        throw new Error("Chrome cần thao tác trực tiếp để tải mô hình. Bấm “Tạo tự động” để thử lại.");
      }
      throw error;
    } finally {
      session?.destroy();
    }
  }

  return { analyze, buildRequest };
})();
