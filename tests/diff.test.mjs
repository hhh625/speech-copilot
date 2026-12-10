import test from 'node:test';
import assert from 'node:assert/strict';

import { diffChars, diffStats } from '../assets/js/diff.js';

function rebuild(ops) {
  const before = ops.filter((op) => op.type !== 'insert').map((op) => op.text).join('');
  const after = ops.filter((op) => op.type !== 'delete').map((op) => op.text).join('');
  return { before, after };
}

test('完全相同的文本不产生改动', () => {
  const ops = diffChars('今天不太想去', '今天不太想去');
  assert.deepEqual(ops, [{ type: 'equal', text: '今天不太想去' }]);
  assert.deepEqual(diffStats(ops), { added: 0, removed: 0 });
});

test('插入的内容能被还原', () => {
  const before = '这个方案不行';
  const after = '这个方案我认真看过了，不行';
  const ops = diffChars(before, after);
  const { before: b, after: a } = rebuild(ops);
  assert.equal(b, before);
  assert.equal(a, after);

  const stats = diffStats(ops);
  assert.ok(stats.added >= '我认真看过了，'.length);
  assert.equal(stats.removed, 0);
});

test('删除的内容能被还原', () => {
  const before = '笑死，谁给你的脸啊，真的无语';
  const after = '真的无语';
  const ops = diffChars(before, after);
  const { before: b, after: a } = rebuild(ops);
  assert.equal(b, before);
  assert.equal(a, after);
  assert.ok(diffStats(ops).removed > 0);
});

test('替换场景下前后都能还原（LCS 核心性质）', () => {
  const before = '我觉得这个需求可以往后放一放，不着急上线';
  const after = '我判断这个需求可以延后，不需要赶上线';
  const ops = diffChars(before, after);
  const { before: b, after: a } = rebuild(ops);
  assert.equal(b, before);
  assert.equal(a, after);
  const stats = diffStats(ops);
  assert.ok(stats.added > 0 && stats.removed > 0);
});

test('emoji 和生僻字按码点处理，不会被劈成半个字符', () => {
  const before = '今天心情😀不错';
  const after = '今天心情😭不太行';
  const ops = diffChars(before, after);
  const { before: b, after: a } = rebuild(ops);
  assert.equal(b, before);
  assert.equal(a, after);
});

test('超长文本不会卡死：退化为「中间整段替换」仍可还原', () => {
  const before = '前'.repeat(3000) + '旧内容' + '后'.repeat(3000);
  const after = '前'.repeat(3000) + '新内容' + '后'.repeat(3000);
  const started = Date.now();
  const ops = diffChars(before, after);
  assert.ok(Date.now() - started < 2000, 'diff 耗时过长');
  const { before: b, after: a } = rebuild(ops);
  assert.equal(b, before);
  assert.equal(a, after);
});

test('空字符串边界', () => {
  assert.deepEqual(diffChars('', ''), []);
  assert.deepEqual(diffChars('', '新增'), [{ type: 'insert', text: '新增' }]);
  assert.deepEqual(diffChars('删掉', ''), [{ type: 'delete', text: '删掉' }]);
});
