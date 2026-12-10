#!/usr/bin/env node
/**
 * 无依赖冒烟测试：用 Chrome DevTools Protocol 驱动无头浏览器，真的去点页面。
 *
 * 为什么不用 Playwright：这个项目承诺零依赖、无构建，CI 里也不想多装几百 MB。
 * Node 22 自带 fetch 和 WebSocket，加上本机已有的 Chrome/Edge 就够跑完这组检查。
 *
 * 用法：
 *   node tools/serve.mjs            # 另开一个终端
 *   node tools/smoke.mjs            # 默认 http://127.0.0.1:4173/
 *   CHROME_PATH="C:\...\chrome.exe" node tools/smoke.mjs http://127.0.0.1:4173/?demo=1
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BASE_URL = process.argv[2] || 'http://127.0.0.1:4173/';
const DEBUG_PORT = Number(process.env.CDP_PORT || 9333);

const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

function findChrome() {
  for (const candidate of CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('找不到 Chrome/Edge，请用 CHROME_PATH 环境变量指定浏览器路径');
}

const CHROME_PATH = process.env.CHROME_PATH || findChrome();
/** 可选：CHROME_PROXY=direct:// 时强制直连（用于验证线上站点，绕过本机代理）。 */
const PROXY_ARGS = process.env.CHROME_PROXY ? [`--proxy-server=${process.env.CHROME_PROXY}`] : [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 极简 CDP 客户端。 */
class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 0;
    this.pending = new Map();
    this.events = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
        return;
      }
      if (message.method) this.events.push(message);
    });
  }

  static connect(webSocketUrl) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(webSocketUrl);
      socket.addEventListener('open', () => resolve(new CdpClient(socket)));
      socket.addEventListener('error', () => reject(new Error('CDP WebSocket 连接失败')));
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
      if (response.ok) return response.json();
    } catch {
      /* 浏览器还没起来 */
    }
    await sleep(200);
  }
  throw new Error('无头浏览器没有在 20s 内启动');
}

async function main() {
  const profileDir = await mkdtemp(path.join(tmpdir(), 'fayan-smoke-'));
  const chrome = spawn(
    CHROME_PATH,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profileDir}`,
      '--window-size=1440,1000',
      ...PROXY_ARGS,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let client = null;
  const results = [];
  const consoleErrors = [];

  try {
    await waitForDebugger();

    const target = await fetch(
      `http://127.0.0.1:${DEBUG_PORT}/json/new?${encodeURIComponent(BASE_URL)}`,
      { method: 'PUT' },
    ).then((response) => response.json());

    client = await CdpClient.connect(target.webSocketDebuggerUrl);
    await client.send('Runtime.enable');
    await client.send('Page.enable');

    const evaluate = async (expression) => {
      const response = await client.send('Runtime.evaluate', {
        expression: `(() => { ${expression} })()`,
        returnByValue: true,
        awaitPromise: true,
      });
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description || '页面脚本抛错');
      }
      return response.result.value;
    };

    async function check(name, fn) {
      try {
        const detail = await fn();
        results.push({ name, ok: true, detail: detail === undefined ? '' : String(detail) });
      } catch (error) {
        results.push({ name, ok: false, detail: error.message });
      }
    }

    // 等应用初始化 + ?demo=1 的示例渲染完成
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const ready = await evaluate(`
        return document.querySelectorAll('.chip').length > 0
          && document.querySelectorAll('.version-card').length === 2;
      `);
      if (ready) break;
      await sleep(150);
    }
    await sleep(300);

    await check('页面标题正确', async () => {
      const title = await evaluate('return document.title');
      if (!title.includes('发言副驾')) throw new Error(`标题是「${title}」`);
      return title;
    });

    await check('演示模式渲染出 2 个版本卡片', async () => {
      const count = await evaluate('return document.querySelectorAll(".version-card").length');
      if (count !== 2) throw new Error(`期望 2 个，实际 ${count}`);
      return `${count} 个`;
    });

    await check('逻辑体检有 3 条问题', async () => {
      const count = await evaluate('return document.querySelectorAll(".logic-card li").length');
      if (count !== 3) throw new Error(`期望 3 条，实际 ${count}`);
      return `${count} 条`;
    });

    await check('结果徽标标注为示例数据', async () => {
      const text = await evaluate('return document.querySelector("#result-meta").textContent');
      if (!text.includes('示例')) throw new Error(`徽标文案是「${text}」`);
      return text;
    });

    await check('「对比」能打开逐字 diff，且有新增/删除高亮', async () => {
      await evaluate(`
        document.querySelectorAll('.version-card')[0].querySelectorAll('.act')[1].click();
        return true;
      `);
      const state = await evaluate(`
        const diff = document.querySelectorAll('.version-body.diff')[0];
        const card = document.querySelectorAll('.version-card')[0];
        return {
          hidden: diff.hidden,
          ins: diff.querySelectorAll('ins').length,
          del: diff.querySelectorAll('del').length,
          pressed: card.querySelectorAll('.act')[1].getAttribute('aria-pressed'),
        };
      `);
      if (state.hidden) throw new Error('diff 没有显示');
      if (state.ins + state.del === 0) throw new Error('diff 没有高亮任何改动');
      if (state.pressed !== 'true') throw new Error('按钮 aria-pressed 状态不对');
      return `+${state.ins} / -${state.del}`;
    });

    await check('再次点击「对比」能收回 diff', async () => {
      const hidden = await evaluate(`
        document.querySelectorAll('.version-card')[0].querySelectorAll('.act')[1].click();
        return document.querySelectorAll('.version-body.diff')[0].hidden;
      `);
      if (!hidden) throw new Error('diff 没有收起');
      return 'ok';
    });

    await check('设置弹窗能打开，服务商下拉有 6 项', async () => {
      await evaluate('document.querySelector("#btn-settings").click(); return true;');
      const state = await evaluate(`
        const dialog = document.querySelector('#settings-dialog');
        return { open: dialog.open, options: dialog.querySelectorAll('#provider option').length };
      `);
      if (!state.open) throw new Error('设置弹窗没打开');
      if (state.options !== 6) throw new Error(`期望 6 个服务商，实际 ${state.options}`);
      return `${state.options} 项`;
    });

    await check('默认模型为 deepseek-flash，且思考模式默认关闭', async () => {
      const state = await evaluate(`
        return {
          model: document.querySelector('#model').value,
          thinking: document.querySelector('#thinking-mode').value,
          hasFetchButton: Boolean(document.querySelector('#btn-fetch-models')),
          hasDatalist: Boolean(document.querySelector('#model-options')),
        };
      `);
      if (state.model !== 'deepseek-flash') throw new Error(`默认模型是「${state.model}」`);
      if (state.thinking !== 'off') throw new Error(`思考模式默认是「${state.thinking}」`);
      if (!state.hasFetchButton || !state.hasDatalist) throw new Error('缺少「拉取列表」或 datalist');
      return `${state.model} / thinking=${state.thinking}`;
    });

    await check('未填 Key 时「拉取列表」会提示先填 Key', async () => {
      const state = await evaluate(`
        document.querySelector('#btn-fetch-models').click();
        return { toast: document.querySelector('#toast').textContent };
      `);
      if (!state.toast.includes('Key')) throw new Error(`提示文案不对：${state.toast}`);
      return state.toast;
    });

    await check('切换服务商会自动填 Base URL 和模型名', async () => {
      const values = await evaluate(`
        const select = document.querySelector('#provider');
        select.value = 'siliconflow';
        select.dispatchEvent(new Event('change'));
        return {
          baseUrl: document.querySelector('#base-url').value,
          model: document.querySelector('#model').value,
        };
      `);
      if (!values.baseUrl.includes('siliconflow')) throw new Error(`Base URL 没变：${values.baseUrl}`);
      if (!values.model) throw new Error('模型名为空');
      await evaluate('document.querySelector("#settings-dialog").close(); return true;');
      return values.model;
    });

    await check('未填 Key 时点「帮我捋顺」会引导去设置', async () => {
      const state = await evaluate(`
        document.querySelector('#run-btn').click();
        return {
          settingsOpen: document.querySelector('#settings-dialog').open,
          toast: document.querySelector('#toast').textContent,
        };
      `);
      if (!state.settingsOpen) throw new Error('没有打开设置');
      if (!state.toast.includes('Key')) throw new Error(`提示文案不对：${state.toast}`);
      await evaluate('document.querySelector("#settings-dialog").close(); return true;');
      return state.toast;
    });

    await check('「看示例」能切换到下一个案例', async () => {
      const before = await evaluate('return document.querySelector("#draft").value');
      await evaluate('document.querySelector("#btn-demo").click(); return true;');
      await sleep(150);
      const after = await evaluate('return document.querySelector("#draft").value');
      if (before === after) throw new Error('原稿没有变化');
      const cards = await evaluate('return document.querySelectorAll(".version-card").length');
      if (cards !== 2) throw new Error(`切换后版本卡片数为 ${cards}`);
      return 'ok';
    });

    await check('历史弹窗能打开', async () => {
      const state = await evaluate(`
        document.querySelector('#btn-history').click();
        const dialog = document.querySelector('#history-dialog');
        const result = { open: dialog.open, text: dialog.textContent.replace(/\\s+/g, ' ').slice(0, 40) };
        dialog.close();
        return result;
      `);
      if (!state.open) throw new Error('历史弹窗没打开');
      return state.text.trim();
    });

    await check('桌面视口没有横向溢出', async () => {
      const overflow = await evaluate('return document.documentElement.scrollWidth - window.innerWidth');
      if (overflow > 1) throw new Error(`溢出 ${overflow}px`);
      return 'ok';
    });

    await check('移动端 390px 视口没有横向溢出', async () => {
      await client.send('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await sleep(400);
      const overflow = await evaluate('return document.documentElement.scrollWidth - window.innerWidth');
      await client.send('Emulation.clearDeviceMetricsOverride');
      if (overflow > 1) throw new Error(`溢出 ${overflow}px`);
      return 'ok';
    });

    for (const event of client.events) {
      if (event.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(event.params.exceptionDetails?.text || 'unknown exception');
      }
      if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
        consoleErrors.push(event.params.args?.map((arg) => arg.value).join(' ') || 'console.error');
      }
    }
    await check('页面没有脚本异常 / console.error', async () => {
      if (consoleErrors.length) throw new Error(consoleErrors.join(' | '));
      return 'clean';
    });
  } finally {
    try {
      client?.socket?.close();
    } catch {
      /* 忽略 */
    }
    chrome.kill();
    await sleep(300);
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }

  let failed = 0;
  console.log('');
  for (const item of results) {
    if (item.ok) {
      console.log(`  PASS  ${item.name}${item.detail ? `  (${item.detail})` : ''}`);
    } else {
      failed += 1;
      console.log(`  FAIL  ${item.name}`);
      console.log(`        ${item.detail}`);
    }
  }
  console.log(`\n${failed === 0 ? '冒烟测试通过' : `冒烟测试失败：${failed} 项`}\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(`冒烟测试异常：${error.message}`);
  process.exitCode = 1;
});
