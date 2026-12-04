const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const contentSource = fs.readFileSync(path.join(__dirname, "..", "content.js"), "utf8");

function makeTile({ tileId, mediaId = "", ariaLabel = "", imgSrc = "", promptText = "" }) {
  const attrs = {};
  if (tileId) attrs["data-tile-id"] = tileId;
  if (mediaId) attrs["data-media-id"] = mediaId;
  if (ariaLabel) attrs["aria-label"] = ariaLabel;

  const tile = {
    tagName: "FLOW-GRID-TILE-CONTAINER",
    attrs,
    textContent: promptText,
    parentElement: null,
    getAttribute(name) { return this.attrs[name] ?? null; },
    matches(sel) {
      if (sel.includes("flow-grid-tile-container")) return true;
      if (sel.includes("flow-image-tile")) return false;
      return (sel.includes("[data-tile-id]") && Boolean(this.attrs["data-tile-id"])) ||
        (sel.includes("[data-media-id]") && Boolean(this.attrs["data-media-id"]));
    },
    closest(sel) { return this.matches(sel) ? this : null; },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { width: 400, height: 600, left: 0, top: 0, right: 400, bottom: 600 }; },
  };

  let img = null;
  if (imgSrc) {
    img = {
      tagName: "IMG",
      src: imgSrc,
      currentSrc: imgSrc,
      complete: true,
      naturalWidth: 1024,
      naturalHeight: 1536,
      width: 400,
      height: 600,
      parentElement: tile,
      attrs: { alt: ariaLabel },
      getAttribute(name) { return this.attrs[name] ?? null; },
      matches(sel) { return sel === "img"; },
      closest(sel) { return tile.closest(sel); },
      getBoundingClientRect() { return { width: 400, height: 600, left: 0, top: 0, right: 400, bottom: 600 }; },
    };
  }
  return { tile, img };
}

function loadContent(tilesRef) {
  let listener;
  const context = vm.createContext({
    console: { log() {}, warn() {} },
    URL,
    WeakMap,
    Set,
    Map,
    Date,
    setTimeout: (fn) => { queueMicrotask(fn); return 1; },
    clearTimeout() {},
    location: { href: "https://flow.google.com/project/demo" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    window: {},
    document: {
      body: { innerText: "" },
      addEventListener() {},
      querySelectorAll(sel) {
        if (sel === "img") return tilesRef.map((t) => t.img).filter(Boolean);
        if (sel === "video") return [];
        if (sel.includes("data-tile-id") || sel.includes("flow-grid-tile-container")) {
          return tilesRef.map((t) => t.tile);
        }
        return [];
      },
    },
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
      },
    },
  });
  context.window = context;
  vm.runInContext(contentSource + "\nCONFIG.minGenerateImageMs = 0; CONFIG.settleMs = 0; CONFIG.pollMs = 0;", context, {
    filename: "content.js",
  });
  const call = (msg) => new Promise((resolve) => listener(msg, {}, resolve));
  return { call, context };
}

test("ignores x2 sibling tile that finishes later and uploaded flow-ref tile, returning only the new prompt image", async () => {
  const tiles = [];
  const { call } = loadContent(tiles);
  await call({ type: "RESET_RUN" });

  // Job 1 (V1 Establishing): Flow x2 tạo 2 thẻ t1 (đã xong) và t2 (đang tạo, chưa có data-media-id)
  const v1a = makeTile({
    tileId: "t1",
    mediaId: "m1",
    imgSrc: "https://flow-content.google/v1a.png",
    promptText: "Indie webcomic. Wide shot of dim wooden room from doorway.",
  });
  const v1b = makeTile({
    tileId: "t2",
    mediaId: "",
    imgSrc: "",
    promptText: "Indie webcomic. Wide shot of dim wooden room from doorway.",
  });
  tiles.push(v1a, v1b);

  const res1 = await call({
    type: "WAIT_MEDIA",
    mediaType: "image",
    pauseOnFailure: false,
    prompt: "Indie webcomic. Wide shot of dim wooden room from doorway.",
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.src, "https://flow-content.google/v1a.png");

  // Giữa Job 1 và Job 2: ảnh t2 của Job 1 hoàn thành và nhận data-media-id mới ("m2")
  v1b.tile.attrs["data-media-id"] = "m2";
  v1b.img = makeTile({
    tileId: "t2",
    mediaId: "m2",
    imgSrc: "https://flow-content.google/v1b-x2.png",
    promptText: "Indie webcomic. Wide shot of dim wooden room from doorway.",
  }).img;
  v1b.img.parentElement = v1b.tile;
  v1b.img.closest = (sel) => v1b.tile.closest(sel);

  // Đồng thời ảnh upload flow-ref-abc-1.png cũng xuất hiện trên lưới
  await call({ type: "GET_PROJECT_UPLOAD", step: "consent", uploadedName: "flow-ref-abc-1.png" });
  const uploaded = makeTile({
    tileId: "t3",
    mediaId: "m3",
    ariaLabel: "flow-ref-abc-1.png",
    imgSrc: "https://flow-content.google/uploaded-copy-of-v1.png",
  });
  tiles.push(uploaded);

  // Job 2 (V2 Reverse) xuất hiện với prompt mới
  const v2 = makeTile({
    tileId: "t4",
    mediaId: "m4",
    imgSrc: "https://flow-content.google/v2-reverse.png",
    promptText: "Indie webcomic. Reverse view from opposite wall looking back at entrance.",
  });
  tiles.push(v2);

  const res2 = await call({
    type: "WAIT_MEDIA",
    mediaType: "image",
    pauseOnFailure: false,
    prompt: "Indie webcomic. Reverse view from opposite wall looking back at entrance.",
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.src, "https://flow-content.google/v2-reverse.png");
});
