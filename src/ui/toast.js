/**
 * 顶部轻提示：显示在顶栏正下方（菜单打开时显示在屏幕顶端空白处），不遮计时、不遮底部按钮。
 */

let timer = null;

function positionToast(el) {
  const home = document.getElementById("homeOverlay");
  if (home && !home.hidden) {
    el.style.top = "auto";
    el.style.bottom = "14px";
    return;
  }
  el.style.bottom = "auto";
  const topbar = document.getElementById("topbar");
  const bottom = topbar ? topbar.getBoundingClientRect().bottom : 0;
  el.style.top = `${Math.round(bottom + 8)}px`;
}

export function uiToast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = String(msg ?? "");
  positionToast(el);
  el.hidden = false;
  el.setAttribute("role", isError ? "alert" : "status");
  el.classList.toggle("error", !!isError);
  el.classList.add("show");
  clearTimeout(timer);
  timer = setTimeout(() => {
    el.classList.remove("show");
    el.hidden = true;
  }, isError ? 2600 : 1800);
}

export function uiToastClear() {
  const el = document.getElementById("toast");
  clearTimeout(timer);
  if (el) {
    el.classList.remove("show");
    el.hidden = true;
    el.textContent = "";
  }
}
