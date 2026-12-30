/**
 * 账号密码与排行榜服务（仅使用 Node 内置模块，无新增第三方依赖）。
 *
 * 存储：${dataDir}/auth.json（原子写入，权限 0600）
 * - 密码：crypto.scrypt 加盐哈希 + timingSafeEqual 校验，绝不存明文；
 * - 会话：Bearer token（30 天有效，持久化，服务重启不掉登录）；
 * - 排行榜：记录每个账号在各 AI 难度的通关次数（仅统计人类战胜 AI 的胜局，平局/失败不计）。
 *
 * 排名规则：
 * 1) 总榜按综合积分降序：简单×1、普通×2、困难×4、大师×8、宗师×12、宗师+×16、地狱×24；
 * 2) 同分先比高难度（宗师/宗师+/地狱）胜场总数，再比总通关数，再比先达成者；
 * 3) 各难度分榜按该难度通关次数降序，同次数按综合积分、账号名稳定排序。
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const AI_LEVELS = ["easy", "normal", "hard", "master", "grandmaster", "grandmasterPlus", "hell"];
export const LEVEL_LABELS = {
  easy: "简单", normal: "普通", hard: "困难", master: "大师",
  grandmaster: "宗师", grandmasterPlus: "宗师+", hell: "地狱",
};
export const LEVEL_WEIGHTS = {
  easy: 1, normal: 2, hard: 4, master: 8, grandmaster: 12, grandmasterPlus: 16, hell: 24,
};

const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_BODY = 64 * 1024;
const RATE_WINDOW_MS = 60 * 1000;
const AUTH_RATE_MAX = 30;       // 每 IP 每分钟登录/注册尝试上限
const REPORT_RATE_MAX = 30;     // 每 IP 每分钟成绩上报上限
const NAME_RE = /^[A-Za-z0-9_\u4e00-\u9fa5-]{2,16}$/;

function emptyWins() {
  const w = {};
  for (const lv of AI_LEVELS) w[lv] = 0;
  return w;
}

export function scoreOf(wins) {
  let s = 0;
  for (const lv of AI_LEVELS) s += (Number(wins?.[lv]) || 0) * LEVEL_WEIGHTS[lv];
  return s;
}

function highTierWins(wins) {
  return (wins?.grandmaster || 0) + (wins?.grandmasterPlus || 0) + (wins?.hell || 0);
}

function hashPassword(password, saltHex) {
  return scryptSync(String(password), Buffer.from(saltHex, "hex"), 64).toString("hex");
}

function json(res, code, obj) {
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("too-large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createAuthService({ dataDir, log = () => {} } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "auth.json");
  const rate = new Map();

  function load() {
    if (!existsSync(file)) return { users: [], sessions: {} };
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      return {
        users: Array.isArray(raw.users) ? raw.users : [],
        sessions: raw.sessions && typeof raw.sessions === "object" && !Array.isArray(raw.sessions) ? raw.sessions : {},
      };
    } catch {
      return { users: [], sessions: {} };
    }
  }

  let db = load();
  // 合并旧数据可能缺失的字段并清理过期会话
  const now = Date.now();
  for (const k of Object.keys(db.sessions)) {
    if (!db.sessions[k] || db.sessions[k].exp <= now) delete db.sessions[k];
  }
  for (const u of db.users) {
    const base = emptyWins();
    u.wins = { ...base, ...(u.wins || {}) };
    for (const lv of AI_LEVELS) u.wins[lv] = Math.max(0, Number(u.wins[lv]) || 0);
    if (!Array.isArray(u.gameIds)) u.gameIds = [];
    if (typeof u.lastWinAt !== "string") u.lastWinAt = null;
  }

  function save() {
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
    renameSync(tmp, file);
    try { chmodSync(file, 0o600); } catch { /* Windows 下忽略 */ }
  }

  function allow(ip, max, keyPrefix) {
    const t = Date.now();
    const key = `${keyPrefix}:${ip}`;
    const e = rate.get(key) || { start: t, n: 0 };
    if (t - e.start > RATE_WINDOW_MS) { e.start = t; e.n = 0; }
    e.n++;
    rate.set(key, e);
    if (rate.size > 5000) {
      for (const [k, v] of rate) if (t - v.start > RATE_WINDOW_MS) rate.delete(k);
    }
    return e.n <= max;
  }

  function findUserByName(name) {
    const low = String(name || "").trim().toLowerCase();
    return db.users.find((u) => u.nameLower === low) || null;
  }

  function publicUser(u) {
    return {
      name: u.name,
      wins: { ...u.wins },
      score: scoreOf(u.wins),
      totalWins: AI_LEVELS.reduce((s, lv) => s + (u.wins[lv] || 0), 0),
      createdAt: u.createdAt,
    };
  }

  function issueSession(userId) {
    const token = randomBytes(32).toString("hex");
    db.sessions[token] = { userId, exp: Date.now() + SESSION_TTL_MS };
    save();
    return token;
  }

  function userFromReq(req) {
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token || !db.sessions[token]) return { user: null, token };
    const sess = db.sessions[token];
    if (sess.exp <= Date.now()) {
      delete db.sessions[token];
      save();
      return { user: null, token };
    }
    const user = db.users.find((u) => u.id === sess.userId) || null;
    return { user, token };
  }

  function rankOfUser(u) {
    const list = computeBoards().overall;
    const idx = list.findIndex((x) => x.name === u.name);
    return idx >= 0 ? idx + 1 : null;
  }

  function computeBoards() {
    const active = db.users.filter((u) => AI_LEVELS.some((lv) => u.wins[lv] > 0));
    const overallSorted = [...active].sort((a, b) => {
      const sa = scoreOf(a.wins), sb = scoreOf(b.wins);
      if (sb !== sa) return sb - sa;
      const ha = highTierWins(a.wins), hb = highTierWins(b.wins);
      if (hb !== ha) return hb - ha;
      const ta = AI_LEVELS.reduce((s, lv) => s + a.wins[lv], 0);
      const tb = AI_LEVELS.reduce((s, lv) => s + b.wins[lv], 0);
      if (tb !== ta) return tb - ta;
      const da = a.lastWinAt || "9999", dbTime = b.lastWinAt || "9999";
      if (da !== dbTime) return da < dbTime ? -1 : 1;
      return a.name.localeCompare(b.name, "zh-CN");
    });
    const overall = overallSorted.map((u) => ({
      name: u.name,
      score: scoreOf(u.wins),
      totalWins: AI_LEVELS.reduce((s, lv) => s + u.wins[lv], 0),
      wins: { ...u.wins },
    }));

    const byLevel = {};
    for (const lv of AI_LEVELS) {
      byLevel[lv] = active
        .filter((u) => u.wins[lv] > 0)
        .sort((a, b) => (b.wins[lv] - a.wins[lv]) || (scoreOf(b.wins) - scoreOf(a.wins)) || a.name.localeCompare(b.name, "zh-CN"))
        .slice(0, 100)
        .map((u) => ({ name: u.name, count: u.wins[lv], totalWins: AI_LEVELS.reduce((s, k) => s + u.wins[k], 0), score: scoreOf(u.wins) }));
    }
    return { overall: overall.slice(0, 200), byLevel };
  }

  async function handle(req, res) {
    const url = new URL(req.url || "/", "http://x");
    const p = url.pathname;
    if (!p.startsWith("/api/auth/") && p !== "/api/leaderboard" && p !== "/api/leaderboard/report") return false;

    const ip = req.socket.remoteAddress || "unknown";

    if (req.method === "GET" && p === "/api/leaderboard") {
      const boards = computeBoards();
      json(res, 200, {
        ok: true,
        weights: LEVEL_WEIGHTS,
        levels: AI_LEVELS,
        labels: LEVEL_LABELS,
        overall: boards.overall,
        byLevel: boards.byLevel,
        updatedAt: new Date().toISOString(),
      });
      return true;
    }

    if (req.method === "POST" && (p === "/api/auth/register" || p === "/api/auth/login")) {
      if (!allow(ip, AUTH_RATE_MAX, "auth")) {
        json(res, 429, { ok: false, error: "操作太频繁，请稍后再试（rate-limited）" });
        return true;
      }
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { json(res, 400, { ok: false, error: "请求格式错误" }); return true; }
      const name = String(body?.name ?? body?.username ?? "").trim();
      const password = String(body?.password ?? "");
      if (!NAME_RE.test(name)) {
        json(res, 400, { ok: false, error: "账号需为 2–16 位中文、字母、数字、下划线或短横线" });
        return true;
      }
      if (password.length < 6 || password.length > 64) {
        json(res, 400, { ok: false, error: "密码长度需为 6–64 位" });
        return true;
      }

      if (p === "/api/auth/register") {
        if (findUserByName(name)) {
          json(res, 409, { ok: false, error: "该账号名已被注册" });
          return true;
        }
        const salt = randomBytes(16).toString("hex");
        const u = {
          id: "u_" + randomBytes(8).toString("hex"),
          name,
          nameLower: name.toLowerCase(),
          salt,
          hash: hashPassword(password, salt),
          createdAt: new Date().toISOString(),
          lastWinAt: null,
          wins: emptyWins(),
          gameIds: [],
        };
        db.users.push(u);
        const token = issueSession(u.id); // issueSession 内已 save
        log("auth register", name);
        json(res, 201, { ok: true, token, user: publicUser(u) });
        return true;
      }

      // login：统一错误文案，不暴露账号是否存在
      const u = findUserByName(name);
      const salt = u ? u.salt : "00".repeat(16);
      const computed = Buffer.from(hashPassword(password, salt), "hex");
      const expected = u ? Buffer.from(u.hash, "hex") : Buffer.alloc(64);
      const match = computed.length === expected.length && timingSafeEqual(computed, expected);
      if (!u || !match) {
        json(res, 401, { ok: false, error: "账号或密码错误" });
        return true;
      }
      const token = issueSession(u.id);
      log("auth login", u.name);
      json(res, 200, { ok: true, token, user: publicUser(u) });
      return true;
    }

    if (req.method === "POST" && p === "/api/auth/logout") {
      const { token } = userFromReq(req);
      if (token && db.sessions[token]) { delete db.sessions[token]; save(); }
      json(res, 200, { ok: true });
      return true;
    }

    if (req.method === "GET" && p === "/api/auth/me") {
      const { user } = userFromReq(req);
      if (!user) { json(res, 401, { ok: false, error: "登录已过期，请重新登录" }); return true; }
      json(res, 200, { ok: true, user: publicUser(user), rank: rankOfUser(user) });
      return true;
    }

    if (req.method === "POST" && p === "/api/leaderboard/report") {
      if (!allow(ip, REPORT_RATE_MAX, "report")) {
        json(res, 429, { ok: false, error: "上报太频繁，请稍后再试" });
        return true;
      }
      const { user } = userFromReq(req);
      if (!user) { json(res, 401, { ok: false, error: "请先登录账号再记录排行榜成绩" }); return true; }
      let body;
      try { body = JSON.parse(await readBody(req)); } catch { json(res, 400, { ok: false, error: "请求格式错误" }); return true; }

      const level = String(body?.difficulty || "");
      if (!AI_LEVELS.includes(level)) { json(res, 400, { ok: false, error: "未知的 AI 难度" }); return true; }
      const humanSeat = Number(body?.humanSeat);
      const winner = body?.winner;
      if ((humanSeat !== 0 && humanSeat !== 1) || winner !== humanSeat) {
        json(res, 400, { ok: false, error: "只有人类击败 AI 获胜才计入通关次数" });
        return true;
      }
      const plies = Number(body?.plies || 0);
      if (!Number.isInteger(plies) || plies < 1 || plies > 600) {
        json(res, 400, { ok: false, error: "对局手数不合法" });
        return true;
      }
      const gameId = String(body?.gameId || "").slice(0, 80);
      if (!gameId || gameId.length < 6) { json(res, 400, { ok: false, error: "缺少有效的对局编号" }); return true; }
      if (user.gameIds.includes(gameId)) {
        json(res, 200, { ok: true, duplicate: true, user: publicUser(user), rank: rankOfUser(user) });
        return true;
      }

      user.wins[level] = (user.wins[level] || 0) + 1;
      user.lastWinAt = new Date().toISOString();
      user.gameIds.push(gameId);
      if (user.gameIds.length > 300) user.gameIds = user.gameIds.slice(-300);
      save();
      log("leaderboard clear", user.name, level, user.wins[level]);
      json(res, 200, { ok: true, duplicate: false, user: publicUser(user), rank: rankOfUser(user) });
      return true;
    }

    json(res, 405, { ok: false, error: "method not allowed" });
    return true;
  }

  return { handle };
}
