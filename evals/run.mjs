#!/usr/bin/env node
/**
 * 离线评估：用真实模型跑固定用例，量化「能不能用」，而不是靠感觉调 Prompt。
 *
 * 用法见 evals/README.md：
 *   export OPENAI_API_KEY=sk-xxx
 *   node evals/run.mjs [--limit N] [--case id] [--dry]
 *
 * 直接复用 assets/js/prompt.js 和 response.js —— 评估的 Prompt 与线上完全一致，
 * 否则测出来的东西没有意义。
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PROMPT_VERSION, buildSystemPrompt, buildUserPrompt } from '../assets/js/prompt.js';
import { extractJson, normalizeResult } from '../assets/js/response.js';
import { chatCompletion } from '../assets/js/api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CASES_FILE = path.join(ROOT, 'evals', 'cases.json');

/** 与 docs/prompt-design.md 保持一致的 AI 腔禁用词。 */
const FORBIDDEN_PHRASES = [
  '首先',
  '其次',
  '总而言之',
  '综上所述',
  '值得一提的是',
  '不难发现',
  '值得注意的是',
  '让我们一起',
  '希望对你有帮助',
  '作为一个 AI',
  '作为一个AI',
  '赋能',
  '闭环',
  '底层逻辑',
  '颗粒度',
];

const MAX_LENGTH_RATIO = 1.35;

function parseArgs(argv) {
  const args = { limit: null, caseId: null, dry: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry') args.dry = true;
    else if (arg === '--limit') args.limit = Number(argv[(i += 1)]);
    else if (arg === '--case') args.caseId = argv[(i += 1)];
  }
  return args;
}

function charLength(text) {
  return Array.from(String(text ?? '')).length;
}

function findForbidden(versions) {
  const hits = [];
  for (const version of versions) {
    for (const phrase of FORBIDDEN_PHRASES) {
      if (version.text.includes(phrase)) hits.push(`${version.label}：${phrase}`);
    }
  }
  return hits;
}

const args = parseArgs(process.argv.slice(2));
const apiKey = process.env.OPENAI_API_KEY || process.env.DEEPSEEK_API_KEY || '';
const baseUrl = process.env.OPENAI_BASE_URL || 'https://api.deepseek.com';
const model = process.env.OPENAI_MODEL || 'deepseek-flash';
const thinkingMode = process.env.OPENAI_THINKING || 'off';

const allCases = JSON.parse(await readFile(CASES_FILE, 'utf8'));
let cases = allCases;
if (args.caseId) cases = cases.filter((item) => item.id === args.caseId);
if (args.limit) cases = cases.slice(0, args.limit);

if (cases.length === 0) {
  console.error(`没有找到用例，检查 --case / cases.json`);
  process.exit(1);
}

const settings = { providerId: 'deepseek', baseUrl, model, apiKey, thinkingMode };

if (args.dry) {
  const sample = cases[0];
  const system = buildSystemPrompt();
  const user = buildUserPrompt(sample);
  console.log(`# Prompt ${PROMPT_VERSION} · 用例 ${sample.id}\n`);
  console.log(`--- system ---\n${system}`);
  console.log(`\n--- user ---\n${user}`);
  process.exit(0);
}

if (!apiKey) {
  console.error(
    [
      '缺少 API Key。用法：',
      '  $env:OPENAI_API_KEY="sk-xxx"   # PowerShell',
      '  export OPENAI_API_KEY=sk-xxx   # bash',
      '  node evals/run.mjs',
      '',
      '可选环境变量：OPENAI_BASE_URL（默认 https://api.deepseek.com）、OPENAI_MODEL（默认 deepseek-chat）',
      '只想看 Prompt 不发请求：node evals/run.mjs --dry',
    ].join('\n'),
  );
  process.exit(1);
}

console.log(`Prompt ${PROMPT_VERSION} · ${model} @ ${baseUrl}`);
console.log(`用例 ${cases.length} 条\n`);

const results = [];
const startedAt = new Date().toISOString();

for (const testCase of cases) {
  const messages = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildUserPrompt(testCase) },
  ];

  const started = Date.now();
  try {
    const completion = await chatCompletion({ settings, messages, jsonMode: true, timeoutMs: 120_000 });
    const latencyMs = Date.now() - started;
    const parsed = extractJson(completion.content);
    if (!parsed) throw new Error('输出不是合法 JSON');

    const result = normalizeResult(parsed);
    const forbiddenHits = findForbidden(result.versions);
    const ratios = result.versions.map((version) => charLength(version.text) / Math.max(1, charLength(testCase.draft)));
    const maxRatio = Math.max(...ratios);

    results.push({
      id: testCase.id,
      label: testCase.label,
      ok: true,
      latencyMs,
      forbiddenHits,
      maxRatio,
      logicIssues: result.logicIssues,
      versions: result.versions,
      riskNote: result.riskNote,
      expect: testCase.expect,
    });

    const marks = [
      `${(latencyMs / 1000).toFixed(1)}s`,
      `ratio ${maxRatio.toFixed(2)}`,
      forbiddenHits.length ? `禁用词 ${forbiddenHits.length}` : '禁用词 0',
    ].join('  ');

    console.log(`  PASS  ${testCase.id.padEnd(18)} ${marks}`);
  } catch (error) {
    const latencyMs = Date.now() - started;
    results.push({
      id: testCase.id,
      label: testCase.label,
      ok: false,
      latencyMs,
      error: error?.message || String(error),
    });
    console.log(`  FAIL  ${testCase.id.padEnd(18)} ${(latencyMs / 1000).toFixed(1)}s  ${error?.message || error}`);
  }
}

const passed = results.filter((item) => item.ok);
const metrics = {
  promptVersion: PROMPT_VERSION,
  model,
  baseUrl,
  caseCount: results.length,
  okCount: passed.length,
  parseRate: results.length ? Number((passed.length / results.length).toFixed(3)) : 0,
  avgLatencyMs: passed.length
    ? Math.round(passed.reduce((sum, item) => sum + item.latencyMs, 0) / passed.length)
    : 0,
  forbiddenHits: passed.reduce((sum, item) => sum + (item.forbiddenHits?.length || 0), 0),
  maxLengthRatio: passed.length ? Number(Math.max(...passed.map((item) => item.maxRatio)).toFixed(2)) : 0,
  lengthRatioViolations: passed.filter((item) => item.maxRatio > MAX_LENGTH_RATIO).length,
};

console.log('\n—— 汇总 ——');
console.log(`  解析成功率      ${(metrics.parseRate * 100).toFixed(0)}%  (${metrics.okCount}/${metrics.caseCount})`);
console.log(`  平均耗时        ${(metrics.avgLatencyMs / 1000).toFixed(1)}s`);
console.log(`  禁用词命中      ${metrics.forbiddenHits}`);
console.log(`  最大长度膨胀率  ${metrics.maxLengthRatio}（> ${MAX_LENGTH_RATIO} 记 1 次越界，共 ${metrics.lengthRatioViolations} 次）`);

const outputPath = path.join(ROOT, 'evals', `results-${startedAt.replace(/[:.]/g, '-')}.json`);
await writeFile(
  outputPath,
  JSON.stringify({ startedAt, metrics, results }, null, 2),
  'utf8',
);
console.log(`\n  明细已写入 ${path.relative(ROOT, outputPath)}（已 gitignore）`);

process.exitCode = metrics.okCount === metrics.caseCount ? 0 : 1;
