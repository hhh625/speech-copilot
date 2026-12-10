import test from 'node:test';
import assert from 'node:assert/strict';

import { endpoint, chatCompletion, testConnection, ApiError } from '../assets/js/api.js';

const settings = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: 'sk-test',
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

test('成功调用：带上 Bearer 头、JSON 模式，返回 content', async () => {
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
  assert.equal(body.model, 'deepseek-chat');
  assert.equal(body.response_format.type, 'json_object');
  assert.equal(body.stream, false);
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
    return jsonResponse({ data: [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }] });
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
