import { button, element } from "./ui.js";

// Freezes the page behind open sheets; iOS ignores overflow:hidden on body, so pin it in place instead.
let lockedScroll = null;
export function syncScrollLock() {
  const anyOpen = Boolean(document.querySelector("dialog[open]"));
  const style = document.body.style;
  if (anyOpen && lockedScroll === null) {
    lockedScroll = window.scrollY;
    Object.assign(style, { position: "fixed", top: `-${lockedScroll}px`, left: "0", right: "0", width: "100%" });
    document.documentElement.classList.add("scroll-locked");
  } else if (!anyOpen && lockedScroll !== null) {
    const y = lockedScroll;
    lockedScroll = null;
    Object.assign(style, { position: "", top: "", left: "", right: "", width: "" });
    document.documentElement.classList.remove("scroll-locked");
    window.scrollTo(0, y);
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
