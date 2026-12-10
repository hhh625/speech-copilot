/**
 * 模型调用层（OpenAI Chat Completions 兼容协议）。
 *
 * 为什么浏览器直连：本项目刻意不做后端 —— Key 只存在用户本机，
 * 请求直接从浏览器发往模型服务商，不存在「中间人服务器」。
 * 已实测 DeepSeek / OpenAI / 硅基流动 / OpenRouter 均返回 CORS 头，可直连。
 *
 * 这个模块把「不稳定」包在这里：超时、限流重试、JSON 模式降级、错误文案翻译。
 */

export const PROVIDERS = [
  {
    id: 'deepseek',
    label: 'DeepSeek（官方）',
    baseUrl: 'https://api.deepseek.com',
    // 2026-09 起官方模型名为 deepseek-flash（= DeepSeek-V4.1-Flash-1017），另有 deepseek-v4-pro。
    // 旧的 deepseek-chat / deepseek-reasoner 别名已于 2026-07-24 下线。
    model: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    note: '官方 API 里 V4.1-Flash 的模型名是 deepseek-flash（不是 deepseek-v4.1-flash）。已默认关闭思考模式，更快更便宜。',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V4.1-Flash',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    note: '国内直连，注册有免费额度。模型名带 deepseek-ai/ 前缀。',
  },
  {
    id: 'bailian',
    label: '阿里云百炼',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'deepseek-v4.1-flash',
    keyUrl: 'https://bailian.console.aliyun.com/',
    note: '百炼上的模型名是 deepseek-v4.1-flash（带点号），和官方 API 的 deepseek-flash 不是同一个名字。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    note: '需要能访问 OpenAI。模型名随账号权限变化，可点「拉取列表」获取实际可用模型。',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-v4.1-flash-1017',
    keyUrl: 'https://openrouter.ai/keys',
    note: '一个 Key 聚合多家模型，模型名以作者/开头，例如 deepseek/deepseek-v4.1-flash-1017。',
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    model: '',
    keyUrl: '',
    note: '任何 OpenAI 兼容接口，例如本地 Ollama（http://localhost:11434/v1）。',
  },
];

export const PROVIDER_MAP = Object.fromEntries(PROVIDERS.map((item) => [item.id, item]));

export class ApiError extends Error {
  constructor(message, { status = 0, detail = '', retryable = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.retryable = retryable;
  }
}

/** 拼接接口地址：容忍结尾斜杠、容忍用户把 /chat/completions 也粘进去。 */
export function endpoint(baseUrl, path = 'chat/completions') {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  if (!base) throw new ApiError('请先在「设置」里填写 Base URL');
  if (base.endsWith(`/${path}`)) return base;
  return `${base}/${path}`;
}

function mapHttpError(status, serverMessage) {
  const detail = serverMessage || '';
  if (status === 401 || status === 403) {
    return new ApiError('API Key 无效或没有权限，请到「设置」里检查', { status, detail });
  }
  if (status === 402) {
    return new ApiError('账户余额不足或被限流，请到服务商后台充值', { status, detail });
  }
  if (status === 404) {
    return new ApiError('接口地址不对：检查 Base URL（一般以 /v1 结尾）', { status, detail });
  }
  if (status === 429) {
    return new ApiError('请求太频繁，稍等几秒再试', { status, detail, retryable: true });
  }
  if (status >= 500) {
    return new ApiError('模型服务暂时不可用，稍后重试', { status, detail, retryable: true });
  }
  if (status === 400 || status === 422) {
    return new ApiError(`请求被拒绝：${detail || '参数不合法'}`, { status, detail });
  }
  return new ApiError(`请求失败（HTTP ${status}）${detail ? `：${detail}` : ''}`, { status, detail });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 是否是 DeepSeek 官方接口：只有它认识 `thinking` 参数。
 * 自定义 Base URL 指向官方域名时也认，其他兼容网关一律不传，避免 400。
 */
function isDeepSeekEndpoint(settings) {
  return settings?.providerId === 'deepseek' || /deepseek\.com/i.test(String(settings?.baseUrl || ''));
}

function buildPayload({ settings, messages, useJsonMode, useThinking }) {
  const payload = {
    model: settings.model,
    messages,
    temperature: 0.7,
    max_tokens: 2000,
    stream: false,
  };
  if (useJsonMode) payload.response_format = { type: 'json_object' };
  if (useThinking) {
    // V4.1-Flash 默认开启思考模式（effort=high）。改一段话不需要深度推理，
    // 关掉后更快、更便宜，也不会把 max_tokens 吃光导致 JSON 截断。
    payload.thinking = { type: settings.thinkingMode === 'on' ? 'enabled' : 'disabled' };
  }
  return payload;
}

/**
 * 发起一次对话补全。
 * @returns {Promise<{content: string, usage: object|null, reasoningContent: string|null}>}
 */
export async function chatCompletion({
  settings,
  messages,
  jsonMode = true,
  timeoutMs = 120_000,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (!settings?.model) throw new ApiError('请先在「设置」里填写模型名');

  const url = endpoint(settings.baseUrl);

  let attempt = 0;
  let useJsonMode = jsonMode;
  // 只有 DeepSeek 官方接口才传 thinking；别的网关传了可能 400
  let useThinking = settings.thinkingMode !== 'auto' && isDeepSeekEndpoint(settings);
  let lastError = null;

  // 最多 3 次：JSON 模式降级一次 + 思考参数降级一次 + 限流/5xx 重试一次
  while (attempt < 3) {
    attempt += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      const payload = buildPayload({ settings, messages, useJsonMode, useThinking });

      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${settings.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }

      if (!response.ok) {
        const serverMessage =
          data?.error?.message || data?.message || (text ? text.slice(0, 200) : '');
        // 有些兼容接口不认识 response_format / thinking：逐个降级后重试
        if ((response.status === 400 || response.status === 422) && (useJsonMode || useThinking)) {
          if (useJsonMode) useJsonMode = false;
          else useThinking = false;
          continue;
        }
        throw mapHttpError(response.status, serverMessage);
      }

      const message = data?.choices?.[0]?.message;
      const content = message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new ApiError('模型返回了空内容，请重试', { retryable: true });
      }
      return {
        content,
        usage: data?.usage || null,
        reasoningContent: message?.reasoning_content || null,
      };
    } catch (error) {
      lastError = error;
      if (error instanceof ApiError) {
        const canRetry = error.retryable && attempt < 3;
        if (!canRetry) throw error;
        await sleep(1200);
        continue;
      }
      if (error?.name === 'AbortError') {
        if (signal?.aborted) throw error; // 用户主动取消，交给上层处理
        throw new ApiError('请求超时（120 秒）。文本太长或网络太慢，稍后重试', { retryable: false });
      }
      // fetch 抛 TypeError：断网，或被浏览器 CORS 拦截
      throw new ApiError(
        '连不上模型服务：可能是网络问题，或该服务不允许浏览器直连（CORS）。' +
          '可换 DeepSeek / 硅基流动 试试，或在本地用代理。',
        { detail: String(error?.message || error) },
      );
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new ApiError('请求失败，请重试');
}

/**
 * 拉取服务商当前可用的模型列表（GET /models）。
 * 模型名各家不一样、还会随版本变，与其猜，不如让用户直接选。
 */
export async function fetchModels(settings, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  if (!settings?.apiKey) throw new ApiError('还没填 API Key');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint(settings.baseUrl, 'models'), {
      headers: { authorization: `Bearer ${settings.apiKey}` },
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let serverMessage = text;
      try {
        serverMessage = JSON.parse(text)?.error?.message || text;
      } catch {
        /* 保持原文 */
      }
      throw mapHttpError(response.status, String(serverMessage).slice(0, 200));
    }
    const data = await response.json().catch(() => null);
    const ids = Array.isArray(data?.data)
      ? data.data
          .map((item) => item?.id)
          .filter((id) => typeof id === 'string' && id.trim())
      : [];
    return ids.sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error?.name === 'AbortError') throw new ApiError('获取模型列表超时');
    throw new ApiError('获取模型列表失败：网络不通，或被浏览器跨域拦截', {
      detail: String(error?.message || error),
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 设置页的「测试连接」。
 * 优先用轻量的 /models 探测；不支持 /models 的服务（部分自建网关）再用一次极短的补全验证。
 */
export async function testConnection(settings, { fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {}) {
  if (!settings?.apiKey) return { ok: false, message: '还没填 API Key' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint(settings.baseUrl, 'models'), {
      headers: { authorization: `Bearer ${settings.apiKey}` },
      signal: controller.signal,
    });
    if (response.ok) {
      const data = await response.json().catch(() => null);
      const count = Array.isArray(data?.data) ? data.data.length : 0;
      return { ok: true, message: count ? `连接成功，该 Key 可用 ${count} 个模型` : '连接成功' };
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: 'API Key 无效或没有权限' };
    }
    if (response.status === 429) return { ok: false, message: '请求太频繁，稍后再试' };
    // 404/405：部分网关没有 /models，改用一次极小请求验证
    const probe = await chatCompletion({
      settings,
      messages: [{ role: 'user', content: '只回复 ok' }],
      jsonMode: false,
      timeoutMs,
      fetchImpl,
    });
    return probe.content ? { ok: true, message: '连接成功' } : { ok: false, message: '连接异常' };
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, message: '连接超时' };
    return { ok: false, message: error instanceof ApiError ? error.message : String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}
