/**
 * 模型输出解析与规整。
 *
 * 为什么单独成模块：模型「说人话」的代价是输出不可控。
 * 这里做两件事：尽最大努力从文本里抠出 JSON；再把它规整成前端一定能渲染的结构。
 * 纯函数，方便单测。
 */

const MAX_TEXT_CHARS = 4000;
const MAX_ISSUES = 3;
const MAX_CHANGES = 3;
const MAX_CHANGE_CHARS = 60;
const MAX_ISSUE_CHARS = 100;
const MAX_RISK_CHARS = 160;

export class ResultParseError extends Error {
  constructor(message, raw = '') {
    super(message);
    this.name = 'ResultParseError';
    this.raw = raw;
  }
}

/** 从模型输出里抠出 JSON 对象。支持纯 JSON、```json 代码块、前后带解释文字三种情况。 */
export function extractJson(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    /* 继续尝试更宽松的抽取 */
  }

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    try {
      const parsed = JSON.parse(fenced[1].trim());
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* 继续 */
    }
  }

  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const slice = text.slice(start, end + 1);
    try {
      const parsed = JSON.parse(slice);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* 放弃 */
    }
  }
  return null;
}

function cleanString(value, maxChars) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n/g, '\n').trim().slice(0, maxChars);
}

function cleanList(value, { maxItems, maxChars }) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanString(item, maxChars))
    .filter((item) => item.length > 0)
    .slice(0, maxItems);
}

/**
 * 把模型返回的任意对象规整成 { logicIssues: string[], versions: [...], riskNote: string }。
 * 结构不合格（没有可用版本）时抛 ResultParseError，由调用方决定重试还是报错。
 */
export function normalizeResult(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ResultParseError('模型没有返回可解析的 JSON', String(raw ?? ''));
  }

  const logicIssues = cleanList(raw.logic_issues ?? raw.logicIssues, {
    maxItems: MAX_ISSUES,
    maxChars: MAX_ISSUE_CHARS,
  });

  const versionSource = Array.isArray(raw.versions) ? raw.versions : [];
  const fallbackLabels = ['A · 逻辑版', 'B · 场景版'];
  const versions = versionSource
    .map((item, index) => {
      const text = cleanString(item?.text ?? item?.content, MAX_TEXT_CHARS);
      if (!text) return null;
      return {
        label: cleanString(item?.label, 40) || fallbackLabels[index] || `版本 ${index + 1}`,
        text,
        changes: cleanList(item?.changes ?? item?.change_list, {
          maxItems: MAX_CHANGES,
          maxChars: MAX_CHANGE_CHARS,
        }),
      };
    })
    .filter(Boolean);

  if (versions.length === 0) {
    throw new ResultParseError('模型返回的版本内容为空', JSON.stringify(raw).slice(0, 500));
  }

  // 单版本时补一个，保证界面结构稳定（不会出现一半空着）。
  while (versions.length < 2) {
    versions.push({ ...versions[versions.length - 1], label: fallbackLabels[versions.length] });
  }

  return {
    logicIssues,
    versions: versions.slice(0, 2),
    riskNote: cleanString(raw.risk_note ?? raw.riskNote, MAX_RISK_CHARS),
  };
}

/** 保义自检结果规整。 */
export function normalizeConsistency(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ResultParseError('保义自检结果不可解析');
  }
  const issues = cleanList(raw.issues, { maxItems: MAX_ISSUES, maxChars: MAX_ISSUE_CHARS });
  return {
    consistent: raw.consistent === true || raw.consistent === 'true',
    issues,
    advice: cleanString(raw.advice, MAX_RISK_CHARS),
  };
}
