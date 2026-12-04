/**
 * UI 扩展接口：主题、棋盘皮肤、棋子皮肤、声音包。
 * 第三方只需调用 window.__dantengUI.register*，不需要改核心代码。
 */

import { THEMES, registerTheme as registerThemeDef, initThemePicker } from "./theme.js";

const boardSkins = new Map();
const pieceSkins = new Map();
const sounds = new Map();
const listeners = new Set();

function emit(type, detail) {
  for (const fn of listeners) {
    try { fn({ type, detail }); } catch { /* 扩展失败不影响游戏 */ }
  }
  document.dispatchEvent(new CustomEvent("danteng:ui", { detail: { type, detail } }));
}

export function onUIChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function registerTheme(theme) {
  const id = registerThemeDef(theme);
  if (id) {
    initThemePicker();
    emit("theme-registered", { id });
  }
  return id;
}

export function registerBoardSkin({ id, name, className = "" } = {}) {
  if (!id) throw new Error("board skin requires id");
  boardSkins.set(id, { id, name: name || id, className });
  emit("board-skin-registered", { id });
  return id;
}

export function registerPieceSkin({ id, name, className = "" } = {}) {
  if (!id) throw new Error("piece skin requires id");
  pieceSkins.set(id, { id, name: name || id, className });
  emit("piece-skin-registered", { id });
  return id;
}

export function registerSound(name, player) {
  if (!name || typeof player !== "function") throw new Error("sound requires name and player");
  sounds.set(name, player);
  emit("sound-registered", { name });
  return name;
}

export function setBoardSkin(id) {
  const skin = boardSkins.get(id);
  if (!skin) return false;
  document.documentElement.dataset.boardSkin = skin.id;
  document.documentElement.classList.remove("board-skin-custom");
  if (skin.className) document.documentElement.classList.add(skin.className);
  try { localStorage.setItem("danteng.boardSkin.v1", skin.id); } catch { /* ignore */ }
  emit("board-skin", { id: skin.id });
  return true;
}

export function setPieceSkin(id) {
  const skin = pieceSkins.get(id);
  if (!skin) return false;
  document.documentElement.dataset.pieceSkin = skin.id;
  try { localStorage.setItem("danteng.pieceSkin.v1", skin.id); } catch { /* ignore */ }
  emit("piece-skin", { id: skin.id });
  return true;
}

export function playSound(name, options = {}) {
  const player = sounds.get(name);
  if (!player) return false;
  try { player(options); } catch { /* 声音失败不影响游戏 */ }
  return true;
}

export function listThemes() { return THEMES.map((t) => ({ ...t })); }
export function listSkins() {
  return { board: [...boardSkins.values()], piece: [...pieceSkins.values()] };
}

export function installUIExtensions() {
  document.documentElement.dataset.boardSkin ||= "classic";
  document.documentElement.dataset.pieceSkin ||= "classic";
  const api = {
    version: "1.0",
    registerTheme,
    registerBoardSkin,
    registerPieceSkin,
    registerSound,
    setBoardSkin,
    setPieceSkin,
    playSound,
    listThemes,
    listSkins,
    onUIChange,
  };
  window.__dantengUI = api;
  return api;
}
