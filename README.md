# 发言副驾 · Speech Copilot

> 发之前，让 AI 帮你把话捋顺。不替你写，只帮你说清楚。

[![Deploy](https://github.com/hhh625/speech-copilot/actions/workflows/pages.yml/badge.svg)](https://github.com/hhh625/speech-copilot/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-b31b1b.svg)](LICENSE)

**在线体验**：[hhh625.github.io/speech-copilot](https://hhh625.github.io/speech-copilot/)　·　[零配置看示例](https://hhh625.github.io/speech-copilot/?demo=1)　·　[架构说明](docs/architecture.md)　·　[Prompt 设计](docs/prompt-design.md)

![发言副驾桌面端](docs/screenshot.png)

---

## 这是一个什么项目

一个**零后端、纯静态**的网页工具：把你要发出去的消息 / 评论贴进去，选好场景和语气，30 秒内拿到两个能直接发的版本。

它的重点不是「替你写」，而是三件更具体的事：

1. **逻辑体检** —— 指出原稿哪里跳跃、哪里自相矛盾、哪句是废话、哪里容易被误解（最多 3 条，不说正确的废话）。
2. **两个版本** —— A 版只捋逻辑、保持你原来的语气；B 版按场景调语气。两版都给「改了什么」。
3. **保义自检** —— 怀疑 AI 改掉了你的意思？点一下，第二个模型调用专门核对「立场 / 事实 / 程度 / 核心观点」有没有被改，并给出修改建议。

再加上**逐字对比**（绿=新增、红=删除），你能确认 AI 到底动了哪几个字，而不是闭眼发出去。

## 为什么做这个

我写消息和评论前总会卡一下：想说的都在脑子里，写出来却像一团情绪。通用 AI 能帮，但流程是「复制 → 切窗口 → 手写提示词 → 再复制回来」，一天用不了几次就放弃了。

所以真正要解决的不是模型能力，是两件事：

- **摩擦**：必须在一个动作里完成，不能切换应用；
- **信任**：改完必须能看见改了什么，且不能悄悄改掉我的立场。

这个项目先做最轻的形态（网页版）把「一次可用率」和「保义」验证清楚，再往浏览器扩展 / 桌面热键演进。

## 30 秒上手

1. 打开[在线地址](https://hhh625.github.io/speech-copilot/)；
2. 点右上角「设置」，选服务商（默认 DeepSeek，模型 `deepseek-flash`），填 API Key；
3. 贴原稿 → 选「发在哪」「想怎么说」→ 点「帮我捋顺」（或 `Ctrl / ⌘ + Enter`）。

没有 Key 也能先点「看示例」，页面会载入 3 个预置案例（界面上明确标注为示例，不是实时模型输出）。

## 更换模型（比如 DeepSeek V4.1-Flash）

模型名**可以改**：设置里是自由输入框，旁边还有「拉取列表」按钮（用你的 Key 拉 `/models` 实际可用清单）。但有一个最容易踩的坑：

> **DeepSeek 官方 API 里，V4.1-Flash 的模型名是 `deepseek-flash`，不叫 `deepseek-v4.1-flash`。**
> `deepseek-v4.1-flash` 是阿里云百炼上的叫法。名字写错会直接 400。

各家对照（2026-12 查文档核对）：

| 平台 | Base URL | 模型名 |
| --- | --- | --- |
| DeepSeek 官方 | `https://api.deepseek.com` | `deepseek-flash`（= DeepSeek-V4.1-Flash-1017）或 `deepseek-v4-pro` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `deepseek-ai/DeepSeek-V4.1-Flash` |
| 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `deepseek-v4.1-flash` |
| OpenRouter | `https://openrouter.ai/api/v1` | `deepseek/deepseek-v4.1-flash-1017` |

三种换法：

1. **换服务商**：设置里选预设，Base URL 和推荐模型名会自动填好；
2. **只换模型**：直接改「模型名」；不确定就点「拉取列表」，从可用清单里选；
3. **接任意 OpenAI 兼容接口**：选「自定义」，填 Base URL + 模型名（本地 Ollama、自建网关都行）。

![设置里换模型 / 关思考](docs/screenshot-settings.png)

### 顺带修掉的两个隐患

- **默认模型过期**：旧版默认 `deepseek-chat`，该别名已于 2026-07-24 下线。现在默认 `deepseek-flash`，老配置会自动迁移到新名字。
- **思考模式**：V4.1-Flash 默认开启思考模式（effort=high）。改一段话不需要深度推理，开着会「先想很久」，又慢又贵，还可能把 `max_tokens` 吃光导致 JSON 截断。本项目默认发 `"thinking": {"type": "disabled"}`，需要时可在设置里打开；该参数**只发给 DeepSeek 官方接口**，其他兼容网关不会收到未知参数（万一收到 400 也会自动降级重试）。

## 功能清单

| 能力 | 说明 |
| --- | --- |
| 9 个场景 | 微博评论 / 小红书 / 知乎 / 朋友圈 / 工作群 / 私聊 / 邮件 / 回怼 / 自定义，每个场景有独立的写作规则 |
| 5 档语气 | 原味（只捋逻辑）/ 冷静 / 有理有据 / 阴阳 / 一击必中 |
| 逻辑体检 | 最多 3 条，直指跳跃、矛盾、废话、易误解点 |
| 双版本 | A 只动逻辑，B 按场景调语气，各自附带改动说明 |
| 逐字对比 | 字符级 LCS diff，看清增删了哪些字 |
| 保义自检 | 第二次模型调用，核对有没有改掉你的意思 |
| 我的说话样本 | 可选填 1–3 句自己的原话，让输出更像本人、少点 AI 味 |
| 本机历史 | 最近 10 次结果存本地，点开即可恢复 |
| 模型自由切换 | 6 家服务商预设 + 模型名可手填 + 「拉取列表」；DeepSeek 官方默认关闭思考模式，更快更便宜 |
| BYOK | 自带 API Key，支持 DeepSeek / 硅基流动 / 阿里云百炼 / OpenAI / OpenRouter / 任意 OpenAI 兼容接口 |
| 零后端 | 浏览器直连服务商，没有中间服务器，没有统计代码 |

## 技术设计（面试可讲的部分）

完整说明见 [docs/architecture.md](docs/architecture.md)，核心决策如下。

### 1. 为什么敢做零后端

很多人会默认「接大模型必须有后端」，否则 Key 会泄露。这个项目的解法是 **BYOK（Bring Your Own Key）**：Key 由用户自己填、只存在用户自己的浏览器里，请求从浏览器直接发往服务商。后端既没有 Key 可泄露，也没有文本可以被留存——**因为没有后端**。

前提是服务商允许浏览器跨域直连。项目对 DeepSeek / OpenAI / 硅基流动 / OpenRouter 做过 CORS 预检，均返回允许的 `access-control-allow-origin`（DeepSeek 会回显 Origin 并允许 `authorization` 头），所以方案成立；对不允许 CORS 的服务，代码会给出明确提示而不是静默失败。

### 2. 为什么零依赖、无构建

整个站点是 `index.html + 3 个静态资源 + 8 个 ES Module`，没有 `node_modules`、没有打包器。好处：

- GitHub Pages 直接托管，部署 = 推代码；
- 单测、冒烟测试、截图脚本全部零依赖，CI 只要 `node --test`；
- 十年后还能跑，不会因为某个依赖升了大版本而崩。

### 3. 三个「不信任模型」的工程细节

- **JSON 契约 + 自动修复**：Prompt 固定输出 `{logic_issues, versions[{label,text,changes}], risk_note}`；解析前先做宽松抽取（纯 JSON / ```json 代码块 / 前后夹解释文字），失败则把上一次输出回灌给模型做一次「修复重试」。
- **JSON 模式自动降级**：默认带 `response_format: {"type":"json_object"}`；遇到不支持该参数的网关（400/422）自动去掉后重试一次。
- **限流与网络错误翻译**：429 / 5xx 单次退避重试；401/402/404/断网/CORS 各自翻译成用户看得懂的中文，并给出下一步动作。

### 4. 保义自检是一个独立调用

「改写」和「校对」是两种不同的任务，让同一个回答自己检查自己，容易糊弄过去。所以自检是**独立的第二次调用**，用独立 prompt 只核对四件事：立场、新增事实、程度缩放、核心观点丢失。它不参与改写，结果只作提示。

## 项目结构

```
speech-copilot/
├── index.html                 # 单页应用
├── assets/
│   ├── css/styles.css
│   ├── favicon.svg
│   └── js/
│       ├── app.js             # 界面、状态、事件
│       ├── prompt.js          # Prompt 构建（纯函数，浏览器/Node 共用）
│       ├── api.js             # 调用 / 重试 / 错误翻译（OpenAI 兼容协议）
│       ├── response.js        # JSON 抽取与结构规整
│       ├── diff.js            # 字符级 LCS diff
│       ├── storage.js         # 本地设置与历史
│       └── demo-data.js       # 预置示例
├── tests/                     # 35 个单元测试（node --test）
├── tools/
│   ├── serve.mjs              # 本地静态服务器
│   ├── smoke.mjs              # 无头浏览器冒烟测试（CDP，16 项检查）
│   └── screenshot.mjs         # 一键重生成文档截图（CDP）
├── evals/                     # 离线评估：用例 + 脚本 + 评分标准
├── docs/                      # 架构、Prompt 设计、截图
└── .github/workflows/pages.yml
```

## 本地运行

需要 Node.js ≥ 20（冒烟测试和截图脚本需要 ≥ 22，因为用到内置 WebSocket）。

```bash
# 1. 本地预览（零依赖，不需要 npm install）
npm run serve            # → http://127.0.0.1:4173

# 2. 单元测试（35 项）
npm test

# 3. 无头浏览器冒烟测试（需本机有 Chrome / Edge）
node tools/smoke.mjs "http://127.0.0.1:4173/?demo=1"

# 4. 重新生成文档截图
node tools/screenshot.mjs
```

## 质量保障

| 层 | 手段 | 覆盖内容 |
| --- | --- | --- |
| 单元测试 | `node --test`（35 项） | Prompt 契约与铁律、JSON 抽取与规整、LCS diff 的正确性（可还原性/边界/emoji/超长文本）、API 层错误映射、限流与降级重试、思考模式参数、模型列表拉取、连接测试 |
| 冒烟测试 | CDP 驱动无头 Chrome（16 项） | 示例渲染、diff 展开/收起、设置弹窗、默认模型与思考模式、拉取列表、服务商切换自动填参、未填 Key 的引导、历史弹窗、桌面/移动端横向溢出、页面零脚本异常 |
| 模型适配 | 单测 + 文档核对 | DeepSeek `deepseek-flash`/`deepseek-v4-pro`、百炼 `deepseek-v4.1-flash`、硅基流动、OpenRouter 的模型名与参数差异 |
| 离线评估 | `evals/run.mjs` | 一次可用率、禁用词命中、长度膨胀率，可接入人工评分 rubric |
| Prompt 版本 | `PROMPT_VERSION = v1.0.0` | 改 Prompt 必须升版本，便于前后对比 |

冒烟测试是我比较推荐的一个做法：不装 Playwright（几百 MB），直接用 Node 内置的 `fetch` + `WebSocket` 说 CDP，把「真的能点」验证掉。

## 评估怎么做

```bash
# 先准备 10–30 条自己的真实草稿（evil 的是那些发了又删的）
export OPENAI_API_KEY=sk-xxx
export OPENAI_BASE_URL=https://api.deepseek.com
export OPENAI_MODEL=deepseek-flash          # 也可以换成 deepseek-v4-pro

node evals/run.mjs --limit 5
```

脚本会输出每个用例的解析成功率、耗时、禁用词命中数、长度膨胀率，并把完整结果写到 `evals/results-<时间戳>.json`（已在 .gitignore 中）。

人工评分标准（详见 [evals/README.md](evals/README.md)）：**可用性 / 保义 / 人味** 各 1–5 分。目标是「可用性 ≥ 4」的比例超过 70%，且保义几乎不出问题——**一次可用率**是这类产品唯一重要的指标，界面好看不解决问题。

## 局限与诚实说明

- **示例不是实时输出**：`?demo=1` 和高亮的示例结果都是人工撰写的，页面有明确标注；真实效果取决于你选的模型。
- **浏览器直连有前提**：服务商必须允许 CORS。已实测四家，但自定义网关（尤其自建）可能不允许。
- **不做自动发布**：只替换文本，不碰发送按钮，避免碰平台风控。
- **模型名会变**：各家命名规则不同（官方 `deepseek-flash`、百炼 `deepseek-v4.1-flash`、硅基流动 `deepseek-ai/DeepSeek-V4.1-Flash`），以服务商文档为准，或直接点「拉取列表」。
- **历史与设置只在本机**：换浏览器就没了，也没有账号体系。
- **「去 AI 味」是概率性的**：禁用词表和口吻样本能显著改善，但不可能保证每条都像本人。
- **网页版摩擦仍然偏大**：这是 MVP 的取舍，最终形态应该是扩展 / 桌面热键。

## Roadmap

- [ ] 浏览器扩展：选中文本浮窗就地替换（覆盖微博 / 知乎 / 小红书网页）
- [ ] 桌面全局热键（Tauri）：覆盖微信 / QQ / 飞书
- [ ] 声音档案：从历史文本自动学习个人口吻（few-shot）
- [ ] 事实核查：自检扩展到可验证的时间/金额/数量
- [ ] 评估集扩充：30 → 100 条真实草稿，出可用性基线

## 隐私

- API Key 只写入浏览器 `localStorage`（关掉「记住 Key」时只写 `sessionStorage`，关标签页即失效）；
- 请求由浏览器直接发往你选择的服务商，本项目没有任何服务器；
- 没有埋点、没有统计、没有第三方脚本；
- 「清除本机保存的所有数据」会一次性清掉 Key、设置和历史。

## License

[MIT](LICENSE)
