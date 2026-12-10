import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractJson,
  normalizeResult,
  normalizeConsistency,
  ResultParseError,
} from '../assets/js/response.js';

test('extractJson 能吃下三种常见输出形态', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('好的，结果如下：{"a":1}\n以上。'), { a: 1 });
  assert.equal(extractJson('完全不是 JSON'), null);
  assert.equal(extractJson(''), null);
  assert.equal(extractJson(null), null);
});

test('normalizeResult 规整字段并补全默认值', () => {
  const result = normalizeResult({
    logic_issues: ['第三句跑题了', '', '结论太绝对'],
    versions: [
      { text: '这是 A 版', changes: ['删了废话'] },
      { label: 'B · 场景版', text: '这是 B 版' },
    ],
    risk_note: '可能被截图',
  });
  assert.deepEqual(result.logicIssues, ['第三句跑题了', '结论太绝对']);
  assert.equal(result.versions.length, 2);
  assert.equal(result.versions[0].label, 'A · 逻辑版');
  assert.equal(result.versions[1].label, 'B · 场景版');
  assert.equal(result.versions[0].text, '这是 A 版');
  assert.equal(result.versions[1].changes.length, 0);
  assert.equal(result.riskNote, '可能被截图');
});

test('normalizeResult 接受 camelCase 写法（不同模型爱用不同命名）', () => {
  const result = normalizeResult({
    logicIssues: ['有点乱'],
    versions: [{ text: '一版', changes: [] }],
    riskNote: '还行',
  });
  assert.deepEqual(result.logicIssues, ['有点乱']);
  assert.equal(result.riskNote, '还行');
  // 只有一个版本时自动补第二个，保证界面结构稳定
  assert.equal(result.versions.length, 2);
});

test('normalizeResult 限制条目数量与长度', () => {
  const result = normalizeResult({
    logic_issues: ['a', 'b', 'c', 'd', 'e'],
    versions: [
      {
        text: 'x'.repeat(9000),
        changes: ['1', '2', '3', '4', '5'],
      },
    ],
    risk_note: 'r'.repeat(300),
  });
  assert.equal(result.logicIssues.length, 3);
  assert.equal(result.versions[0].changes.length, 3);
  assert.ok(result.versions[0].text.length <= 4000);
  assert.ok(result.riskNote.length <= 160);
});

test('没有可用版本时抛 ResultParseError', () => {
  assert.throws(() => normalizeResult({ logic_issues: [] }), ResultParseError);
  assert.throws(() => normalizeResult({ versions: [{ text: '   ' }] }), ResultParseError);
  assert.throws(() => normalizeResult(null), ResultParseError);
});

test('normalizeConsistency 解析自检结论', () => {
  const check = normalizeConsistency({
    consistent: false,
    issues: ['把「有点不满」写成了「强烈反对」'],
    advice: '把程度改回原来的',
  });
  assert.equal(check.consistent, false);
  assert.equal(check.issues.length, 1);
  assert.equal(check.advice, '把程度改回原来的');

  const ok = normalizeConsistency({ consistent: true, issues: [] });
  assert.equal(ok.consistent, true);
  assert.equal(ok.advice, '');
});
