import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "../server/index.js";
import { PROTOCOL_VERSION, RULES_VERSION } from "../server/protocol.js";

const tmpDirs = [];
function makeAuthDir() {
  const d = mkdtempSync(join(tmpdir(), "danteng-auth-test-"));
  tmpDirs.push(d);
  return d;
}

test.after(() => {
  for (const d of tmpDirs) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

async function api(base, path, method = "GET", body = null, token = "") {
  const headers = {};
  if (body !== null) headers["Content-Type"] = "application/json";
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method, headers, body: body !== null ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test("账号注册/登录/me/退出与密码加密存储", async (t) => {
  const authDir = makeAuthDir();
  const srv = await startServer({ port: 0, host: "127.0.0.1", authDir });
  t.after(() => srv.close());
  const base = `http://127.0.0.1:${srv.port}`;
  const password = "SecretPass123";

  // 非法账号与密码
  const bad1 = await api(base, "/api/auth/register", "POST", { name: "a", password });
  assert.equal(bad1.status, 400);
  const bad2 = await api(base, "/api/auth/register", "POST", { name: "玩家甲", password: "123" });
  assert.equal(bad2.status, 400);

  // 正常注册
  const reg = await api(base, "/api/auth/register", "POST", { name: "玩家甲", password });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.ok, true);
  assert.ok(reg.json.token);
  assert.equal(reg.json.user.name, "玩家甲");
  const token = reg.json.token;

  // 明文绝不写入磁盘
  const diskRaw = readFileSync(join(authDir, "auth.json"), "utf8");
  assert.equal(diskRaw.includes(password), false, "auth.json 不应包含密码明文");
  assert.ok(diskRaw.includes("hash") && diskRaw.includes("salt"));

  // 大小写同名拒绝重复注册
  const dup = await api(base, "/api/auth/register", "POST", { name: "玩家甲", password: "anotherPass" });
  assert.equal(dup.status, 409);
  const ascii1 = await api(base, "/api/auth/register", "POST", { name: "Alice", password });
  assert.equal(ascii1.status, 201);
  const ascii2 = await api(base, "/api/auth/register", "POST", { name: "alice", password });
  assert.equal(ascii2.status, 409);

  // 错密码登录 401
  const badLogin = await api(base, "/api/auth/login", "POST", { name: "玩家甲", password: "wrongPass99" });
  assert.equal(badLogin.status, 401);

  // 正确登录 → me → 退出后 me 失效
  const login = await api(base, "/api/auth/login", "POST", { name: "玩家甲", password });
  assert.equal(login.status, 200);
  assert.ok(login.json.token);
  const me = await api(base, "/api/auth/me", "GET", null, login.json.token);
  assert.equal(me.status, 200);
  assert.equal(me.json.user.name, "玩家甲");
  await api(base, "/api/auth/logout", "POST", {}, login.json.token);
  const afterLogout = await api(base, "/api/auth/me", "GET", null, login.json.token);
  assert.equal(afterLogout.status, 401);
  assert.ok(token);
});

test("排行榜统计各难度通关、去重、积分排名与跨服务重启持久化", async (t) => {
  const authDir = makeAuthDir();
  let srv = await startServer({ port: 0, host: "127.0.0.1", authDir });
  let base = `http://127.0.0.1:${srv.port}`;

  const regA = (await api(base, "/api/auth/register", "POST", { name: "玩家甲", password: "pass123456" })).json;
  const regB = (await api(base, "/api/auth/register", "POST", { name: "玩家乙", password: "pass123456" })).json;
  const regC = (await api(base, "/api/auth/register", "POST", { name: "玩家丙", password: "pass123456" })).json;

  // 未登录上报 401
  const noAuth = await api(base, "/api/leaderboard/report", "POST", { gameId: "g_noauth01", difficulty: "easy", winner: 0, humanSeat: 0, plies: 20 });
  assert.equal(noAuth.status, 401);

  // 非人类胜利 / 平局不计入
  const lossReport = await api(base, "/api/leaderboard/report", "POST", { gameId: "g_loss0001", difficulty: "easy", winner: 1, humanSeat: 0, plies: 20 }, regA.token);
  assert.equal(lossReport.status, 400);
  const drawReport = await api(base, "/api/leaderboard/report", "POST", { gameId: "g_draw0001", difficulty: "easy", winner: "draw", humanSeat: 0, plies: 20 }, regA.token);
  assert.equal(drawReport.status, 400);

  // 甲：2 次简单 + 1 次困难 = 2*1 + 4 = 6 分
  await api(base, "/api/leaderboard/report", "POST", { gameId: "g_easy0001", difficulty: "easy", winner: 1, humanSeat: 1, plies: 24 }, regA.token);
  const easy2 = (await api(base, "/api/leaderboard/report", "POST", { gameId: "g_easy0002", difficulty: "easy", winner: 0, humanSeat: 0, plies: 28 }, regA.token)).json;
  assert.equal(easy2.user.wins.easy, 2);
  // 同 gameId 重复上报去重
  const dupRep = (await api(base, "/api/leaderboard/report", "POST", { gameId: "g_easy0002", difficulty: "easy", winner: 0, humanSeat: 0, plies: 28 }, regA.token)).json;
  assert.equal(dupRep.duplicate, true);
  assert.equal(dupRep.user.wins.easy, 2);
  await api(base, "/api/leaderboard/report", "POST", { gameId: "g_hard0001", difficulty: "hard", winner: 0, humanSeat: 0, plies: 35 }, regA.token);

  // 乙：1 次大师 = 8 分（超过甲的 6 分，证明不是单纯堆简单胜场）
  await api(base, "/api/leaderboard/report", "POST", { gameId: "g_mast0001", difficulty: "master", winner: 0, humanSeat: 0, plies: 42 }, regB.token);

  // 丙：8 次简单 = 8 分（与乙同分，高难=0 相同，总通关 8 > 1，所以丙在乙前）
  for (let i = 0; i < 8; i++) {
    await api(base, "/api/leaderboard/report", "POST", { gameId: `g_ceasy00${i}`, difficulty: "easy", winner: 0, humanSeat: 0, plies: 20 + i }, regC.token);
  }

  const lb = (await api(base, "/api/leaderboard")).json;
  assert.equal(lb.ok, true);
  assert.deepEqual(lb.overall.slice(0, 3).map((x) => x.name), ["玩家丙", "玩家乙", "玩家甲"]);
  assert.deepEqual(lb.overall.slice(0, 3).map((x) => x.score), [8, 8, 6]);
  assert.equal(lb.byLevel.master.length, 1);
  assert.equal(lb.byLevel.master[0].name, "玩家乙");
  assert.equal(lb.byLevel.hard.length, 1);
  assert.equal(lb.byLevel.hard[0].count, 1);
  assert.equal(lb.byLevel.easy[0].name, "玩家丙");
  assert.equal(lb.byLevel.easy[0].count, 8);

  // 重启服务：会话与成绩持久化
  await srv.close();
  srv = await startServer({ port: 0, host: "127.0.0.1", authDir });
  t.after(() => srv.close());
  base = `http://127.0.0.1:${srv.port}`;
  const meAfter = await api(base, "/api/auth/me", "GET", null, regB.token);
  assert.equal(meAfter.status, 200);
  assert.equal(meAfter.json.user.wins.master, 1);
  assert.equal(meAfter.json.rank, 2);
});

test("异步房间模式已下线：create mode=async 被拒绝，回合制建房正常", async (t) => {
  const authDir = makeAuthDir();
  const srv = await startServer({ port: 0, host: "127.0.0.1", authDir });
  t.after(() => srv.close());
  const { connect } = await import("../server/testlib/helpers.js");
  const a = await connect(srv.port);
  t.after(() => a.close?.());
  a.send({ t: "hello", version: PROTOCOL_VERSION, rules: RULES_VERSION });
  await a.wait((m) => m.t === "welcome" && !m.room, "hello welcome");
  a.send({ t: "create", mode: "async" });
  const err = await a.wait((m) => m.t === "error", "async rejected");
  assert.equal(err.message, "async-mode-removed");
  a.send({ t: "create", mode: "turn" });
  const ok = await a.wait((m) => m.t === "welcome" && m.room, "turn room created");
  assert.ok(ok.room);
});
