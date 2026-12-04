/**
 * 棋盘 / 棋子 / 外围界面主题。
 *
 * 主题只改 CSS token，不改棋盘尺寸、棋子位置或规则；
 * 选择结果保存在本地，联机双方可以各自使用不同主题。
 */

export const DEFAULT_THEME = "classic";

export const THEMES = [
  {
    id: "classic",
    name: "经典暗色",
    desc: "深色棋盘 · 青绿 / 暖橙",
    colors: ["#46d3a6", "#f2a45c", "#18222a"],
  },
  {
    id: "wood",
    name: "木质棋院",
    desc: "木纹棋盘 · 象牙 / 胡桃",
    colors: ["#f0d9ab", "#5c3a24", "#8a5a33"],
  },
  {
    id: "paper",
    name: "纸墨",
    desc: "米白纸面 · 墨蓝 / 朱砂",
    colors: ["#2b4c6f", "#b4432f", "#f7efd9"],
  },
  {
    id: "neon",
    name: "霓虹",
    desc: "深空棋盘 · 青 / 品红",
    colors: ["#2ff5d8", "#ff4fa3", "#07111a"],
  },
  {
    id: "terminal",
    name: "终端日志",
    desc: "近黑 · 等宽字符 · 摸鱼模式",
    colors: ["#7ee787", "#ffa657", "#0a0f15"],
  },
];

const STORAGE_KEY = "danteng.theme.v1";
const THEME_IDS = new Set(THEMES.map((theme) => theme.id));

export function normalizeTheme(id) {
  return THEME_IDS.has(id) ? id : DEFAULT_THEME;
}

export function loadTheme() {
  try {
    const q = new URLSearchParams(location.search).get("theme");
    if (q && THEME_IDS.has(q)) return q;
    return normalizeTheme(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

export function saveTheme(id) {
  try {
    localStorage.setItem(STORAGE_KEY, normalizeTheme(id));
  } catch {
    /* 隐私模式下忽略 */
  }
}

function syncThemePicker(themeId) {
  const root = document.getElementById("themePicker");
  if (!root) return;
  for (const card of root.querySelectorAll("[data-theme-choice]")) {
    const active = card.dataset.themeChoice === themeId;
    card.classList.toggle("active", active);
    card.setAttribute("aria-pressed", String(active));
  }
}

export function applyTheme(id, { persist = false } = {}) {
  const themeId = normalizeTheme(id);
  const root = document.documentElement;
  root.dataset.theme = themeId;
  root.style.colorScheme = themeId === "paper" ? "light" : "dark";
  document.title = themeId === "terminal" ? "build.log — dantengqi" : "蛋疼棋";
  if (persist) saveTheme(themeId);
  syncThemePicker(themeId);
  return themeId;
}

export function registerTheme(theme) {
  if (!theme || !theme.id || !theme.name) return null;
  const id = String(theme.id).replace(/[^a-z0-9_-]/gi, "").toLowerCase();
  if (!id) return null;
  const entry = {
    id,
    name: String(theme.name).slice(0, 24),
    desc: String(theme.desc || "").slice(0, 60),
    colors: Array.isArray(theme.colors) && theme.colors.length === 3 ? theme.colors : ["#46d3a6", "#f2a45c", "#18222a"],
  };
  const i = THEMES.findIndex((t) => t.id === id);
  if (i >= 0) THEMES[i] = entry; else THEMES.push(entry);
  return id;
}

export function initThemePicker() {
  const root = document.getElementById("themePicker");
  if (!root) return;

  root.innerHTML = THEMES.map((theme) => {
    const [a, b, c] = theme.colors;
    return `<button type="button" class="themeCard" data-theme-choice="${theme.id}" aria-pressed="false">
      <span class="themeSwatch" aria-hidden="true"><i style="background:${a}"></i><i style="background:${b}"></i><i style="background:${c}"></i></span>
      <span class="themeCopy"><b>${theme.name}</b><small>${theme.desc}</small></span>
    </button>`;
  }).join("");

  if (!root.dataset.bound) {
    root.dataset.bound = "1";
    root.addEventListener("click", (event) => {
      const card = event.target.closest("[data-theme-choice]");
      if (!card) return;
      applyTheme(card.dataset.themeChoice, { persist: true });
    });
  }

  syncThemePicker(loadTheme());
}
