import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PROMPT_VERSION,
  SCENARIOS,
  TONES,
  buildSystemPrompt,
  buildUserPrompt,
  buildConsistencyPrompt,
} from '../assets/js/prompt.js';

test('system prompt 固定输出契约，并包含去 AI 腔的禁用词', () => {
  const prompt = buildSystemPrompt();
  assert.ok(prompt.includes('发言副驾'));
  assert.match(prompt, /"logic_issues"/);
  assert.match(prompt, /"versions"/);
  assert.match(prompt, /"risk_note"/);
  assert.match(prompt, /A · 逻辑版/);
  assert.match(prompt, /B · 场景版/);
  // 禁用词必须真的写进 prompt，而不是只在注释里
  assert.match(prompt, /首先/);
  assert.match(prompt, /总而言之/);
  assert.match(prompt, /不新增用户没说过的事实/);
  assert.ok(PROMPT_VERSION.startsWith('v'));
});

test('每个场景和语气都有给模型看的具体规则，而不是只有一个名字', () => {
  assert.ok(SCENARIOS.length >= 8);
  assert.ok(TONES.length >= 4);
  for (const scenario of SCENARIOS) {
    assert.ok(scenario.label.length > 0);
    assert.ok((scenario.guidance || '').length >= 15, `${scenario.id} 缺少场景规则`);
  }
  for (const tone of TONES) {
    assert.ok(tone.label.length > 0);
    assert.ok((tone.guidance || '').length >= 10, `${tone.id} 缺少语气规则`);
  }
});

test('user prompt 带上场景、语气、对象、样本与原文', () => {
  const prompt = buildUserPrompt({
    draft: '这个需求上周就提了，现在说来不及',
    scenarioId: 'workgroup',
    toneId: 'calm',
    audience: '跨部门项目群，有领导在',
    extra: '不要超过 80 字',
    samples: '我平时说话比较直，爱用短句。',
  });
  assert.match(prompt, /工作群/);
  assert.match(prompt, /冷静/);
  assert.match(prompt, /跨部门项目群，有领导在/);
  assert.match(prompt, /不要超过 80 字/);
  assert.match(prompt, /我平时说话比较直/);
  assert.match(prompt, /这个需求上周就提了/);
  assert.match(prompt, /<<<原文开始>>>/);
});

test('未知的场景/语气回退到自定义 + 原味，不抛错', () => {
  const prompt = buildUserPrompt({ draft: '随便一句话', scenarioId: 'nope', toneId: 'nope' });
  assert.match(prompt, /自定义/);
  assert.match(prompt, /原味/);
});

test('超长原稿会被截断，避免把 prompt 撑爆', () => {
  const longDraft = '测'.repeat(6000);
  const prompt = buildUserPrompt({ draft: longDraft });
  assert.ok(prompt.length < longDraft.length, 'prompt 不应超过原稿长度');
  assert.ok(prompt.includes('测'.repeat(100)));
});

test('保义自检 prompt 同时包含原文和改写版', () => {
  const prompt = buildConsistencyPrompt({
    draft: '这个价格我觉得不合理',
    versionLabel: 'A · 逻辑版',
    versionText: '这个价格我无法接受。',
  });
  assert.match(prompt, /这个价格我觉得不合理/);
  assert.match(prompt, /A · 逻辑版/);
  assert.match(prompt, /这个价格我无法接受/);
  assert.match(prompt, /"consistent"/);
});
