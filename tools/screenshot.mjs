#!/usr/bin/env node
/**
 * 一键重生成 README / 文档截图（零依赖，走 CDP）。
 *
 * 用法：
 *   node tools/serve.mjs        # 另开一个终端
 *   node tools/screenshot.mjs
 *
 * 输出：
 *   docs/screenshot.png          桌面 · 示例结果
 *   docs/screenshot-diff.png     桌面 · 逐字对比展开
 *   docs/screenshot-mobile.png   移动端 · 示例结果
 *
 * 为什么不直接用 chrome --screenshot：命令行截图无法精确控制「设备宽度 + 2x 像素比」，
 * 移动端媒体查询容易失真。CDP 的 Emulation.setDeviceMetricsOverride 才是准的。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_URL = process.env.PREVIEW_URL || 'http://127.0.0.1:4173/';
const DEBUG_PORT = Number(process.env.CDP_PORT || 9334);

const SHOTS = [
  {
    file: 'docs/screenshot.png',
    url: '?demo=1',
    width: 1440,
    height: 1000,
    scale: 1,
    mobile: false,
    waitFor: () => document.querySelectorAll('.version-card').length === 2,
  },
  {
    file: 'docs/screenshot-diff.png',
    url: '?demo=1&diff=1',
    width: 1440,
    height: 1000,
    scale: 1,
    mobile: false,
    waitFor: () => !document.querySelectorAll('.version-body.diff')[0]?.hidden,
  },
  {
    file: 'docs/screenshot-mobile.png',
    url: '?demo=1',
    width: 390,
    height: 844,
    scale: 2,
    mobile: true,
    waitFor: () => document.querySelectorAll('.version-card').length === 2,
  },
  {
    file: 'docs/screenshot-settings.png',
    url: '?demo=1',
    width: 1440,
    height: 1000,
    scale: 1,
    mobile: false,
    before: "document.querySelector('#btn-settings').click(); return true;",
    waitFor: () => document.querySelector('#settings-dialog')?.open === true,
  },
];

const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

function findChrome() {
  for (const candidate of CANDIDATES) if (existsSync(candidate)) return candidate;
  throw new Error('找不到 Chrome/Edge，请用 CHROME_PATH 环境变量指定');
}

const CHROME_PATH = process.env.CHROME_PATH || findChrome();
/** 可选：CHROME_PROXY=direct:// 时强制直连（例如给线上站点生成截图）。 */
const PROXY_ARGS = process.env.CHROME_PROXY ? [`--proxy-server=${process.env.CHROME_PROXY}`] : [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => resolve(new Cdp(socket)));
      socket.addEventListener('error', () => reject(new Error('CDP 连接失败')));
    });
  }

  send(method, params = {}) {
    const id = (this.nextId += 1);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function waitForDebugger() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (response.ok) return;
    } catch {
      /* 继续等 */
    }
    await sleep(200);
  }
  throw new Error('无头浏览器没有启动');
}

async function capture(cdp, shot) {
  const evaluate = async (expression) => {
    const response = await cdp.send('Runtime.evaluate', {
      expression: `(() => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (response.exceptionDetails) throw new Error('页面脚本抛错');
    return response.result.value;
  };

  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: shot.width,
    height: shot.height,
    deviceScaleFactor: shot.scale,
    mobile: shot.mobile,
  });
  await sleep(500);
  if (shot.before) await evaluate(shot.before);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const ready = await evaluate(`
      const fn = ${shot.waitFor.toString()};
      return document.readyState === 'complete' && fn();
    `);
    if (ready) break;
    await sleep(150);
  }
  await sleep(350);

  const metrics = await evaluate(
    'return { w: window.innerWidth, sw: document.documentElement.scrollWidth }',
  );
  if (metrics.sw > metrics.w + 1) {
    throw new Error(`${shot.file} 横向溢出：视口 ${metrics.w}px，内容 ${metrics.sw}px`);
  }

  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const outPath = path.join(ROOT, shot.file);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, Buffer.from(screenshot.data, 'base64'));
  console.log(`  ${shot.file}  ${shot.width}x${shot.height} @${shot.scale}x`);
}

async function main() {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'fayan-shot-'));
  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--hide-scrollbars',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profileDir}`,
      ...PROXY_ARGS,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdp = null;
  try {
    await waitForDebugger();
    const target = await fetch(
      `http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent('about:blank')}`,
      { method: 'PUT' },
    ).then((response) => response.json());
    cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    console.log('生成截图：');
    for (const shot of SHOTS) {
      await cdp.send('Page.navigate', { url: `${BASE_URL}${shot.url}` });
      await sleep(1200); // 等页面 + 示例渲染
      await capture(cdp, shot);
    }
    console.log('完成。');
  } finally {
    try {
      cdp?.socket?.close();
    } catch {
      /* 忽略 */
    }
    chrome.kill();
    await sleep(300);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((error) => {
  console.error(`截图失败：${error.message}`);
  process.exitCode = 1;
});
