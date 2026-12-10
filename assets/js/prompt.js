/**
 * 发言副驾 · Prompt 构建
 *
 * 设计原则：
 * 1. 纯函数、无 DOM 依赖 —— 浏览器、Node 测试、评估脚本共用同一份 prompt，
 *    保证「线上效果」和「离线评估」测的是同一个东西。
 * 2. 场景规则和语气规则分开写。逻辑改写（A 版）与风格改写（B 版）是两件事，
 *    混在一起模型就会「一润色就换了个意思」。
 * 3. 用「铁律 + 禁用词表」压住 AI 腔，而不是只写一句「自然一点」。
 */

export const PROMPT_VERSION = 'v1.0.0';

export const MAX_DRAFT_CHARS = 4000;
export const MAX_SAMPLES_CHARS = 800;

/** 使用场景：每个场景带一句给模型看的写作规则。 */
export const SCENARIOS = [
  {
    id: 'weibo',
    label: '微博评论',
    short: '公开、短、有立场',
    guidance:
      '公开场合，别人能截图。控制在 120 字内，先亮立场再给理由；不给人贴人格标签（把「你就是……」换成「这种说法……」）；不骂脏话、不人身攻击，但要有锋芒。',
  },
  {
    id: 'xhs',
    label: '小红书',
    short: '分享感、少说教',
    guidance:
      '分享口吻，像跟姐妹/朋友聊天。多用具体细节少讲大道理；可以自嘲、可以用短句和分段；不要硬广，不要「姐妹们冲」这种喊口号。',
  },
  {
    id: 'zhihu',
    label: '知乎',
    short: '讲证据、有结构',
    guidance:
      '论坛作答，读的人默认想抬杠。先给结论，再给 1–3 条依据；区分「事实」「我的判断」「我的感受」；留出被反驳的余地，不要下绝对结论。',
  },
  {
    id: 'moments',
    label: '朋友圈',
    short: '松弛、留余地',
    guidance:
      '熟人半公开场合，可能有同事和领导。情绪可以表达，但别把话说死、别指名道姓；长度别超过三行，留白比说满好。',
  },
  {
    id: 'workgroup',
    label: '工作群',
    short: '说事实、给动作',
    guidance:
      '职场场合，所有人在看。先陈述事实和时间点，再说影响，最后给可执行的动作或请求；不点名指责个人，把「你/某人」换成「这个需求/这条流程」；不抖机灵、不带情绪。',
  },
  {
    id: 'dm',
    label: '私聊',
    short: '直接但不伤人',
    guidance:
      '一对一说。可以直说需求或不满，但把「你怎么总是……」换成具体的一件事；给出你希望的下一步；不翻旧账。',
  },
  {
    id: 'email',
    label: '邮件',
    short: '主题清楚、可跟进',
    guidance:
      '正式书面。主题一句话说清诉求；正文分「背景 / 现状 / 我的建议 / 需要你做什么」；时间、金额、责任人写具体；结尾给出明确截止时间。',
  },
  {
    id: 'roast',
    label: '回怼',
    short: '不吃亏、不留把柄',
    guidance:
      '反击场合。目标不是骂赢，是让对方的话站不住。抓对方逻辑里最弱的一点打，不扩散到人身；可以用反问和复述对方逻辑；每句话都要能被截图而不显得你理亏。',
  },
  {
    id: 'custom',
    label: '自定义',
    short: '自由发挥',
    guidance: '没有固定规则，按「补充要求」里的说明处理；没有说明就按「说人话、有逻辑、不冒犯」处理。',
  },
];

/** 目标语气：默认「原味」，只捋逻辑不动语气。 */
export const TONES = [
  {
    id: 'natural',
    label: '原味',
    short: '只捋逻辑，不动语气',
    guidance:
      '保持用户原来的语气、情绪强度和用词习惯，只调整顺序、补逻辑连接、删冗余。不要变得更客气，也不要变得更凶。',
  },
  {
    id: 'calm',
    label: '冷静',
    short: '压住火，讲事实',
    guidance: '去掉情绪化词汇和感叹，用事实、时间点、判断代替骂人。攻击性降低，但立场不退、结论不软。',
  },
  {
    id: 'reasoned',
    label: '有理有据',
    short: '观点 + 依据',
    guidance:
      '按「结论 → 依据 → 结论」组织，必要时用 1/2/3 列点。只使用原文里已有的事实，缺证据的地方写成「我的判断」而不是断言。',
  },
  {
    id: 'sarcastic',
    label: '阴阳',
    short: '不带脏字，扎心',
    guidance:
      '用反问、复述对方逻辑、类比来让它自相矛盾；不带脏字，不侮辱家人，不阴阳到人身攻击；每句话都保持「我没骂你」的安全。',
  },
  {
    id: 'sharp',
    label: '一击必中',
    short: '短、准、有锋芒',
    guidance: '只写一到两句，抓住对方最弱的那一点。不解释，不铺垫，不总结；言外之意交给读者。',
  },
];

export const SCENARIO_MAP = Object.fromEntries(SCENARIOS.map((item) => [item.id, item]));
export const TONE_MAP = Object.fromEntries(TONES.map((item) => [item.id, item]));

/** 输出的 JSON 结构说明。和 response.js 的 normalizeResult 保持一致。 */
export const OUTPUT_SCHEMA_HINT = `{
  "logic_issues": ["最多 3 条，每条一句话，指出原稿的逻辑问题：跳跃、自相矛盾、废话、容易被误解的地方"],
  "versions": [
    {
      "label": "A · 逻辑版",
      "text": "重排后的版本（保持原语气，只动逻辑）",
      "changes": ["最多 3 条，每条不超过 25 字，说清改了什么"]
    },
    {
      "label": "B · 场景版",
      "text": "按场景和目标语气改写的版本",
      "changes": ["最多 3 条，每条不超过 25 字"]
    }
  ],
  "risk_note": "一句话：这版发出去最可能被怎么误读、或被怎样反驳"
}`;

/**
 * 主系统提示词：定义身份、铁律和输出契约。
 * 版本号随 prompt 变更递增，方便评估时对齐。
 */
export function buildSystemPrompt() {
  return `你是「发言副驾」。用户会给你一段他准备发出去（或还不敢发出去）的话，以及场景和目标语气。
你不是作文老师，也不是客服。你的任务是：在保留用户立场和个性的前提下，让这段话逻辑更顺、语气更合适、发出去不吃亏。

## 铁律（优先级高于任何其他要求）
1. 只改表达，不改立场。不新增用户没说过的事实、数据、经历、承诺、态度。
2. 不删用户的核心观点，哪怕它不讨喜；也不要把尖锐的观点磨圆。
3. 去 AI 腔。以下词一律不用：首先、其次、再次、总而言之、综上所述、值得一提的是、不难发现、值得注意的是、让我们一起、希望对你有帮助、作为一个 AI、赋能、闭环、底层逻辑、颗粒度、维度。
4. 允许口语、短句、半截句、网络用语；句子长短必须交错，读起来像人随手打的。
5. 长度不超过原文的 1.25 倍；原文很短时，最多多 20 字。
6. 原文逻辑没毛病就直说，给最小改动的版本。不要为了改而改。

## 输出格式
只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。结构：
${OUTPUT_SCHEMA_HINT}

字段要求：
- logic_issues 如果真没问题，就写「原文逻辑没有明显问题」这类诚实的结论，不要硬凑三条。
- A 版固定是「只捋逻辑、保持原语气」；B 版才按场景和目标语气改。
- 两个版本的 label 必须固定为 "A · 逻辑版" 和 "B · 场景版"。
- 所有内容用中文。`;
}

/**
 * 构建单次改写请求的 user message。
 * @param {object} input
 * @param {string} input.draft 原稿
 * @param {string} [input.scenarioId]
 * @param {string} [input.toneId]
 * @param {string} [input.audience] 发给谁、关系如何
 * @param {string} [input.extra] 补充要求
 * @param {string} [input.samples] 用户平时的说话样本（只学口吻）
 */
export function buildUserPrompt({ draft, scenarioId = 'custom', toneId = 'natural', audience = '', extra = '', samples = '' }) {
  const scenario = SCENARIO_MAP[scenarioId] || SCENARIO_MAP.custom;
  const tone = TONE_MAP[toneId] || TONE_MAP.natural;
  const cleanDraft = String(draft ?? '').slice(0, MAX_DRAFT_CHARS);
  const cleanSamples = String(samples ?? '').trim().slice(0, MAX_SAMPLES_CHARS);

  return `【场景】${scenario.label}
${scenario.guidance}

【目标语气】${tone.label}
${tone.guidance}

【发给谁】${audience.trim() || '未指定，按场景默认处理'}
【补充要求】${extra.trim() || '无'}
【我平时说话的样子（只学口吻和节奏，不要学内容，也不要复述）】
${cleanSamples ? cleanSamples : '未提供'}

【原文】
<<<原文开始>>>
${cleanDraft}
<<<原文结束>>>

请按系统提示的 JSON 格式输出。`;
}

/** 保义自检：第二个模型调用，专门判断「有没有改掉用户的原意」。 */
export function buildConsistencyPrompt({ draft, versionLabel = '改写版', versionText = '' }) {
  return `你是严格的事实校对员。请判断「${versionLabel}」是否忠实于「原文」。

从四个角度检查：
1. 立场是否被改变（包括被悄悄加强或削弱）；
2. 是否新增了原文没有的事实、数据、时间、承诺；
3. 程度是否被夸大或缩小（比如「有点」变成「非常」）；
4. 是否删掉了原文的核心观点。

判定要严格：宁可标出可疑项，也不要放过。但如果只是删了赘字、调整语序、换了同义表达，算一致。

只输出 JSON，不要代码块、不要解释：
{"consistent": true 或 false, "issues": ["最多 3 条具体问题，没有就空数组"], "advice": "一句可执行建议，没有就写「无」"}

【原文】
<<<原文开始>>>
${String(draft ?? '').slice(0, MAX_DRAFT_CHARS)}
<<<原文结束>>>

【${versionLabel}】
<<<改写开始>>>
${String(versionText ?? '').slice(0, MAX_DRAFT_CHARS)}
<<<改写结束>>>`;
}

/** 保义自检的系统提示词（与 buildConsistencyPrompt 配套）。 */
export const CONSISTENCY_SYSTEM_PROMPT = `你是严格的事实校对员，任务是判断一段「改写」是否忠实于「原文」。
判定要严格：宁可标出可疑项，也不要放过。但只是删了赘字、调整语序、换同义表达，算一致。
只输出 JSON，不要代码块、不要解释。`;

/** 当模型输出不是合法 JSON 时，追加的修复指令。 */
export const JSON_REPAIR_MESSAGE =
  '你上一次的输出不是合法 JSON，无法解析。请重新输出，只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释。';
