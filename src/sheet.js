import { button, element } from "./ui.js";

// Freezes the page behind open sheets with overflow:hidden (see .scroll-locked in style.css).
// Pinning the body with position:fixed made iOS home-screen apps jump under the status bar.
let lockedScroll = null;
export function syncScrollLock() {
  const anyOpen = Boolean(document.querySelector("dialog[open]"));
  if (anyOpen && lockedScroll === null) {
    lockedScroll = window.scrollY;
    document.documentElement.classList.add("scroll-locked");
  } else if (!anyOpen && lockedScroll !== null) {
    const y = lockedScroll;
    lockedScroll = null;
    document.documentElement.classList.remove("scroll-locked");
    if (window.scrollY !== y) window.scrollTo(0, y);
  }
}

// Bottom sheet built on <dialog>. Persistent sheets stay in the DOM so their content keeps its state.
export function createSheet(title, { persistent = false, page = false, onClose } = {}) {
  const heading = element("h2", {}, title);
  const body = element("div", { className: "sheet-body" });
  const dialog = element("dialog", { className: page ? "sheet page" : "sheet", "aria-label": title },
    element("div", { className: "sheet-head" }, heading,
      element("button", { type: "button", className: "icon-button", "aria-label": "Close", onClick: () => close() }, "✕")),
    body);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) close(); });
  dialog.addEventListener("close", () => {
    onClose?.();
    if (!persistent) dialog.remove();
    syncScrollLock();
  });
  document.body.append(dialog);
  function open() {
    if (!dialog.open) dialog.showModal();
    syncScrollLock();
  }
  function close() {
    if (dialog.open) dialog.close();
  }
  return { dialog, body, heading, open, close };
}

export function openSheet(title, ...content) {
  const sheet = createSheet(title);
  sheet.body.append(...content.flat().filter(Boolean));
  sheet.open();
  return sheet;
}

export function confirmSheet(title, message, confirmLabel, { danger = false } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const sheet = createSheet(title, { onClose: () => resolve(answer) });
    sheet.body.append(element("p", { className: "muted" }, message),
      element("div", { className: "controls stretch" },
        button("Cancel", () => sheet.close(), "button secondary"),
        button(confirmLabel, () => { answer = true; sheet.close(); }, danger ? "button danger" : "button")));
    sheet.open();
  });
}
