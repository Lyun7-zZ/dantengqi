import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_THEME, THEMES, normalizeTheme } from "../src/theme.js";

test("主题列表包含默认主题且 id 唯一", () => {
  assert.ok(THEMES.length >= 4);
  const ids = THEMES.map((theme) => theme.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(DEFAULT_THEME));
  for (const theme of THEMES) {
    assert.ok(theme.name && theme.desc);
    assert.equal(theme.colors.length, 3);
  }
});

test("非法主题回退到默认主题", () => {
  assert.equal(normalizeTheme("nope"), DEFAULT_THEME);
  assert.equal(normalizeTheme(undefined), DEFAULT_THEME);
  assert.equal(normalizeTheme("wood"), "wood");
});
