import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

function block(selector) {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `missing ${selector}`);
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === "{") depth++;
    if (css[i] === "}" && --depth === 0) return css.slice(open, i + 1);
  }
  throw new Error(`unclosed ${selector}`);
}

function vars(text) {
  return Object.fromEntries([...text.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]));
}

function lum(hex) {
  const h = hex.slice(1);
  const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const themes = {
  classic: vars(block(":root")),
  wood: vars(block('[data-theme="wood"]')),
  paper: vars(block('[data-theme="paper"]')),
  neon: vars(block('[data-theme="neon"]')),
  terminal: vars(block('[data-theme="terminal"]')),
};

for (const [name, v] of Object.entries(themes)) {
  test(`对比度门禁 ${name}：棋子/墙图形至少 3:1，主按钮文字至少 4.5:1`, () => {
    assert.ok(contrast(v.p0, v["cell-a"]) >= 3, `${name} p0/cell-a ${contrast(v.p0, v["cell-a"])}`);
    assert.ok(contrast(v.p1, v["cell-b"]) >= 3, `${name} p1/cell-b ${contrast(v.p1, v["cell-b"])}`);
    assert.ok(contrast(v.wall, v["board-bg"]) >= 3, `${name} wall/board-bg ${contrast(v.wall, v["board-bg"])}`);
    assert.ok(contrast(v["btn-primary-ink"], v["btn-primary-1"]) >= 4.5, `${name} button ${contrast(v["btn-primary-ink"], v["btn-primary-1"])}`);
  });
}
