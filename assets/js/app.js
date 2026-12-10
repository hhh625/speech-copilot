/**
 * 发言副驾 · 前端交互
 *
 * 结构说明：
 * - prompt.js / api.js / response.js / diff.js 都是纯模块，方便单测和离线评估；
 * - 这个文件只负责「把状态画到页面上」以及「把用户操作翻译成一次请求」。
 *
 * 安全约束：
 * - 所有模型输出 / 用户输入都通过 textContent 写入 DOM，不拼 innerHTML（只有静态图标用 innerHTML）；
 * - API Key 只进 localStorage/sessionStorage，不出浏览器。
 */

import {
  PROMPT_VERSION,
  MAX_DRAFT_CHARS,
  SCENARIOS,
  TONES,
  SCENARIO_MAP,
  TONE_MAP,
  buildSystemPrompt,
  buildUserPrompt,
  buildConsistencyPrompt,
  CONSISTENCY_SYSTEM_PROMPT,
  JSON_REPAIR_MESSAGE,
} from './prompt.js';
import { extractJson, normalizeResult, normalizeConsistency, ResultParseError } from './response.js';
import { diffChars, diffStats } from './diff.js';
import { PROVIDERS, PROVIDER_MAP, chatCompletion, testConnection, fetchModels, ApiError } from './api.js';
import {
  loadSettings,
  saveSettings,
  loadHistory,
  pushHistory,
  clearHistory,
  clearLocalData,
  createHistoryEntry,
} from './storage.js';
import { DEMO_CASES } from './demo-data.js';

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/** 创建元素：h('div', 'class-name', '文字') */
function h(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

function charLength(text) {
  return Array.from(String(text ?? '')).length;
}

function formatTime(timestamp) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(timestamp));
  } catch {
    return '';
  }
}

const ICONS = {
  alert:
    '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 8.5v5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="16.7" r="1.05" fill="currentColor"/><path d="M12 3.6 21.2 20H2.8L12 3.6Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
};

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */

const STAGES = ['正在拆解观点…', '正在重排逻辑…', '正在挑语气…', '正在做最后自检…'];

const state = {
  settings: loadSettings(),
  scenarioId: 'weibo',
  toneId: 'natural',
  status: 'idle', // idle | loading | done
  controller: null,
  meta: null,
  demoIndex: -1,
  stageTimer: null,
};

const els = {};

function cacheElements() {
  els.draft = $('#draft');
  els.charCount = $('#char-count');
  els.counter = $('.counter');
  els.scenarioChips = $('#scenario-chips');
  els.toneChips = $('#tone-chips');
  els.scenarioHint = $('#scenario-hint');
  els.toneHint = $('#tone-hint');
  els.audience = $('#audience');
  els.voiceSamples = $('#voice-samples');
  els.extra = $('#extra');
  els.runBtn = $('#run-btn');
  els.runBtnText = $('#run-btn-text');
  els.demoBanner = $('#demo-banner');
  els.demoBannerBtn = $('#btn-demo-banner');
  els.demoBannerText = $('#demo-banner-text');

  els.empty = $('#empty-state');
  els.loading = $('#loading');
  els.loadingStage = $('#loading-stage');
  els.error = $('#error-box');
  els.result = $('#result');
  els.resultMeta = $('#result-meta');

  els.settingsDialog = $('#settings-dialog');
  els.settingsForm = $('#settings-form');
  els.provider = $('#provider');
  els.providerNote = $('#provider-note');
  els.providerKeyLink = $('#provider-key-link');
  els.baseUrl = $('#base-url');
  els.model = $('#model');
  els.modelOptions = $('#model-options');
  els.modelHint = $('#model-hint');
  els.fetchModelsBtn = $('#btn-fetch-models');
  els.thinkingMode = $('#thinking-mode');
  els.apiKey = $('#api-key');
  els.rememberKey = $('#remember-key');
  els.testBtn = $('#btn-test');
  els.testResult = $('#test-result');
  els.toggleKeyBtn = $('#btn-toggle-key');
  els.clearDataBtn = $('#btn-clear-data');

  els.historyDialog = $('#history-dialog');
  els.historyList = $('#history-list');
  els.clearHistoryBtn = $('#btn-clear-history');

  els.toast = $('#toast');
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

function init() {
  cacheElements();
  buildProviderOptions();
  renderChips();
  bindEvents();
  updateBanner();
  updateCharCount();
  els.voiceSamples.value = state.settings.voiceSamples || '';
  $('#footer-prompt-version').textContent = `Prompt ${PROMPT_VERSION}`;
  $('#dialog-prompt-version').textContent = `Prompt ${PROMPT_VERSION} · 本地直连`;

  // 便于截图 / 分享：?demo=1 直接载入一个完整示例；?demo=1&diff=1 顺带展开逐字对比
  const params = new URLSearchParams(location.search);
  if (params.get('demo') === '1') {
    loadDemo(0, { silent: true });
    if (params.get('diff') === '1') {
      const firstCard = document.querySelectorAll('.version-card')[0];
      firstCard?.querySelectorAll('.act')[1]?.click();
    }
  }
}

function bindEvents() {
  els.runBtn.addEventListener('click', run);
  els.draft.addEventListener('input', updateCharCount);
  els.draft.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      run();
    }
  });

  $('#btn-settings').addEventListener('click', () => openSettings());
  $('#btn-history').addEventListener('click', openHistory);
  $('#btn-demo').addEventListener('click', () => {
    state.demoIndex += 1;
    loadDemo(state.demoIndex, {});
  });
  $('#btn-demo-empty').addEventListener('click', () => {
    state.demoIndex += 1;
    loadDemo(state.demoIndex, {});
  });
  els.demoBannerBtn.addEventListener('click', () => {
    state.demoIndex += 1;
    loadDemo(state.demoIndex, {});
  });

  bindSettingsEvents();
  bindHistoryEvents();

  // 点遮罩关闭对话框
  [els.settingsDialog, els.historyDialog].forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  });
  $$('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => document.getElementById(btn.dataset.closeDialog)?.close());
  });
}

/* ------------------------------------------------------------------ */
/* 场景 / 语气选择                                                     */
/* ------------------------------------------------------------------ */

function renderChips() {
  renderChipGroup(els.scenarioChips, SCENARIOS, state.scenarioId, (item) => {
    state.scenarioId = item.id;
    renderChips();
  });
  renderChipGroup(els.toneChips, TONES, state.toneId, (item) => {
    state.toneId = item.id;
    renderChips();
  });
  els.scenarioHint.textContent = SCENARIO_MAP[state.scenarioId]?.short || '';
  els.toneHint.textContent = TONE_MAP[state.toneId]?.short || '';
}

function renderChipGroup(container, items, selectedId, onSelect) {
  container.textContent = '';
  items.forEach((item) => {
    const chip = h('button', 'chip', item.label);
    chip.type = 'button';
    chip.setAttribute('role', 'radio');
    chip.setAttribute('aria-checked', String(item.id === selectedId));
    if (item.short) chip.title = item.short;
    chip.addEventListener('click', () => onSelect(item));
    container.append(chip);
  });
}

function updateCharCount() {
  const length = charLength(els.draft.value);
  els.charCount.textContent = String(length);
  els.counter.classList.toggle('is-over', length > MAX_DRAFT_CHARS);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function run() {
  if (state.status === 'loading') return;

  const draft = els.draft.value.trim();
  if (charLength(draft) < 4) {
    showToast('先写几句话吧，哪怕是一句气话', true);
    els.draft.focus();
    return;
  }
  if (!state.settings.apiKey) {
    showToast('还没有配置 API Key', true);
    openSettings({ focus: 'api-key' });
    return;
  }
  if (!state.settings.baseUrl || !state.settings.model) {
    showToast('Base URL 或模型名没填', true);
    openSettings({ focus: 'base-url' });
    return;
  }

  state.controller?.abort();
  const controller = new AbortController();
  state.controller = controller;

  const meta = {
    draft,
    scenarioId: state.scenarioId,
    toneId: state.toneId,
    audience: els.audience.value.trim(),
    extra: els.extra.value.trim(),
    samples: els.voiceSamples.value.trim(),
    isDemo: false,
  };

  setStatus('loading');
  startStages();

  try {
    const result = await requestResult(meta, controller.signal);
    if (controller.signal.aborted) return;
    setStatus('done');
    renderResult(result, meta);
    pushHistory(
      createHistoryEntry({
        draft,
        scenarioId: meta.scenarioId,
        toneId: meta.toneId,
        result,
      }),
    );
    if (window.matchMedia('(max-width: 1080px)').matches) {
      els.result.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setStatus('idle');
    showError(error);
  } finally {
    stopStages();
    if (state.controller === controller) state.controller = null;
  }
}

/**
 * 一次完整的改写请求。
 * 模型偶尔会不按 JSON 回答，这里做一次自动修复重试 —— 这是线上最容易被忽略的稳定性细节。
 */
async function requestResult(meta, signal) {
  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    {
      role: 'user',
      content: buildUserPrompt({
        draft: meta.draft,
        scenarioId: meta.scenarioId,
        toneId: meta.toneId,
        audience: meta.audience,
        extra: meta.extra,
        samples: meta.samples,
      }),
    },
  ];

  let completion = await chatCompletion({ settings: state.settings, messages, jsonMode: true, signal });
  let parsed = extractJson(completion.content);
  if (!parsed) {
    const repairMessages = [
      ...messages,
      { role: 'assistant', content: String(completion.content).slice(0, 2000) },
      { role: 'user', content: JSON_REPAIR_MESSAGE },
    ];
    completion = await chatCompletion({
      settings: state.settings,
      messages: repairMessages,
      jsonMode: true,
      signal,
    });
    parsed = extractJson(completion.content);
  }
  if (!parsed) {
    throw new ResultParseError('模型连续两次没有返回合法 JSON', String(completion.content).slice(0, 500));
  }
  return normalizeResult(parsed);
}

function setStatus(status) {
  state.status = status;
  const loading = status === 'loading';
  els.loading.hidden = !loading;
  els.runBtn.disabled = loading;
  els.runBtnText.textContent = loading ? '正在捋…' : '帮我捋顺';
  if (loading) {
    els.empty.hidden = true;
    els.error.hidden = true;
    els.result.hidden = true;
  }
}

function startStages() {
  let index = 0;
  els.loadingStage.textContent = STAGES[0];
  stopStages();
  state.stageTimer = setInterval(() => {
    index = (index + 1) % STAGES.length;
    els.loadingStage.textContent = STAGES[index];
  }, 1300);
}

function stopStages() {
  if (state.stageTimer) {
    clearInterval(state.stageTimer);
    state.stageTimer = null;
  }
}

/* ------------------------------------------------------------------ */
/* 结果渲染                                                            */
/* ------------------------------------------------------------------ */

function renderResult(result, meta) {
  state.meta = meta;
  els.result.textContent = '';
  els.empty.hidden = true;
  els.error.hidden = true;
  els.result.hidden = false;

  els.result.append(renderLogicCard(result.logicIssues));
  result.versions.forEach((version, index) => {
    els.result.append(renderVersionCard(version, index, meta));
  });
  if (result.riskNote) els.result.append(renderRiskCard(result.riskNote));
  els.result.append(renderResultActions());

  updateMetaBadge(meta);
}

function updateMetaBadge(meta) {
  if (!meta) {
    els.resultMeta.hidden = true;
    return;
  }
  els.resultMeta.hidden = false;
  if (meta.isDemo) {
    els.resultMeta.textContent = '示例 · 非实时模型输出';
    return;
  }
  const scenario = SCENARIO_MAP[meta.scenarioId] || SCENARIO_MAP.custom;
  const tone = TONE_MAP[meta.toneId] || TONE_MAP.natural;
  els.resultMeta.textContent = `${scenario.label} · ${tone.label}`;
}

function renderLogicCard(issues) {
  const card = h('div', 'logic-card');
  const title = h('h3');
  title.innerHTML = ICONS.alert; // 静态图标，安全
  title.append(document.createTextNode('逻辑体检'));
  card.append(title);

  if (!issues || issues.length === 0) {
    card.append(h('p', 'empty-note', '逻辑上没有明显问题，可以只做微调。'));
    return card;
  }
  const list = h('ul');
  issues.forEach((issue) => list.append(h('li', '', issue)));
  card.append(list);
  return card;
}

function renderVersionCard(version, index, meta) {
  const card = h('article', 'version-card');

  const head = h('div', 'version-head');
  const letter = /^[A-Z]/.test(version.label.trim()) ? version.label.trim()[0] : String.fromCharCode(65 + index);
  head.append(h('span', 'version-badge', letter));
  head.append(h('span', 'version-label', version.label));
  head.append(h('span', 'version-count', `${charLength(version.text)} 字`));

  const actions = h('div', 'version-actions');
  const copyBtn = actionButton('复制');
  const diffBtn = actionButton('对比');
  const checkBtn = actionButton('保义自检');
  actions.append(copyBtn, diffBtn, checkBtn);
  head.append(actions);

  const body = h('p', 'version-body', version.text);
  const diffBox = h('div', 'version-body diff');
  diffBox.hidden = true;

  const changes = h('ul', 'version-changes');
  version.changes.forEach((change) => changes.append(h('li', '', change)));

  const consistencyBox = h('div', 'consistency');
  consistencyBox.hidden = true;

  card.append(head, body, diffBox, changes, consistencyBox);

  copyBtn.addEventListener('click', async () => {
    try {
      await copyToClipboard(version.text);
      showToast('已复制，可以直接粘贴出去');
    } catch {
      showToast('复制失败，请手动选中文本', true);
    }
  });

  diffBtn.addEventListener('click', () => {
    const open = diffBtn.getAttribute('aria-pressed') !== 'true';
    diffBtn.setAttribute('aria-pressed', String(open));
    if (open) {
      if (!diffBox.dataset.ready) {
        renderDiff(diffBox, meta?.draft || '', version.text);
        diffBox.dataset.ready = '1';
      }
      diffBox.hidden = false;
      body.hidden = true;
      diffBtn.textContent = '看原文';
    } else {
      diffBox.hidden = true;
      body.hidden = false;
      diffBtn.textContent = '对比';
    }
  });

  checkBtn.addEventListener('click', () => {
    runConsistencyCheck({ version, meta, box: consistencyBox, button: checkBtn });
  });

  return card;
}

function actionButton(text) {
  const btn = h('button', 'act', text);
  btn.type = 'button';
  return btn;
}

function renderDiff(container, before, after) {
  container.textContent = '';
  const ops = diffChars(before, after);
  const stats = diffStats(ops);
  const parts = [];
  if (stats.added) parts.push(`新增 ${stats.added} 字`);
  if (stats.removed) parts.push(`删除 ${stats.removed} 字`);
  const note = parts.length ? `和原稿相比：${parts.join('，')}（红色是删掉的，绿色是新加的）` : '和原稿一致';
  container.append(h('span', 'diff-note', note));

  ops.forEach((op) => {
    if (op.type === 'equal') {
      container.append(document.createTextNode(op.text));
      return;
    }
    const node = document.createElement(op.type === 'insert' ? 'ins' : 'del');
    node.textContent = op.text;
    container.append(node);
  });
}

function renderRiskCard(note) {
  const card = h('div', 'risk-card');
  const icon = h('span');
  icon.innerHTML = ICONS.alert;
  card.append(icon, h('span', '', note));
  return card;
}

function renderResultActions() {
  const row = h('div', 'result-actions');
  const again = h('button', 'ghost', '再来一版');
  again.type = 'button';
  again.addEventListener('click', run);
  row.append(again, h('span', 'tip', '换模型/换语气都值得再试一次；发出去之前，自己再读一遍。'));
  return row;
}

/* ------------------------------------------------------------------ */
/* 保义自检（第二次模型调用）                                           */
/* ------------------------------------------------------------------ */

async function runConsistencyCheck({ version, meta, box, button }) {
  if (state.status === 'loading') return;
  if (!state.settings.apiKey) {
    showToast('保义自检需要调用模型，先在设置里填 Key', true);
    openSettings({ focus: 'api-key' });
    return;
  }
  if (!meta?.draft) {
    showToast('没有原稿，无法自检', true);
    return;
  }

  button.disabled = true;
  box.hidden = false;
  box.className = 'consistency';
  box.textContent = '正在核对有没有改掉你的意思…';

  try {
    const completion = await chatCompletion({
      settings: state.settings,
      messages: [
        { role: 'system', content: CONSISTENCY_SYSTEM_PROMPT },
        {
          role: 'user',
          content: buildConsistencyPrompt({
            draft: meta.draft,
            versionLabel: version.label,
            versionText: version.text,
          }),
        },
      ],
      jsonMode: true,
    });
    const parsed = extractJson(completion.content);
    if (!parsed) throw new ResultParseError('自检结果不是合法 JSON');
    const check = normalizeConsistency(parsed);

    box.textContent = '';
    box.className = `consistency${check.consistent ? '' : ' is-bad'}`;
    box.append(h('strong', '', check.consistent ? '✓ 没有改变你的意思' : '⚠ 可能改掉了你的意思'));
    if (check.issues.length) {
      const list = h('ul');
      check.issues.forEach((issue) => list.append(h('li', '', issue)));
      box.append(list);
    }
    if (check.advice && check.advice !== '无') {
      box.append(h('div', '', `建议：${check.advice}`));
    }
  } catch (error) {
    box.hidden = false;
    box.className = 'consistency is-bad';
    box.textContent = `自检失败：${error?.message || String(error)}`;
  } finally {
    button.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 错误展示                                                            */
/* ------------------------------------------------------------------ */

function showError(error) {
  const box = els.error;
  box.textContent = '';
  els.empty.hidden = true;
  els.loading.hidden = true;
  els.result.hidden = true;
  box.hidden = false;

  const status = error instanceof ApiError ? error.status : 0;
  let title = '没能走通';
  if (error instanceof ResultParseError) title = '模型这次没按格式回答';
  else if (status === 401 || status === 403) title = 'API Key 好像不对';
  else if (status === 429) title = '被限流了，等几秒再试';
  else if (status === 402) title = '账户余额不足';

  box.append(h('h3', '', title));
  box.append(h('p', '', error?.message || String(error)));

  if (error?.detail) {
    box.append(h('p', '', `服务商返回：${String(error.detail).slice(0, 300)}`));
  }

  const actions = h('div', 'error-actions');
  const retry = h('button', '', '重试一次');
  retry.type = 'button';
  retry.addEventListener('click', run);
  const settings = h('button', '', '打开设置');
  settings.type = 'button';
  settings.addEventListener('click', () => openSettings({ focus: 'api-key' }));
  actions.append(retry, settings);
  box.append(actions);
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

function buildProviderOptions() {
  els.provider.textContent = '';
  PROVIDERS.forEach((provider) => {
    const option = document.createElement('option');
    option.value = provider.id;
    option.textContent = provider.label;
    els.provider.append(option);
  });
}

function updateProviderNote(providerId) {
  const provider = PROVIDER_MAP[providerId];
  els.providerNote.textContent = provider?.note || '';
  if (provider?.keyUrl) {
    els.providerKeyLink.href = provider.keyUrl;
    els.providerKeyLink.hidden = false;
  } else {
    els.providerKeyLink.hidden = true;
  }
}

function syncSettingsForm(settings) {
  els.provider.value = settings.providerId;
  els.baseUrl.value = settings.baseUrl;
  els.model.value = settings.model;
  els.thinkingMode.value = settings.thinkingMode || 'off';
  els.apiKey.value = settings.apiKey;
  els.rememberKey.checked = Boolean(settings.rememberKey);
  updateProviderNote(settings.providerId);
}

function openSettings({ focus } = {}) {
  syncSettingsForm(state.settings);
  els.testResult.textContent = '';
  els.testResult.className = 'test-result';
  els.settingsDialog.showModal();
  if (focus) {
    setTimeout(() => document.getElementById(focus)?.focus(), 40);
  }
}

function bindSettingsEvents() {
  els.provider.addEventListener('change', () => {
    const provider = PROVIDER_MAP[els.provider.value];
    updateProviderNote(els.provider.value);
    els.modelHint.textContent = '不知道填什么就点「拉取列表」，从你这个 Key 可用的模型里选。';
    if (provider && provider.id !== 'custom') {
      els.baseUrl.value = provider.baseUrl;
      els.model.value = provider.model;
      // DeepSeek 官方默认开思考，切过来时顺手关掉；其他家没有这个参数
      els.thinkingMode.value = provider.id === 'deepseek' ? 'off' : 'auto';
    }
  });

  els.toggleKeyBtn.addEventListener('click', () => {
    const isPassword = els.apiKey.type === 'password';
    els.apiKey.type = isPassword ? 'text' : 'password';
    els.toggleKeyBtn.textContent = isPassword ? '隐藏' : '显示';
  });

  els.fetchModelsBtn.addEventListener('click', async () => {
    const candidate = {
      ...state.settings,
      providerId: els.provider.value,
      baseUrl: els.baseUrl.value.trim().replace(/\/+$/, ''),
      model: els.model.value.trim(),
      apiKey: els.apiKey.value.trim(),
    };
    if (!candidate.baseUrl) {
      showToast('先填 Base URL', true);
      els.baseUrl.focus();
      return;
    }
    if (!candidate.apiKey) {
      showToast('先填 API Key 才能拉列表', true);
      els.apiKey.focus();
      return;
    }

    els.fetchModelsBtn.disabled = true;
    els.modelHint.textContent = '正在拉取模型列表…';
    try {
      const ids = await fetchModels(candidate);
      els.modelOptions.textContent = '';
      ids.forEach((id) => {
        const option = document.createElement('option');
        option.value = id;
        els.modelOptions.append(option);
      });
      if (ids.length === 0) {
        els.modelHint.textContent = '这个服务没有返回模型列表，请手动填写模型名。';
      } else {
        els.modelHint.textContent = `已获取 ${ids.length} 个模型，点模型输入框右侧下拉选择。`;
        if (!els.model.value) els.model.value = ids[0];
      }
    } catch (error) {
      els.modelHint.textContent = `拉取失败：${error?.message || error}`;
    } finally {
      els.fetchModelsBtn.disabled = false;
    }
  });

  els.testBtn.addEventListener('click', async () => {
    const candidate = {
      ...state.settings,
      providerId: els.provider.value,
      baseUrl: els.baseUrl.value.trim(),
      model: els.model.value.trim(),
      apiKey: els.apiKey.value.trim(),
    };
    els.testResult.textContent = '测试中…';
    els.testResult.className = 'test-result';
    const result = await testConnection(candidate);
    els.testResult.textContent = result.message;
    els.testResult.className = `test-result ${result.ok ? 'ok' : 'bad'}`;
  });

  els.settingsForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const baseUrl = els.baseUrl.value.trim().replace(/\/+$/, '');
    const model = els.model.value.trim();
    const apiKey = els.apiKey.value.trim();

    if (!/^https?:\/\/\S+$/i.test(baseUrl)) {
      showToast('Base URL 要以 http:// 或 https:// 开头', true);
      els.baseUrl.focus();
      return;
    }
    if (!model) {
      showToast('模型名不能为空', true);
      els.model.focus();
      return;
    }

    saveSettings({
      ...state.settings,
      providerId: els.provider.value,
      baseUrl,
      model,
      apiKey,
      rememberKey: els.rememberKey.checked,
      thinkingMode: els.thinkingMode.value,
      voiceSamples: els.voiceSamples.value.trim(),
    });
    state.settings = loadSettings();
    updateBanner();
    els.settingsDialog.close();
    showToast(apiKey ? '设置已保存，可以开始捋了' : '已保存，但还没填 API Key');
  });

  els.clearDataBtn.addEventListener('click', () => {
    if (!window.confirm('会清空本机保存的 API Key、设置和历史记录，确定吗？')) return;
    clearLocalData();
    state.settings = loadSettings();
    syncSettingsForm(state.settings);
    els.voiceSamples.value = '';
    updateBanner();
    renderHistoryList();
    showToast('本机数据已清除');
  });
}

function updateBanner() {
  const hasKey = Boolean(state.settings.apiKey);
  els.demoBanner.hidden = hasKey;
}

/* ------------------------------------------------------------------ */
/* 历史记录                                                            */
/* ------------------------------------------------------------------ */

function openHistory() {
  renderHistoryList();
  els.historyDialog.showModal();
}

function renderHistoryList() {
  const list = loadHistory();
  els.historyList.textContent = '';
  if (list.length === 0) {
    els.historyList.append(h('p', 'history-empty', '还没有记录。成功捋顺一次之后，这里会自动保留最近 10 条。'));
    return;
  }
  list.forEach((entry) => {
    const item = h('button', 'history-item');
    item.type = 'button';
    const meta = h('div', 'history-meta');
    meta.append(h('span', '', formatTime(entry.ts)));
    meta.append(h('span', '', SCENARIO_MAP[entry.scenarioId]?.label || '自定义'));
    meta.append(h('span', '', TONE_MAP[entry.toneId]?.label || '原味'));
    item.append(meta, h('span', 'history-snippet', String(entry.draft).slice(0, 120)));
    item.addEventListener('click', () => restoreHistory(entry));
    els.historyList.append(item);
  });
}

function restoreHistory(entry) {
  try {
    state.scenarioId = SCENARIO_MAP[entry.scenarioId] ? entry.scenarioId : 'custom';
    state.toneId = TONE_MAP[entry.toneId] ? entry.toneId : 'natural';
    els.draft.value = entry.draft;
    renderChips();
    updateCharCount();
    setStatus('done');
    renderResult(entry.result, {
      draft: entry.draft,
      scenarioId: state.scenarioId,
      toneId: state.toneId,
      isDemo: false,
    });
    els.historyDialog.close();
    showToast('已恢复这条记录');
  } catch {
    showToast('这条记录读不出来了', true);
  }
}

function bindHistoryEvents() {
  els.clearHistoryBtn.addEventListener('click', () => {
    if (!window.confirm('清空所有历史记录？')) return;
    clearHistory();
    renderHistoryList();
    showToast('历史记录已清空');
  });
}

/* ------------------------------------------------------------------ */
/* 示例                                                                */
/* ------------------------------------------------------------------ */

function loadDemo(index = 0, { silent = false } = {}) {
  const demo = DEMO_CASES[((index % DEMO_CASES.length) + DEMO_CASES.length) % DEMO_CASES.length];
  state.demoIndex = DEMO_CASES.indexOf(demo);
  state.scenarioId = demo.scenarioId;
  state.toneId = demo.toneId;

  els.draft.value = demo.draft;
  els.audience.value = demo.audience || '';
  els.extra.value = '';
  renderChips();
  updateCharCount();

  let result;
  try {
    result = normalizeResult(demo.result);
  } catch (error) {
    console.error('示例数据格式错误', error);
    return;
  }

  setStatus('done');
  renderResult(result, {
    draft: demo.draft,
    scenarioId: demo.scenarioId,
    toneId: demo.toneId,
    isDemo: true,
  });
  if (!silent) showToast('这是示例结果，不是实时模型输出');
}

/* ------------------------------------------------------------------ */
/* Toast / 剪贴板                                                      */
/* ------------------------------------------------------------------ */

function showToast(message, isError = false) {
  const toast = els.toast;
  toast.textContent = message;
  toast.classList.toggle('is-error', isError);
  toast.hidden = false;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.hidden = true;
  }, 2800);
}

async function copyToClipboard(text) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const temp = document.createElement('textarea');
  temp.value = text;
  temp.setAttribute('readonly', '');
  temp.style.position = 'fixed';
  temp.style.opacity = '0';
  document.body.append(temp);
  temp.select();
  const ok = document.execCommand('copy');
  temp.remove();
  if (!ok) throw new Error('copy failed');
}

init();
