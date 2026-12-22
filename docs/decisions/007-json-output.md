# 007 · 模型返回 JSON 结构化结果

**状态** 已采纳 · 2026-12-21。后续[决策 014](014-task-generation.md)已更新规划结果与校验范围，G4 已接入。

[两阶段生成流程](006-code-generation.md)需要平台读取计划并提取源码。优先选择可直接解析、能表达多文件结果且无需补丁引擎的格式。

| 方案 | 优势 | 代价 |
| --- | --- | --- |
| A · Markdown 代码块 | 方便人工阅读 | 文件名、解释文字和嵌套代码块容易干扰解析 |
| B · JSON Output（已选） | 模型提供格式约束，平台可解析和逐项校验 | 源码换行和引号需转义，截断可能导致整批不可用 |
| C · XML 标签 | 文件边界直观，可用 CDATA 包裹源码 | 要处理特殊字符与标签闭合 |
| D · Unified Diff | 局部变更输出短 | 需匹配基线并处理补丁冲突 |
| E · Function Calling | 每次操作可单独校验 | 需维护工具定义和执行循环 |

## 已确定的处理原则

规划与代码生成都采用 JSON Output。按照 [DeepSeek JSON Output 文档](https://api-docs.deepseek.com/guides/json_mode/)，请求指定 `response_format: {"type":"json_object"}`，提示词明确要求 JSON 并给出示例，预留足够输出空间。

平台先检查空白、截断和解析错误，再检查业务字段、路径和内容。整批通过后才写入隔离目录。即使 JSON 合法，也要独立验证应用能否运行。错误按[自主容错原则](004-generation-isolation.md)处理。

## 协议一 · 需求分析与有序任务

当前 Worker 使用 [G2 规划协议](../plans/004-task-generation.md)的 spec 和 tasks，以及 [C1](017-generation-complexity.md) 新增的必填 delivery。本轮说明用 scope 表示计划范围，用 simplified、deferred、limitations 三个数组分别说明简化、延后和能力限制，无内容用空数组。该说明不写入 SPEC 和任务表。每个任务包含编号、目标、验收条件、依赖和 1–3 个写入文件，依次调用独立会话交付协议二。具体结构见[协议定义](../../src/server/agent/protocol.ts)。

### 早期 B5 文件计划（保留用于单独的模型测试）

第一次调用返回需求摘要和文件清单。以“给已有按钮加上蓝色样式”为例，假设 App.tsx 已存在，button.css 尚不存在。

```json
{
  "summary": "将按钮改为蓝色，保留点击行为",
  "files": [
    {"path": "src/App.tsx", "action": "modify", "description": "引入按钮样式"},
    {"path": "src/components/button.css", "action": "create", "description": "设置按钮背景和文字颜色"}
  ]
}
```

`summary` 概括本次需求。每项包含相对项目根目录的路径、操作和职责说明。操作为 `create`（新增）或 `modify`（修改已有文件），以候选目录中的实际文件为准。首次生成时，模板自带的占位文件也属于已有文件。平台读取相关源码和必要依赖，连同计划交给第二次调用。

## 协议二 · 代码生成与自动修复

每项只需返回路径和文件完整内容。假设原按钮点击后显示提示，生成结果可以写成以下形式。

```json
{
  "files": [
    {"path": "src/App.tsx", "content": "import './components/button.css'\nexport default function App() { return <button onClick={() => alert('已点击')}>点击</button> }"},
    {"path": "src/components/button.css", "content": "button { background: #185abc; color: white; }"}
  ]
}
```

平台将校验通过的完整内容写入候选目录。未返回的文件保持原样，协议不包含删除操作。验证失败时，平台提供错误信息和候选源码，修复调用复用协议二，只返回需要修复的文件，随后重新验证。

## 协议校验

按[决策 010](010-platform-development.md)使用 Zod 校验两套协议。文件范围、完整性校验及有限重试见[决策 013](013-candidate-files.md)。进度、用量和验证结果由平台依据实际执行情况记录。
