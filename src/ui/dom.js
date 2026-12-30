/**
 * 轻量 DOM 构建工具（共享层，零外部依赖）。
 * 所有文本默认走 textContent，避免把存档名/棋谱名当 HTML 注入。
 */

export function uiDom(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class" || key === "className") node.className = value;
    else if (key === "id") node.id = value;
    else if (key === "text") node.textContent = String(value);
    else if (key === "html") node.innerHTML = value; // 仅用于内部受控的静态图标/文本
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else if (key === "dataset" && typeof value === "object") {
      for (const [dk, dv] of Object.entries(value)) node.dataset[dk] = String(dv);
    } else if (key.startsWith("on") && typeof value === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node && key !== "list" && key !== "form") {
      try { node[key] = value; } catch { node.setAttribute(key, String(value)); }
    } else {
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function uiClear(node) {
  if (node) while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function uiBtn(label, kind = "ghost", onClick = null, attrs = {}) {
  let cls = kind ? `btn ${kind}` : "btn";
  if (kind && !kind.includes("primary") && !kind.includes("danger")) cls = `btn ${kind}`;
  return uiDom("button", {
    type: "button",
    class: cls,
    ...(onClick ? { onClick } : {}),
    ...attrs,
  }, label);
}

export function uiModeName(mode) {
  const map = {
    local: "本地双人",
    online: "联机对战",
    easy: "人机 · 简单",
    normal: "人机 · 普通",
    hard: "人机 · 困难",
    master: "人机 · 大师",
    grandmaster: "人机 · 宗师",
    grandmasterPlus: "人机 · 宗师+",
    neural: "人机 · AI",
    hell: "人机 · 地狱",
    experiment: "人机 · 实验",
    turn: "回合制",
    async: "同时行动",
  };
  return map[mode] || "对局";
}

export function uiFmtDate(iso) {
  if (!iso) return "";
  const s = String(iso);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[2]}-${m[3]} ${m[4]}` : s.replace("T", " ").slice(5, 16);
}

export function uiReasonLabel(reason, winner) {
  if (winner === "draw") return "平局";
  const map = {
    normal_terminal: "越线获胜",
    resign: "认输结束",
    timeout: "超时判负",
    disconnect: "掉线判负",
    ply_cap: "手数上限",
    manual_stop: "手动结束",
    unfinished: "未结束",
  };
  return map[reason] || reason || "已结束";
}
