const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const load = (name) => fs.readFileSync(path.join(root, name), "utf8");
const planner = vm.runInNewContext(load("story-planner.js") + "\nStoryPlanner", {}, { filename: "story-planner.js" });
const files = [
  { name: "Linh.png", type: "image/png" },
  { name: "Cau-thang-V4.png", type: "image/png" },
];

test("reads the Shorts runtime from the SOP output instead of its aspect ratio or a shot duration", () => {
  const markdown = [
    "# Master SOP: Shorts",
    "**Default output:** 9:16 · 00:40–00:58 · 30 fps",
    "## 5. AI Imagery",
    "Duration: 3 seconds",
  ].join("\n");
  const { minSeconds, maxSeconds } = planner.extractDurationRequirement(markdown);
  assert.equal(minSeconds, 40);
  assert.equal(maxSeconds, 58);
  assert.equal(planner.extractDurationRequirement("**Default output:** 9:16 · 30 fps"), null);
});

test("rejects a required-duration timeline with a gap or overlap even if its end is in range", () => {
  const duration = { minSeconds: 40, maxSeconds: 58 };
  const first = { title: "Opening", startTime: "00:00.0", endTime: "00:20.5" };
  for (const startTime of ["00:20.0", "00:21.0"]) {
    const timeline = planner.validateTimelineDuration([first, { title: "Ending", startTime, endTime: "00:45.0" }], duration);
    assert.equal(timeline.ok, false);
    assert.match(timeline.reason, /Yêu cầu 40–58 giây/);
  }
  const timeline = planner.validateTimelineDuration([first, { title: "Ending", startTime: "00:20,5", endTime: "00:45.0" }], duration);
  assert.equal(timeline.ok, true);
  assert.equal(timeline.actualSeconds, 45);
});

test("builds one still per shot and only animates video shots", () => {
  const plan = planner.analyzeMarkdown({ markdown: load("story-template.md"), files });
  const jobs = planner.buildQueue(plan);

  assert.deepEqual(Array.from(jobs, (job) => job.mediaType), ["image", "video", "image"]);
  assert.equal(jobs[1].frameFrom, jobs[0].sceneId);
  assert.equal(jobs[0].fileTimestamp, "00-00.0_00-02.0_start");
  assert.equal(jobs[0].referenceIds.length, 2);
  assert.equal(jobs[1].referenceIds.length, 0);
  assert.equal(plan.characters[0], "Linh");
  assert.equal(plan.settings[0], "Cầu thang");
  assert.match(jobs[0].prompt, /^Hand-drawn 2D/);
  assert.doesNotMatch(jobs[0].prompt, /dolly/i);
  assert.match(jobs[1].prompt, /slow dolly forward/i);
});

test("combines timed Version B prompts with the matching reference rows", () => {
  const markdown = [
    "## Ref List",
    "[00:00.0 - 00:02.0] [VIDEO - Image-to-Video] | Ref: [Cau-thang-V4.png] [Flow Character]",
    "[00:02.0 - 00:04.0] [IMAGE] | Ref: [Linh.png]",
    "## Clean Prompts",
    "[00:00.0 - 00:02.0] [VIDEO - Image-to-Video]",
    "Hand-drawn 2D watercolor. Linh stands by a doorway. Slow dolly-in by twenty centimeters.",
    "[00:02.0 - 00:04.0] [IMAGE]",
    "Hand-drawn 2D watercolor. Close-up of a key.",
  ].join("\n");
  const plan = planner.analyzeMarkdown({ markdown, files });
  const [still, motion, image] = planner.buildQueue(plan);

  assert.equal(plan.scenes.length, 2);
  assert.deepEqual(Array.from(still.refs), ["Flow Character"]);
  assert.equal(still.referenceIds.length, 2);
  assert.deepEqual(Array.from(image.refs), []);
  assert.equal(image.referenceIds.length, 1);
  assert.doesNotMatch(still.prompt, /dolly/i);
  assert.match(motion.prompt, /dolly/i);
});

test("separates comma-delimited camera motion from the static frame", () => {
  const markdown = [
    "[00:00.0 - 00:02.0] [VIDEO - Image-to-Video]",
    "Hand-drawn watercolor. Linh stands beside the wooden door, locked camera, only the cold lamp flickers.",
  ].join("\n");
  const [still, motion] = planner.buildQueue(planner.analyzeMarkdown({ markdown }));
  assert.equal(still.prompt, "Hand-drawn watercolor. Linh stands beside the wooden door");
  assert.match(motion.prompt, /locked camera, only the cold lamp flickers/);
});

test("requires original story when the Markdown only contains the SOP template", () => {
  const markdown = [
    "# Master SOP v4.3 (Universal): Template",
    "## 1. Story Intake",
    "2. One-sentence summary (≤ 20 words): [...]",
    "## 5. AI Imagery",
    "[00:00.0 - 00:02.0] [IMAGE]",
    "An example from the SOP.",
  ].join("\n");

  assert.throws(() => planner.analyzeMarkdown({ markdown }), (error) =>
    error.code === "NEEDS_STRUCTURED_STORY" && error.story === "");
  assert.throws(() => planner.analyzeMarkdown({ markdown, story: "Linh hears a knock." }), (error) =>
    error.code === "NEEDS_STRUCTURED_STORY" && error.story === "Linh hears a knock.");
  assert.equal(planner.analyzeMarkdown({ markdown: markdown + "\n" + load("story-template.md"), files }).scenes.length, 2);
});

test("resolves Markdown link aliases to the selected file only", () => {
  const markdown = [
    "## Cảnh 1 [IMAGE]",
    "Ảnh: A quiet hallway.",
    "Ref: ![Bóng tối](Cau-thang-V4.png)",
  ].join("\n");
  const plan = planner.analyzeMarkdown({ markdown, files });

  assert.equal(plan.scenes[0].assetIds.length, 1);
  assert.equal(plan.assets.find(({ id }) => id === plan.scenes[0].assetIds[0]).name, "Cau-thang-V4.png");
  assert.throws(() => planner.analyzeMarkdown({ markdown, files: files.slice(0, 1) }), /Chưa chọn ảnh “Cau-thang-V4.png”/);
});

test("requires exact selected filenames or explicitly declared library assets in a model draft", () => {
  const scene = {
    title: "Cảnh 1", mediaType: "image", startTime: "", endTime: "",
    imagePrompt: "Hand-drawn watercolor. A key.", videoPrompt: "", references: ["Linh.png", "Flow Staircase"],
  };
  const draft = { title: "Tiếng gõ", characters: ["Linh"], settings: ["Cầu thang"], scenes: [scene] };
  const markdown = "[ref 1: Flow Staircase]";
  const plan = planner.validateDraft(draft, files, markdown);
  const [image] = planner.buildQueue(plan);

  assert.deepEqual(Array.from(image.refs), ["Flow Staircase"]);
  assert.equal(image.referenceIds.length, 2);
  assert.throws(() => planner.validateDraft(draft, files), /Chưa chọn ảnh “Flow Staircase”/);
  assert.throws(() => planner.validateDraft({ ...draft, scenes: [{ ...scene, references: ["Linh"] }] }, files),
    /Chưa chọn ảnh “Linh”/);
});

const generatedDraft = {
  title: "Chiếc chìa khóa",
  style: "Hand-drawn watercolor",
  characters: ["Linh"],
  settings: ["Cầu thang"],
  referenceImages: [
    { name: "Linh", role: "character", imagePrompt: "Character sheet of Linh in a green coat.", basedOn: [] },
    { name: "Cầu thang V1", role: "location", imagePrompt: "Wide view of a wooden staircase.", basedOn: [] },
    { name: "Cầu thang V4", role: "location", imagePrompt: "Low angle of the same staircase.", basedOn: ["Cầu thang V1"] },
    { name: "Đèn dự phòng", role: "object", imagePrompt: "A brass lamp.", basedOn: [] },
  ],
  scenes: [
    {
      title: "Ở chân cầu thang", mediaType: "video", startTime: "00:00.0", endTime: "00:02.0",
      imagePrompt: "Linh waits for a noise at the bottom of the stairs.",
      videoPrompt: "Hand-drawn watercolor. Dolly in as Linh opens the door.",
      references: ["Linh", "Cầu thang V4"],
    },
    {
      title: "Chìa khóa", mediaType: "image", startTime: "00:02.0", endTime: "00:04.0",
      imagePrompt: "Close-up of a key.", videoPrompt: "",
      references: [],
    },
  ],
};

test("queues needed generated assets and their base views before shots", () => {
  const plan = planner.validateDraft(generatedDraft, [], "", { generateReferences: true });
  const [character, location, lowAngle, still, motion, detail] = planner.buildQueue(plan);
  assert.deepEqual(Array.from(planner.buildQueue(plan), ({ mediaType }) => mediaType),
    ["image", "image", "image", "image", "video", "image"]);
  assert.equal(character.fileTimestamp, "ref-001-linh");
  assert.deepEqual(Array.from(lowAngle.referenceIds), [location.producesReference]);
  assert.deepEqual(Array.from(still.referenceIds), [character.producesReference, lowAngle.producesReference]);
  assert.equal(motion.frameFrom, still.sceneId);
  assert.equal(motion.prompt, generatedDraft.scenes[0].videoPrompt);
  assert.match(detail.prompt, /^Hand-drawn watercolor\. Close-up/);
});

test("validates names and prevents forward dependencies or undeclared refs", () => {
  const options = { generateReferences: true };
  const [character, location, lowAngle] = generatedDraft.referenceImages;
  assert.throws(() => planner.validateDraft({
    ...generatedDraft, referenceImages: [lowAngle, location],
  }, [], "", options), /cần ảnh nguồn “Cầu thang V1” được khai báo trước/);
  assert.throws(() => planner.validateDraft({
    ...generatedDraft, referenceImages: [character, { ...character, name: "LINH" }],
  }, [], "", options), /bị trùng/);
  assert.throws(() => planner.validateDraft({
    ...generatedDraft, referenceImages: [...generatedDraft.referenceImages, { ...character, name: "https://example.org" }],
  }, [], "", options), /ảnh nguồn hợp lệ/);
  assert.throws(() => planner.validateDraft({
    ...generatedDraft, scenes: [{ ...generatedDraft.scenes[0], references: ["Ảnh chưa khai báo"] }],
  }, [], "", options), /Chưa chọn ảnh “Ảnh chưa khai báo”/);
});

test("exports structured Markdown that restores generated refs and exact shot prompts", () => {
  const plan = planner.validateDraft(generatedDraft, [], "", { generateReferences: true });
  const markdown = planner.formatMarkdown(plan, "Linh tìm thấy một chiếc chìa khóa.\n## Cảnh chỉ được kể trong lời thoại");
  assert.match(markdown, /## Câu chuyện\n\n> Linh tìm thấy/);
  assert.match(markdown, /## Phong cách\n\nHand-drawn watercolor/);
  assert.match(markdown, /## Tạo ảnh tham chiếu\n\n### Linh/);
  assert.match(markdown, /## Cảnh 1 — Ở chân cầu thang \[00:00.0 - 00:02.0\] \[VIDEO - Image-to-Video\]/);
  const imported = planner.analyzeMarkdown({ markdown });
  assert.deepEqual(planner.buildQueue(imported), planner.buildQueue(plan));
  assert.equal(planner.formatMarkdown(imported, "Linh tìm thấy một chiếc chìa khóa.\n## Cảnh chỉ được kể trong lời thoại"), markdown);
});

test("normalizes bracketed, diacritic-folded, and angle-code ref names in generated drafts", () => {
  const draft = {
    title: "Phòng 13",
    style: "Hand-drawn 2D indie webcomic horror illustration",
    characters: ["Linh"],
    settings: ["Phòng trọ"],
    referenceImages: [
      { name: "[V1 Establishing - Phòng trọ]", role: "location", imagePrompt: "Wide view of the rental room.", basedOn: [] },
      { name: "[V4 Low - Phòng trọ]", role: "location", imagePrompt: "Floor-level view of the same room.", basedOn: ["[V1]"] },
      { name: "[Linh]", role: "character", imagePrompt: "Character sheet of Linh.", basedOn: [] },
      { name: "[Linh Entranced]", role: "character", imagePrompt: "Linh with wide pale eyes.", basedOn: ["linh"] },
    ],
    scenes: [
      {
        title: "Intro 1", mediaType: "video", startTime: "00:00.0", endTime: "00:02.0",
        imagePrompt: "Linh stands frozen in the room.", videoPrompt: "Slow dolly-in toward Linh.",
        references: ["[V4 Low - Phong tro] [Linh Entranced]"],
      },
      {
        title: "Intro 2", mediaType: "image", startTime: "00:02.0", endTime: "00:04.0",
        imagePrompt: "Empty room with a second shadow.", videoPrompt: "",
        references: ["V1", "LINH"],
      },
    ],
  };
  const plan = planner.validateDraft(draft, [], "", { generateReferences: true });
  assert.deepEqual(Array.from(plan.assets, (a) => a.name), [
    "V1 Establishing - Phòng trọ", "V4 Low - Phòng trọ", "Linh", "Linh Entranced",
  ]);
  const jobs = planner.buildQueue(plan);
  const v1 = jobs.find((j) => j.fileTimestamp.includes("v1-establishing"));
  const v4 = jobs.find((j) => j.fileTimestamp.includes("v4-low"));
  const linh = jobs.find((j) => j.fileTimestamp.endsWith("-linh"));
  const linhEntranced = jobs.find((j) => j.fileTimestamp.includes("linh-entranced"));
  const scene1Still = jobs.find((j) => j.sceneId === "canh-001" && j.mediaType === "image");
  const scene2 = jobs.find((j) => j.sceneId === "canh-002");

  assert.deepEqual(Array.from(v4.referenceIds), [v1.producesReference]);
  assert.deepEqual(Array.from(linhEntranced.referenceIds), [linh.producesReference]);
  assert.deepEqual(Array.from(scene1Still.referenceIds), [v4.producesReference, linhEntranced.producesReference]);
  assert.deepEqual(Array.from(scene2.referenceIds), [v1.producesReference, linh.producesReference]);
});

test("reorders out-of-order refs and collects missing-ref and safety lint warnings in preview mode", () => {
  const draft = {
    title: "Hẻm đêm",
    style: "Indie webcomic horror",
    characters: ["Linh"],
    settings: ["Hẻm"],
    referenceImages: [
      { name: "V4 Low", role: "location", imagePrompt: "Low angle with a hanging wire.", basedOn: ["V1 Establishing"] },
      { name: "V1 Establishing", role: "location", imagePrompt: "Wide view of the dim alley.", basedOn: [] },
    ],
    scenes: [
      {
        title: "Cảnh 1", mediaType: "image", startTime: "00:00.0", endTime: "00:03.0",
        imagePrompt: "Linh has a deadpan stare near the wall.", videoPrompt: "",
        references: ["V4 Low", "Bóng chưa khai báo"],
      },
      {
        title: "Cảnh 2", mediaType: "image", startTime: "00:03.0", endTime: "00:06.0",
        imagePrompt: "Quiet alley under yellow light.", videoPrompt: "",
        references: [],
      },
    ],
  };
  const plan = planner.validateDraft(draft, [], "", { generateReferences: true, allowUnresolved: true });
  const jobs = planner.buildQueue(plan);
  assert.equal(jobs[0].fileTimestamp, "ref-001-v1-establishing");
  assert.equal(jobs[1].fileTimestamp, "ref-002-v4-low");
  assert.deepEqual(Array.from(jobs[1].referenceIds), [jobs[0].producesReference]);
  assert.deepEqual(Array.from(plan.scenes[0].missingReferences), ["Bóng chưa khai báo"]);

  const lint = planner.lintPlan(plan);
  assert.equal(lint.missingRefs.length, 1);
  assert.match(lint.missingRefs[0], /Bóng chưa khai báo/);
  assert.equal(lint.safety.length, 2);
  assert.ok(lint.safety.some((s) => s.target === "Ref: V4 Low" && s.matches.some((m) => m.includes("hanging (hang)"))));
  assert.ok(lint.safety.some((s) => s.target === "Cảnh 1 (Ảnh)" && s.matches.some((m) => m.includes("deadpan (dead)"))));
  assert.deepEqual(Array.from(lint.unreferencedScenes), ["Cảnh 2"]);
});

test("parses SOP v4.4 Lock Kit copy-blocks together with Ref List and Clean Prompts", () => {
  const markdown = [
    "# Phòng trọ số 13",
    "",
    '[STYLE]: "Hand-drawn 2D indie webcomic horror illustration, no text"',
    "",
    "## 4. LOCK KIT",
    "==== [V1 Establishing] ====",
    "[STYLE]. Wide shot, eye-level, 24mm lens, dim rental room with amber lamp.",
    "====",
    "",
    "==== [V4 Low] ==== (load [V1 Establishing] as reference)",
    "[STYLE]. The same room from floor level looking up at the locked door.",
    "====",
    "",
    "==== [Linh] ====",
    "[STYLE]. Character sheet of a young Vietnamese woman in a faded green jacket.",
    "====",
    "",
    "## 6. REF LIST",
    "[00:00.0 - 00:02.0] [VIDEO - Image-to-Video] | Ref: [V4 Low] [Linh]",
    "",
    "[00:02.0 - 00:04.0] [IMAGE] | Ref: [V1]",
    "",
    "## 7. CLEAN PROMPTS",
    "[00:00.0 - 00:02.0] [VIDEO - Image-to-Video]",
    "[STYLE]. Floor-level shot of Linh frozen beside the door, slow dolly-in by twenty centimeters.",
    "",
    "[00:02.0 - 00:04.0] [IMAGE]",
    "[STYLE]. Empty rental room with two shadows on the wall.",
  ].join("\n");

  const plan = planner.analyzeMarkdown({ markdown });
  const jobs = planner.buildQueue(plan);
  assert.equal(plan.assets.filter((a) => a.source === "generated").length, 3);
  assert.equal(plan.scenes.length, 2);
  assert.deepEqual(Array.from(jobs, (j) => j.mediaType), ["image", "image", "image", "image", "video", "image"]);
  // V4 Low phụ thuộc V1 Establishing
  assert.deepEqual(Array.from(jobs[1].referenceIds), [jobs[0].producesReference]);
  // Cảnh 1 gắn đúng V4 Low + Linh
  assert.deepEqual(Array.from(jobs[3].referenceIds), [jobs[1].producesReference, jobs[2].producesReference]);
  // Cảnh 2 dùng "V1" vẫn khớp được "V1 Establishing"
  assert.deepEqual(Array.from(jobs[5].referenceIds), [jobs[0].producesReference]);
});

test("detects Master SOP v4.4 header and reads its 40-58s target duration", () => {
  const sopV44 = [
    "# Master SOP v4.4 (Universal): Producing YouTube Shorts Ghost Stories for ANY Script",
    "",
    "**Default output:** 9:16 (1080×1920) · 30 fps · 00:40–00:58 · **3–4s Dread Intro (Cold Open)**",
    "",
    "## 5. AI Imagery",
    "==== [V1 Establishing] ====",
    "[STYLE]. Example inside SOP.",
    "====",
    "[00:00.0 - 00:02.0] [IMAGE]",
    "Example shot inside SOP.",
  ].join("\n");
  const { minSeconds, maxSeconds } = planner.extractDurationRequirement(sopV44);
  assert.equal(minSeconds, 40);
  assert.equal(maxSeconds, 58);
  assert.throws(
    () => planner.analyzeMarkdown({ markdown: sopV44, story: "Nhà bốn người, năm đôi dép." }),
    (error) => error.code === "NEEDS_STRUCTURED_STORY" && error.story === "Nhà bốn người, năm đôi dép."
  );
});

test("extracts SOP v4.4 shot budget and per-shot pacing and rejects a 13-second climax shot", () => {
  const sopPacing = [
    "# Master SOP v4.4 (Universal): Ghost Stories",
    "**Default output:** 9:16 · 30 fps · 00:40–00:58",
    "## 5. AI Imagery",
    "Budget 14–20 shots: Intro 1.8–2.0s/shot · Beat 2–3 at 2.0–3.0s/shot · Beat 4 at 2.5–4.5s/shot · Climax at 2.0–3.0s/shot · Ending 2.5–5.0s. For video shots, generate 4–8s clips but trim to only the sharpest 1.8–3.0s.",
  ].join("\n");
  const pacing = planner.extractPacingRequirement(sopPacing, "Phòng 13 có hai cái bóng.");
  assert.equal(pacing.minShots, 14);
  assert.equal(pacing.maxShots, 20);
  assert.equal(pacing.maxShotSeconds, 5);

  // Khi câu chuyện tự yêu cầu số cảnh cụ thể thì không ép minShots/maxShots của SOP
  const override = planner.extractPacingRequirement(sopPacing, "Use exactly 5 scenes.");
  assert.equal(override.minShots, undefined);
  assert.equal(override.maxShots, undefined);
  assert.equal(override.maxShotSeconds, 5);

  const duration = { minSeconds: 40, maxSeconds: 58 };
  const stretched = [
    { title: "Intro", startTime: "00:00.0", endTime: "00:04.0" },
    { title: "Setup", startTime: "00:04.0", endTime: "00:15.0" },
    { title: "Reversal", startTime: "00:15.0", endTime: "00:27.0" },
    { title: "Climax Confrontation", startTime: "00:27.0", endTime: "00:40.0" },
    { title: "Ending", startTime: "00:40.0", endTime: "00:45.0" },
  ];
  const res = planner.validateTimelineDuration(stretched, duration, pacing);
  assert.equal(res.ok, false);
  assert.match(res.reason, /Climax Confrontation \(13s\)/);
  assert.match(res.reason, /tối đa 5 giây\/cảnh/);
});

test("exports and imports a lossless portable prompt pack (.json) across machines", () => {
  const plan = planner.validateDraft(generatedDraft, [], "", {
    generateReferences: true,
    duration: { minSeconds: 4, maxSeconds: 10 },
    pacing: { minShots: 2, maxShots: 4, maxShotSeconds: 5 },
  });
  const pack = planner.exportPack(plan, "Linh nghe thấy tiếng gõ dưới chân cầu thang.");
  const json = JSON.stringify(pack);
  const { plan: restored, originalStory } = planner.importPack(json);

  assert.equal(originalStory, "Linh nghe thấy tiếng gõ dưới chân cầu thang.");
  assert.equal(restored.title, plan.title);
  assert.equal(restored.style, plan.style);
  assert.deepEqual(Array.from(restored.assets, (a) => a.name), Array.from(plan.assets, (a) => a.name));
  assert.deepEqual(planner.buildQueue(restored), planner.buildQueue(plan));

  // Kiểm tra pack có ảnh local: yêu cầu chọn ảnh khớp trên máy thứ 2
  const localPlan = planner.analyzeMarkdown({ markdown: load("story-template.md"), files });
  const localPack = JSON.stringify(planner.exportPack(localPlan));
  assert.throws(() => planner.importPack(localPack, []), /Bộ prompt cần ảnh trên máy.*Linh\.png/);
  const { plan: restoredLocal } = planner.importPack(localPack, files);
  assert.equal(restoredLocal.assets.length, 2);
  assert.equal(restoredLocal.assets[0].file, files[0]);
});
