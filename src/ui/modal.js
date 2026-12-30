import { uiToastClear } from "./toast.js";
/**
 * 全局弹窗栈（单一共享遮罩 + 栈式返回 + Esc/Tab/焦点管理）。
 *
 * 设计要点：
 * - 所有 overlay 本身透明，只负责居中摆放面板；背景遮罩只有 #modalBackdrop 一个；
 * - 打开子弹窗时，父弹窗仍在栈里但位于遮罩下方，自动变暗、不可交互；
 *   关闭子弹窗（点取消 / 点右上角 × / 按 Esc）自动露出父弹窗并恢复其交互与焦点；
 * - 所有弹窗 z-index 由栈深度统一分配，代码里再也不写硬编码 z-index；
 * - 外部代码直接改 el.hidden = true 也会被 prune() 自动感知，不会把栈卡死。
 */

const stack = [];
let bound = false;
let syncing = false;
let observerPending = false;

function backdrop() {
  return document.getElementById("modalBackdrop");
}

function visibleEntries() {
  // 清理被外部 hidden 掉的项（保持栈与实际 DOM 一致）
  for (let i = stack.length - 1; i >= 0; i--) {
    const e = stack[i];
    if (!e.el || e.el.hidden) stack.splice(i, 1);
  }
  return stack;
}

function sync() {
  syncing = true;
  const list = visibleEntries();
  const appRoot = document.getElementById("appRoot") || document.querySelector(".app");
  const bd = backdrop();

  list.forEach((entry, i) => {
    const top = i === list.length - 1;
    entry.el.hidden = false;
    entry.el.style.zIndex = String(1000 + i * 10);
    entry.el.inert = !top;
    entry.el.classList.toggle("isTop", top);
    entry.el.setAttribute("aria-hidden", top ? "false" : "true");
    entry.el.setAttribute("role", "dialog");
    entry.el.setAttribute("aria-modal", "true");
  });

  if (bd) {
    bd.hidden = list.length === 0;
    if (list.length) bd.style.zIndex = String(1000 + (list.length - 1) * 10 - 5);
  }
  if (appRoot) {
    appRoot.inert = list.length > 0;
    document.body.classList.toggle("modalOpen", list.length > 0);
  }
  syncing = false;
}

function focusables(root) {
  if (!root) return [];
  return [...root.querySelectorAll(
    'button:not([hidden]):not([disabled]), [href], input:not([hidden]):not([disabled]), select:not([hidden]):not([disabled]), textarea:not([hidden]):not([disabled]), [tabindex]:not([tabindex="-1"])',
  )].filter((el) => el.offsetParent !== null && !el.closest("[hidden]"));
}

function focusTop() {
  const list = visibleEntries();
  const top = list[list.length - 1];
  if (!top || top.opts.autoFocus === false) return;
  const panel = top.el.querySelector(".panel, .modalCard, .resultCard") || top.el;
  const items = focusables(top.el);
  const primary = top.el.querySelector("[data-autofocus]") || top.el.querySelector(".btn.primary") || items[0] || panel;
  if (primary && typeof primary.focus === "function") {
    if (primary === panel && !panel.hasAttribute("tabindex")) panel.setAttribute("tabindex", "-1");
    try { primary.focus({ preventScroll: true }); } catch { primary.focus(); }
  }
}

function resolveEntry(target) {
  visibleEntries();
  const isStr = typeof target === "string";
  for (let i = stack.length - 1; i >= 0; i--) {
    const e = stack[i];
    if (isStr ? e.id === target : e.el === target || (target?.id && e.id === target.id)) return { entry: e, index: i };
  }
  return null;
}

export const uiModal = {
  init() {
    if (bound) return;
    bound = true;

    if (!backdrop()) {
      const bd = document.createElement("div");
      bd.id = "modalBackdrop";
      bd.hidden = true;
      document.body.prepend(bd);
    }
    backdrop().addEventListener("click", () => {
      const list = visibleEntries();
      const top = list[list.length - 1];
      if (top && top.opts.closable !== false) uiModal.close(top.el, "backdrop");
    });

    // 外部代码（旧逻辑、插件、测试脚本）直接设置 hidden 时，自动同步栈、遮罩和 inert。
    if (typeof MutationObserver !== "undefined") {
      new MutationObserver((records) => {
        if (syncing || observerPending) return;
        if (!records.some((r) => r.target.id && r.target.id !== "modalBackdrop")) return;
        observerPending = true;
        queueMicrotask(() => {
          observerPending = false;
          sync();
        });
      }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"] });
    }

    // 捕获阶段优先处理 Esc / Tab，避免与对局快捷键互相打架
    window.addEventListener("keydown", (e) => {
      const list = visibleEntries();
      const top = list[list.length - 1];
      if (!top) return;

      if (e.key === "Escape") {
        if (typeof top.opts.onEscape === "function") {
          const handled = top.opts.onEscape(e);
          if (handled !== false) {
            e.preventDefault();
            e.stopImmediatePropagation();
          }
          return;
        }
        if (top.opts.closable !== false) {
          e.preventDefault();
          e.stopImmediatePropagation();
          uiModal.close(top.el, "escape");
        }
        return;
      }

      if (e.key === "Tab") {
        const items = focusables(top.el);
        if (!items.length) { e.preventDefault(); e.stopImmediatePropagation(); return; }
        const first = items[0], last = items[items.length - 1];
        const active = document.activeElement;
        if (!top.el.contains(active)) {
          e.preventDefault(); e.stopImmediatePropagation(); first.focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault(); e.stopImmediatePropagation(); last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault(); e.stopImmediatePropagation(); first.focus();
        }
      }
    }, true);
  },

  /**
   * 打开弹窗。
   * opts: { id, closable=true, onEscape, onClose, autoFocus=true, trigger }
   */
  open(elOrId, opts = {}) {
    uiModal.init();
    const el = typeof elOrId === "string" ? document.getElementById(elOrId) : elOrId;
    if (!el) return null;
    const id = opts.id || el.id || `modal-${Date.now()}`;

    visibleEntries();
    const existingIdx = stack.findIndex((e) => e.id === id || e.el === el);
    if (existingIdx >= 0) {
      const [existing] = stack.splice(existingIdx, 1);
      existing.opts = { ...existing.opts, ...opts, trigger: existing.opts.trigger };
      stack.push(existing);
    } else {
      stack.push({
        id,
        el,
        opts: { closable: true, autoFocus: true, ...opts },
        trigger: opts.trigger || document.activeElement,
      });
    }
    uiToastClear();
    el.hidden = false;
    el.classList.add("isModal");
    sync();
    focusTop();
    return el;
  },

  close(target, reason = "close") {
    const found = resolveEntry(target);
    if (!found) {
      if (target && typeof target !== "string" && target.nodeType === 1) target.hidden = true;
      sync();
      return false;
    }
    // 关闭指定弹窗时，它上面的弹窗也一并收起，避免悬空子弹窗
    const removed = stack.splice(found.index);
    let restoreFocus = null;
    for (const item of removed) {
      item.el.hidden = true;
      item.el.inert = false;
      item.el.style.zIndex = "";
      item.el.removeAttribute("aria-hidden");
      item.el.classList.remove("isTop");
      if (!restoreFocus) restoreFocus = item.trigger;
      if (typeof item.opts.onClose === "function") {
        try { item.opts.onClose(reason); } catch (err) { console.error("[modal onClose]", err); }
      }
    }
    sync();
    if (restoreFocus && restoreFocus.isConnected && !restoreFocus.closest("[hidden]") && !restoreFocus.closest(".inert")) {
      try { restoreFocus.focus({ preventScroll: true }); } catch { /* ignore */ }
    } else {
      focusTop();
    }
    return true;
  },

  closeById(id, reason = "close") {
    return uiModal.close(id, reason);
  },

  closeTop(reason = "close") {
    const list = visibleEntries();
    if (!list.length) return false;
    return uiModal.close(list[list.length - 1].el, reason);
  },

  closeAll(reason = "closeAll") {
    const list = [...visibleEntries()];
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      item.el.hidden = true;
      item.el.inert = false;
      item.el.style.zIndex = "";
      item.el.removeAttribute("aria-hidden");
      item.el.classList.remove("isTop");
    }
    stack.length = 0;
    sync();
    for (const item of list) {
      if (typeof item.opts.onClose === "function") {
        try { item.opts.onClose(reason); } catch (err) { console.error("[modal onClose]", err); }
      }
    }
  },

  isOpen(idOrEl) {
    return resolveEntry(idOrEl) !== null;
  },

  anyOpen() {
    return visibleEntries().length > 0;
  },

  topId() {
    const list = visibleEntries();
    return list.length ? list[list.length - 1].id : null;
  },

  ids() {
    return visibleEntries().map((e) => e.id);
  },
};
