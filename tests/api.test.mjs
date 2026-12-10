import test from 'node:test';
import assert from 'node:assert/strict';

import { endpoint, chatCompletion, testConnection, fetchModels, ApiError } from '../assets/js/api.js';

// 与 app 默认配置一致：DeepSeek 官方 + 关闭思考模式
const settings = {
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: 'sk-test',
  thinkingMode: 'off',
};

const okBody = {
  choices: [{ message: { content: '{"logic_issues":[],"versions":[]}' } }],
  usage: { total_tokens: 12 },
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('endpoint 容忍结尾斜杠，也容忍用户粘了完整路径', () => {
  assert.equal(endpoint('https://api.deepseek.com/'), 'https://api.deepseek.com/chat/completions');
  assert.equal(endpoint('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(
    endpoint('https://api.deepseek.com/chat/completions'),
    'https://api.deepseek.com/chat/completions',
  );
  assert.throws(() => endpoint(''), ApiError);
});

test('成功调用：带上 Bearer 头、JSON 模式，并默认关闭 DeepSeek 思考模式', async () => {
  let captured = null;
  const fetchImpl = async (url, init) => {
    captured = { url, init };
    return jsonResponse(okBody);
  };

  const result = await chatCompletion({
    settings,
    messages: [{ role: 'user', content: '你好' }],
    fetchImpl,
  });

  assert.equal(result.content, okBody.choices[0].message.content);
  assert.match(captured.url, /\/chat\/completions$/);
  assert.equal(captured.init.headers.authorization, 'Bearer sk-test');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.stream, false);
  // V4.1-Flash 默认开思考，改一段话不需要，必须显式关掉
  assert.deepEqual(body.thinking, { type: 'disabled' });
});

test('thinkingMode=auto 时不传 thinking，跟随服务商默认', async () => {
  let body = null;
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body);
    return jsonResponse(okBody);
  };
  await chatCompletion({
    settings: { ...settings, thinkingMode: 'auto' },
    messages: [],
    fetchImpl,
  });
  assert.equal(body.thinking, undefined);
});

test('thinkingMode=on 时显式开启，方便需要深推理的场景', async () => {
  let body = null;
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body);
    return jsonResponse(okBody);
  };
  await chatCompletion({
    settings: { ...settings, thinkingMode: 'on' },
    messages: [],
    fetchImpl,
  });
  assert.deepEqual(body.thinking, { type: 'enabled' });
});

test('非 DeepSeek 网关不传 thinking，避免未知参数 400', async () => {
  let body = null;
  const fetchImpl = async (url, init) => {
    body = JSON.parse(init.body);
    return jsonResponse(okBody);
  };
  await chatCompletion({
    settings: {
      providerId: 'custom',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V4.1-Flash',
      apiKey: 'sk-test',
      thinkingMode: 'off',
    },
    messages: [],
    fetchImpl,
  });
  assert.equal(body.thinking, undefined);
});

test('401 翻译成「Key 无效」，而不是把原始报错甩给用户', async () => {
  const fetchImpl = async () => jsonResponse({ error: { message: 'invalid api key' } }, 401);
  await assert.rejects(
    () => chatCompletion({ settings, messages: [], fetchImpl }),
    (error) => error instanceof ApiError && error.status === 401 && /Key 无效/.test(error.message),
  );
});

test('JSON 模式被 400 拒绝时自动降级重试（兼容不支持 response_format 的网关）', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return jsonResponse({ error: { message: 'response_format is not supported' } }, 400);
    }
    return jsonResponse(okBody);
  };

  const result = await chatCompletion({ settings, messages: [], fetchImpl });

  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].response_format.type, 'json_object');
  assert.equal(bodies[1].response_format, undefined);
  assert.ok(result.content.includes('logic_issues'));
});

test('thinking 参数被拒绝时也会降级：先丢 JSON 模式，再丢 thinking', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length < 3) return jsonResponse({ error: { message: 'unknown field: thinking' } }, 400);
    return jsonResponse(okBody);
  };

  const result = await chatCompletion({ settings, messages: [], fetchImpl });

  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].response_format.type, 'json_object');
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.equal(bodies[1].response_format, undefined);
  assert.deepEqual(bodies[1].thinking, { type: 'disabled' });
  assert.equal(bodies[2].response_format, undefined);
  assert.equal(bodies[2].thinking, undefined);
  assert.ok(result.content);
});

test('断网 / CORS 拦截会给出可操作的提示，而不是 TypeError', async () => {
  const fetchImpl = async () => {
    throw new TypeError('Failed to fetch');
  };
  await assert.rejects(
    () => chatCompletion({ settings, messages: [], fetchImpl }),
    (error) => error instanceof ApiError && /连不上模型服务/.test(error.message) && /CORS/.test(error.message),
  );
});

test('429 限流会重试一次（等待约 1.2s 后成功）', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ error: { message: 'rate limited' } }, 429);
    return jsonResponse(okBody);
  };
  const result = await chatCompletion({ settings, messages: [], fetchImpl });
  assert.equal(calls, 2);
  assert.ok(result.content);
});

test('testConnection：/models 可用时直接判断成功', async () => {
  const fetchImpl = async (url) => {
    assert.match(url, /\/models$/);
    return jsonResponse({ data: [{ id: 'deepseek-flash' }, { id: 'deepseek-v4-pro' }] });
  };
  const result = await testConnection(settings, { fetchImpl });
  assert.equal(result.ok, true);
  assert.match(result.message, /2 个模型/);
});

test('testConnection：401 直接判定 Key 无效', async () => {
  const fetchImpl = async () => jsonResponse({ error: { message: 'unauthorized' } }, 401);
  const result = await testConnection(settings, { fetchImpl });
  assert.equal(result.ok, false);
  assert.match(result.message, /无效/);
});

test('testConnection：没有 /models 的网关会退化为一次极短补全验证', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/models')) return jsonResponse({ error: { message: 'not found' } }, 404);
    return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
  };
  const result = await testConnection(settings, { fetchImpl });
  assert.equal(result.ok, true);
});

test('fetchModels：返回排序后的模型 id 列表', async () => {
  const fetchImpl = async (url) => {
    assert.match(url, /\/models$/);
    return jsonResponse({
      data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }, { id: '' }, {}],
    });
  };
  const ids = await fetchModels(settings, { fetchImpl });
  assert.deepEqual(ids, ['deepseek-flash', 'deepseek-v4-pro']);
});

test('fetchModels：401 给出人话错误', async () => {
  const fetchImpl = async () => jsonResponse({ error: { message: 'unauthorized' } }, 401);
  await assert.rejects(
    () => fetchModels(settings, { fetchImpl }),
    (error) => error instanceof ApiError && /Key 无效/.test(error.message),
  );
});

test('fetchModels：没有 Key 时直接拒绝，不发请求', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return jsonResponse({ data: [] });
  };
  await assert.rejects(
    () => fetchModels({ ...settings, apiKey: '' }, { fetchImpl }),
    (error) => error instanceof ApiError,
  );
  assert.equal(called, false);
});
