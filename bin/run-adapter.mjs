#!/usr/bin/env node
// 最小 runner：node bin/run-adapter.mjs <platform> <action> '<params-json>' （仅非 live）
// 拼接 P + prelude + adapters/<platform>/<action>.js，经 stdin 交给 `ego-browser nodejs`，解析最后一行 AUTOPUB_RESULT。
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { homedir } from 'node:os';
import { defaults, readConfig } from '../src/config.mjs';
import { browserLocked } from '../src/storage.mjs';
import { shortTitleFor } from '../src/copy/limits.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const authorized = live => live === true && process.env.AUTOPUB_ALLOW_LIVE === '1';

export function requireLive(live) {
  if (!authorized(live)) throw new Error('live 需要 --live 且 AUTOPUB_ALLOW_LIVE 为 1');
}

export async function runAdapter(platform, action, params = {}, { live = false, timeoutMs = 15 * 60 * 1000 } = {}) {
  const P = { ...params, platform, action };
  P.allowLive = authorized(live);
  if (P.mode === "live" && !P.allowLive) {
    return { ok: false, status: "refused", error: "live mode needs --live and AUTOPUB_ALLOW_LIVE set to 1" };
  }
  if (P.mode === 'live') {
    const home = process.env.AUTOPUB_HOME || path.join(homedir(), '.autopub');
    const nickname = readConfig(home).platforms[platform]?.nickname;
    if (!nickname?.trim()) return { ok: false, status: 'refused', error: '未配置平台昵称，拒绝 live' };
    if (P.expectedNickname !== nickname) return { ok: false, status: 'failed', attempted: false, accountMismatch: true, error: '配置昵称已变化，拒绝发送' };
  }
  const limits = defaults.platforms[platform];
  if (action === 'publish' && limits) {
    P.limits = { titleMax: limits.titleMax, tagsMax: limits.tagsMax, descMax: limits.descMax };
    if (P.aiDeclared !== true) return { ok: false, status: 'failed', error: 'aiDeclared 必须为 true' };
  }
  if (action === 'publish' && limits?.shortTitleMin) {
    const shortTitle = shortTitleFor(P, limits);
    if (!shortTitle) {
      return { ok: false, status: 'failed', error: `请提供 ${limits.shortTitleMin}～${limits.titleMax} 字的 platformExtra.shortTitle` };
    }
    P.platformExtra = { ...P.platformExtra, shortTitle };
  }
  if (process.env.AUTOPUB_RUNNER?.startsWith("fake:")) {
    const { fakeResult } = await import("../src/fake.mjs");
    return fakeResult(P);
  }
  if (process.env.AUTOPUB_RUNNER) throw new Error("Unknown AUTOPUB_RUNNER");
  const file = platform === "_lib" ? path.join(ROOT, "adapters/_lib", `${action}.js`) : path.join(ROOT, "adapters", platform, `${action}.js`);
  const body = await readFile(file, "utf8");
  const prelude = await readFile(path.join(ROOT, "adapters/_lib/prelude.js"), "utf8");
  const spaceName = `autopub ${platform} ${action}${P.jobId ? " " + P.jobId : ""}`;
  const waitMs = platform === 'kuaishou' && action === 'publish' ? Math.max(timeoutMs, 30 * 60 * 1000) : timeoutMs;
  return browserLocked(() => new Promise((resolve) => {
    P.killAt = Date.now() + waitMs;
    const script = `const P = ${JSON.stringify(P)};\nconst SPACE_NAME = ${JSON.stringify(spaceName)};\n${prelude}\n${body}\n`;
    const child = spawn("ego-browser", ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, waitMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, status: "runner_error", error: error.message });
    });
    child.stdin.on("error", () => {}); // early exit (e.g. executable missing); close/error reports the result
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return resolve({ ok: false, status: "runner_error", error: "adapter timeout" });
      // ego-browser nodejs 把 console.log 打到 stderr，两路都找
      const line = (out + "\n" + err).split("\n").reverse().find((l) => l.startsWith("AUTOPUB_RESULT "));
      if (line) {
        try { return resolve({ exitCode: code, ...JSON.parse(line.slice("AUTOPUB_RESULT ".length)) }); } catch {}
      }
      resolve({ ok: false, status: "runner_error", exitCode: code, stdoutTail: out.slice(-2000), stderrTail: err.slice(-2000) });
    });
    child.stdin.end(script);
  }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [platform, action, json = "{}", ...rest] = process.argv.slice(2);
  const params = JSON.parse(json);
  const res = rest.includes('--live') || params?.mode === 'live'
    ? { ok: false, status: 'refused', error: '底层命令行禁止 live，请走核心授权流程' }
    : await runAdapter(platform, action, params).catch(error => ({ok:false, status:'failed', error:error.message}));
  console.log(JSON.stringify(res, null, 1));
  process.exit(res.ok ? 0 : 1);
}
