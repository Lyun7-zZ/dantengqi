import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { createState, validateAction, applyAction } from "../src/rules.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distFile = join(root, "dist", "蛋疼棋.html");

function extractBundledWorkerSource() {
  const html = readFileSync(distFile, "utf8");
  const m = html.match(/Object\.defineProperty\(globalThis,\s*"__DANTENG_WORKER_SRC__",\s*\{\s*configurable:\s*true,\s*get\(\)\s*\{\s*return\s+("(?:\\.|[^"\\])*");/);
  assert.ok(m, "dist/蛋疼棋.html 中未找到 __DANTENG_WORKER_SRC__ 定义");
  return JSON.parse(m[1]);
}

test("打包产物的 AI Worker 源码无撞名且能真实执行搜索任务（防 V_COUNT 类拼包撞名回归）", () => {
  assert.ok(existsSync(distFile), "需先执行 node tools/build-single.mjs");
  const src = extractBundledWorkerSource();

  // 1) 语法编译校验（V_COUNT / H_COUNT 等 const 重复声明在这里会直接抛 SyntaxError）
  const script = new vm.Script(src, { filename: "danteng-bundled-ai-worker.js" });

  // 2) 在 vm 沙箱中真实运行 Worker 的消息处理逻辑
  const posted = [];
  const sandbox = {
    console,
    postMessage: (msg) => posted.push(msg),
  };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  script.runInContext(sandbox);
  assert.equal(typeof sandbox.onmessage, "function", "Worker 脚本执行后必须注册 self.onmessage");

  // 3) 测试困难 / 大师档位在 Worker 内返回合法动作（state 需结构化克隆以便跨 realm 转换 TypedArray）
  for (const [num, level] of [[1, "hard"], [2, "master"], [3, "grandmaster"]]) {
    const st = createState(0, { cols: 12, rows: 12 });
    st.turn = 1 - st.firstPlayer;
    const cloned = structuredClone(st);
    posted.length = 0;
    sandbox.onmessage({ data: { id: num, level, state: cloned, timeMs: 120 } });
    assert.equal(posted.length, 1, `${level} 必须回复一条消息`);
    const reply = posted[0];
    assert.equal(reply.ok, true, `${level} 在 Worker 内计算成功（error=${reply.error || "无"}）`);
    assert.equal(reply.id, num);
    assert.ok(reply.action && typeof reply.action === "object", `${level} 返回了动作对象`);
    assert.equal(validateAction(cloned, reply.action).ok, true, `${level} 返回的动作在规则上合法`);
  }

  // 4) reset 控制消息不抛异常
  assert.doesNotThrow(() => sandbox.onmessage({ data: { type: "reset" } }));
});
