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
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    note: '国内直连，便宜，推荐。deepseek-chat 足够用。',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'deepseek-ai/DeepSeek-V3',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    note: '国内直连，注册有免费额度。',
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    note: '需要能访问 OpenAI。',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat',
    keyUrl: 'https://openrouter.ai/keys',
    note: '一个 Key 聚合多家模型。',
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
 * 发起一次对话补全。
 * @returns {Promise<{content: string, usage: object|null}>}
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
  const body = {
    model: settings.model,
    messages,
    temperature: 0.7,
    max_tokens: 2000,
    stream: false,
  };
  if (jsonMode) body.response_format = { type: 'json_object' };

  let attempt = 0;
  let useJsonMode = jsonMode;
  let lastError = null;

  while (attempt < 2) {
    attempt += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    try {
      const payload = { ...body };
      if (useJsonMode) payload.response_format = { type: 'json_object' };
      else delete payload.response_format;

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
        // 有些兼容接口不认识 response_format：降级去掉 JSON 模式重试一次
        if (useJsonMode && (response.status === 400 || response.status === 422)) {
          useJsonMode = false;
          continue;
        }
        throw mapHttpError(response.status, serverMessage);
      }

      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new ApiError('模型返回了空内容，请重试', { retryable: true });
      }
      return { content, usage: data?.usage || null };
    } catch (error) {
      lastError = error;
      if (error instanceof ApiError) {
        const canRetry = error.retryable && attempt < 2;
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
