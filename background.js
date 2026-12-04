// ============================================================
//  h2dev_flow — background service worker
//  Dùng chrome.debugger để GÕ CHỮ THẬT vào ô prompt (Slate),
//  Slate chỉ nhận sự kiện thật nên phải đi đường này.
// ============================================================

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((e) => console.warn("[h2dev_flow] setPanelBehavior:", e));
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let attachedTab = null;

// Nếu người dùng bấm Hủy thanh vàng -> debugger tự tách -> reset trạng thái
chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId === attachedTab) {
    console.warn("[h2dev_flow] debugger bị tách khỏi tab", source.tabId);
    attachedTab = null;
  }
});

function sendCmd(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (res) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(res);
    });
  });
}

async function ensureAttached(tabId) {
  if (attachedTab === tabId) return;
  if (attachedTab !== null) {
    try {
      await chrome.debugger.detach({ tabId: attachedTab });
    } catch (_) {}
    attachedTab = null;
  }
  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, "1.3", () => {
      if (chrome.runtime.lastError) {
        const msg = chrome.runtime.lastError.message || "";
        // Nếu service worker vừa restart mà debugger của chính extension vẫn đang gắn
        if (/already attached/i.test(msg)) {
          chrome.debugger.detach({ tabId }, () => {
            if (chrome.runtime.lastError) {
              reject(new Error(msg));
            } else {
              chrome.debugger.attach({ tabId }, "1.3", () => {
                if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
                else resolve();
              });
            }
          });
          return;
        }
        reject(new Error(msg));
      } else {
        resolve();
      }
    });
  });
  attachedTab = tabId;
}

async function detach() {
  if (attachedTab !== null) {
    try {
      await chrome.debugger.detach({ tabId: attachedTab });
    } catch (_) {}
    attachedTab = null;
  }
}

// Gõ prompt + Enter bằng input THẬT qua CDP
async function debugTypeAndSubmit(tabId, x, y, prompt) {
  await ensureAttached(tabId);

  // 1) click vào ô để đặt con trỏ (focus thật)
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", clickCount: 1,
  });
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", clickCount: 1,
  });
  await wait(180);

  // 2) chọn hết (Ctrl+A) để xoá nội dung cũ nếu có
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyDown", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
  await wait(60);

  // 3) GÕ CHỮ THẬT — Slate nhận chuẩn 100%
  await sendCmd(tabId, "Input.insertText", { text: prompt });
  await wait(250);

  // 4) Enter để gửi (key thật)
  await debugEnter(tabId);
}

async function debugEnter(tabId) {
  await ensureAttached(tabId);
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "Enter", code: "Enter",
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp", key: "Enter", code: "Enter",
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
}

// Click chuột THẬT tại toạ độ (x, y) qua CDP (Radix/React popover cần click thật)
async function debugClick(tabId, x, y) {
  await ensureAttached(tabId);
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mouseMoved", x, y,
  });
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", clickCount: 1,
  });
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", clickCount: 1,
  });
}

// Gõ chữ thật vào 1 ô (VD: ô tìm kiếm thư viện), KHÔNG nhấn Enter
async function debugType(tabId, x, y, text) {
  await ensureAttached(tabId);
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mousePressed", x, y, button: "left", clickCount: 1,
  });
  await sendCmd(tabId, "Input.dispatchMouseEvent", {
    type: "mouseReleased", x, y, button: "left", clickCount: 1,
  });
  await wait(150);
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyDown", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp", modifiers: 2, key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
  });
  await wait(60);
  await sendCmd(tabId, "Input.insertText", { text });
}

// Bấm phím Escape thật qua CDP để đóng menu/popover
async function debugEscape(tabId) {
  await ensureAttached(tabId);
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "rawKeyDown", key: "Escape", code: "Escape",
    windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
  });
  await sendCmd(tabId, "Input.dispatchKeyEvent", {
    type: "keyUp", key: "Escape", code: "Escape",
    windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27,
  });
}

// Điền các ảnh đã chọn trong side panel vào đúng ô upload mà Flow mở.
async function debugUpload(tabId, x, y, files) {
  const url = new URL((await chrome.tabs.get(tabId)).url);
  if (url.protocol !== "https:" ||
      !(url.hostname === "flow.google.com" ||
        (url.hostname === "labs.google" && /\/tools\/flow(?:\/|$)/.test(url.pathname)))) {
    throw new Error("Tab hiện tại không phải Google Flow");
  }
  if (!Array.isArray(files) || files.length === 0 ||
      files.some(({ name, dataUrl }) => typeof name !== "string" || !name ||
        typeof dataUrl !== "string" || !/^data:image\/(?:jpeg|png|webp|gif|bmp);base64,/i.test(dataUrl))) {
    throw new Error("Ảnh tải lên không hợp lệ");
  }

  await ensureAttached(tabId);
  let receiveChooser;
  const chooser = new Promise((resolve) => { receiveChooser = resolve; });
  const onEvent = (source, method, params) => {
    if (source.tabId === tabId && method === "Page.fileChooserOpened") receiveChooser(params);
  };
  chrome.debugger.onEvent.addListener(onEvent);
  let timeout;
  let objectId;
  try {
    await sendCmd(tabId, "Page.enable");
    await sendCmd(tabId, "Page.setInterceptFileChooserDialog", { enabled: true });
    timeout = setTimeout(() => receiveChooser(null), 6000);
    const [input] = await Promise.all([chooser, debugClick(tabId, x, y)]);
    if (!input?.backendNodeId) throw new Error("Flow chưa mở ô chọn ảnh tải lên");
    if (files.length > 1 && input.mode === "selectSingle") {
      throw new Error("Ô chọn ảnh của Flow chỉ nhận một tệp");
    }

    const node = await sendCmd(tabId, "DOM.resolveNode", { backendNodeId: input.backendNodeId });
    objectId = node.object.objectId;
    const result = await sendCmd(tabId, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: function fillFlowUpload(images) {
        if (!(this instanceof HTMLInputElement) || this.type !== "file") return false;
        const transfer = new DataTransfer();
        for (const { name, dataUrl } of images) {
          const comma = dataUrl.indexOf(",");
          const mimeType = dataUrl.slice(5, comma).split(";")[0];
          const bytes = Uint8Array.from(atob(dataUrl.slice(comma + 1)), (char) => char.charCodeAt(0));
          transfer.items.add(new File([bytes], name, { type: mimeType }));
        }
        this.files = transfer.files;
        this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }.toString(),
      arguments: [{ value: files }],
      returnByValue: true,
    });
    if (result.exceptionDetails || result.result?.value !== true) {
      throw new Error("Flow không nhận tệp ảnh được chọn");
    }
  } finally {
    clearTimeout(timeout);
    chrome.debugger.onEvent.removeListener(onEvent);
    await sendCmd(tabId, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    if (objectId) await sendCmd(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "DEBUG_SUBMIT") {
    debugTypeAndSubmit(msg.tabId, msg.x, msg.y, msg.prompt)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_ENTER") {
    debugEnter(msg.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_CLICK") {
    debugClick(msg.tabId, msg.x, msg.y)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_TYPE") {
    debugType(msg.tabId, msg.x, msg.y, msg.text)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_ESCAPE") {
    debugEscape(msg.tabId)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_UPLOAD") {
    debugUpload(msg.tabId, msg.x, msg.y, msg.files)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type === "DEBUG_DETACH") {
    detach().then(() => sendResponse({ ok: true }));
    return true;
  }
});
