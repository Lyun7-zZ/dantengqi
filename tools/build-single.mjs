/**
 * 打包成单文件 HTML：双击即可玩，不需要服务器。
 *
 *   node tools/build-single.mjs
 * → dist/蛋疼棋.html
 *
 * 回合制（app.js）打包成函数作用域；共享 UI 层在 common 作用域，Worker 权重源码按需物化。
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import vm from "node:vm";

const root = fileURLToPath(new URL("..", import.meta.url));
const rd = (p) => readFile(join(root, p), "utf-8");

/** 去掉 import 语句（支持多行）与 export 关键字。 */
function stripModuleSyntax(code) {
  const lines = code.split("\n");
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (skipping) {
      if (/\bfrom\s+["'][^"']+["']/.test(line)) skipping = false;
      continue;
    }
    if (/^import\s/.test(line)) {
      if (!/\bfrom\s+["'][^"']+["']/.test(line)) skipping = true;
      continue;
    }
    if (/^export\s*\{/.test(line)) continue;
    out.push(line.replace(/^export\s+(function|const|let|class|async)/, "$1"));
  }
  return out.join("\n");
}

const TURN = [
  "src/config.js",
  "src/board.js",
  "src/metrics.js",
  "src/path-cache.js",
  "src/path.js",
  "src/rules.js",
  "src/clock.js",
  "src/ai-random.js",
  "src/ai-master.js",
  "src/hell-config.js",
  "src/plus-config.js",
  "src/ai-rl-weights.js",
  "src/ai-rl.js",
  "src/ai.js",
  "src/net/ws-client.js",
  "src/storage.js",
  "src/game-library.js",
  "app.js",
];

async function bundleBody(files) {
  const parts = [];
  for (const f of files) {
    const code = stripModuleSyntax(await rd(f));
    if (code.includes("export ")) throw new Error(`${f} 里还有未处理的 export`);
    parts.push(`/* ===== ${f} ===== */\n${code}`);
  }
  return parts.join("\n");
}

async function bundle(files, fnName) {
  return `function ${fnName}() {\n${await bundleBody(files)}\n}`;
}

const WORKER = [
  "src/config.js",
  "src/board.js",
  "src/metrics.js",
  "src/path-cache.js",
  "src/path.js",
  "src/rules.js",
  "src/ai-random.js",
  "src/ai-master.js",
  "src/hell-config.js",
  "src/plus-config.js",
  "src/ai-neural.js",
  "src/neural-weights.js",
  "src/neural-level.js",
  "src/ai-worker.js",
];

const common = await bundleBody([
  "src/theme.js",
  "src/ui-ext.js",
  "src/ui/dom.js",
  "src/ui/modal.js",
  "src/ui/toast.js",
  "src/ui/account.js",
  "src/ui/components.js",
]);
const turnBundle = await bundle(TURN, "__dantengTurn");
const workerBody = await bundleBody(WORKER);
const workerSource = `(function(){"use strict";\n${workerBody}\n})();`;
// 构建期强制语法校验：多文件拼进同一 Worker 作用域若有 const/let 撞名，打包阶段直接报错拒绝产出
new vm.Script(workerSource, { filename: "danteng-ai-worker.bundle.js" });

// loader.js 顶层有 await import(...)，内联时改成直接调用
let loader = stripModuleSyntax(await rd("loader.js"));
loader = loader.replace(
  /await import\([^)]*\);/,
  "__dantengTurn();",
);
if (!loader.includes("__dantengTurn")) throw new Error("loader 的 import 没被替换");

const bundleCode = `(function () {\n"use strict";\n`
  + `Object.defineProperty(globalThis, "__DANTENG_WORKER_SRC__", { configurable: true, get() { return ${JSON.stringify(workerSource)}; } });\n`
  + `${common}\n\n${turnBundle}\n\n${loader}\n})();`;

// 主页面内联脚本同样做构建期语法校验
new vm.Script(bundleCode, { filename: "danteng-single.bundle.js" });

let html = await rd("index.html");
const css = await rd("styles.css");

html = html.replace(
  /<link rel="stylesheet" href="\.\/styles\.css" \/>/,
  `<style>\n${css}\n</style>`,
);
html = html.replace(
  /<script type="module" src="\.\/loader\.js"><\/script>/,
  `<script>\n${bundleCode}\n</script>`,
);

if (html.includes('src="./loader.js"') || html.includes('href="./styles.css"')) {
  throw new Error("HTML 中的外链没有被替换掉");
}

await mkdir(join(root, "dist"), { recursive: true });
const outFile = join(root, "dist", "蛋疼棋.html");
await writeFile(outFile, html, "utf-8");

console.log(`打包完成：${outFile}（${(html.length / 1024).toFixed(1)} KB）`);
