/**
 * 本地存储：设置 + 历史记录。
 *
 * 两条底线：
 * 1. 不把 API Key 发到任何地方 —— 只存在用户自己的浏览器里；
 * 2. 「记住 Key」关闭时，Key 只写 sessionStorage，关掉标签页即消失。
 *
 * 所有读写都包了 try/catch：隐私模式、存储写满、浏览器禁用 localStorage 时降级到内存。
 */

import { PROVIDER_MAP } from './api.js';

const SETTINGS_KEY = 'fayan.settings.v1';
const SESSION_KEY = 'fayan.key.session';
const HISTORY_KEY = 'fayan.history.v1';
const HISTORY_LIMIT = 10;
const HISTORY_BYTES_LIMIT = 180_000;

const memoryStore = new Map();

function readRaw(key) {
  try {
    return globalThis.localStorage?.getItem(key) ?? memoryStore.get(key) ?? null;
  } catch {
    return memoryStore.get(key) ?? null;
  }
}

function writeRaw(key, value) {
  try {
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, value);
  } catch {
    /* 忽略：降级到内存 */
  }
  if (value === null) memoryStore.delete(key);
  else memoryStore.set(key, value);
}

export const DEFAULT_SETTINGS = {
  providerId: 'deepseek',
  baseUrl: PROVIDER_MAP.deepseek.baseUrl,
  model: PROVIDER_MAP.deepseek.model,
  apiKey: '',
  rememberKey: true,
  voiceSamples: '',
  // DeepSeek V4.1-Flash 默认开启思考模式；改一段话不需要，默认关掉。
  thinkingMode: 'off',
};

/**
 * 旧模型名迁移。
 * DeepSeek 的 deepseek-chat / deepseek-reasoner 别名已于 2026-07-24 下线，
 * 老用户浏览器里存着旧名字会直接 400，这里静默迁到当前可用的模型。
 */
const LEGACY_MODEL_MAP = {
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-ai/DeepSeek-V3': 'deepseek-ai/DeepSeek-V4.1-Flash',
  'deepseek-ai/DeepSeek-V3.2': 'deepseek-ai/DeepSeek-V4.1-Flash',
  'deepseek/deepseek-chat': 'deepseek/deepseek-v4.1-flash-1017',
  'deepseek/deepseek-reasoner': 'deepseek/deepseek-v4.1-flash-1017',
};

export function loadSettings() {
  let stored = {};
  try {
    stored = JSON.parse(readRaw(SETTINGS_KEY) || '{}') || {};
  } catch {
    stored = {};
  }
  const settings = { ...DEFAULT_SETTINGS, ...stored };

  // Key 单独存放：关闭「记住」时放 sessionStorage
  if (!settings.rememberKey) {
    try {
      settings.apiKey = globalThis.sessionStorage?.getItem(SESSION_KEY) || '';
    } catch {
      settings.apiKey = '';
    }
  }
  if (!PROVIDER_MAP[settings.providerId] && settings.providerId !== 'custom') {
    settings.providerId = 'deepseek';
  }
  if (LEGACY_MODEL_MAP[settings.model]) {
    settings.model = LEGACY_MODEL_MAP[settings.model];
  }
  if (!['off', 'auto', 'on'].includes(settings.thinkingMode)) {
    settings.thinkingMode = 'off';
  }
  return settings;
}

export function saveSettings(settings) {
  const { apiKey, rememberKey, ...rest } = settings;
  // localStorage 里永不存明文 Key（除非用户明确勾选记住）
  writeRaw(SETTINGS_KEY, JSON.stringify({ ...rest, rememberKey }));
  try {
    if (rememberKey && apiKey) {
      globalThis.localStorage?.setItem(SETTINGS_KEY, JSON.stringify({ ...rest, rememberKey, apiKey }));
      globalThis.sessionStorage?.removeItem(SESSION_KEY);
    } else if (apiKey) {
      globalThis.sessionStorage?.setItem(SESSION_KEY, apiKey);
      globalThis.localStorage?.removeItem(SESSION_KEY);
    } else {
      globalThis.localStorage?.removeItem(SESSION_KEY);
      globalThis.sessionStorage?.removeItem(SESSION_KEY);
    }
  } catch {
    /* 忽略存储异常 */
  }
}

export function loadHistory() {
  try {
    const list = JSON.parse(readRaw(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list.filter((item) => item && item.draft) : [];
  } catch {
    return [];
  }
}

/** 追加一条历史，最多保留 10 条；条目太大时按体积淘汰。 */
export function pushHistory(entry) {
  const list = [entry, ...loadHistory()].slice(0, HISTORY_LIMIT);
  let payload = JSON.stringify(list);
  while (payload.length > HISTORY_BYTES_LIMIT && list.length > 1) {
    list.pop();
    payload = JSON.stringify(list);
  }
  writeRaw(HISTORY_KEY, payload);
  return list;
}

export function clearHistory() {
  writeRaw(HISTORY_KEY, null);
}

export function clearLocalData() {
  [SETTINGS_KEY, SESSION_KEY, HISTORY_KEY].forEach((key) => writeRaw(key, null));
  try {
    globalThis.sessionStorage?.removeItem(SESSION_KEY);
  } catch {
    /* 忽略 */
  }
}

export function createHistoryEntry({ draft, scenarioId, toneId, result }) {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    ts: Date.now(),
    draft: String(draft).slice(0, 2000),
    scenarioId,
    toneId,
    result,
  };
}
