# 005 · DeepSeek 调用方式、响应方式与思考模式

**状态** 已采纳 · 2026-12-21。后续[决策 014](014-task-generation.md)已更新思考模式，G1 已实施。

首版只接入一个默认模型，先验证生成链路。平台需要获得完整的文件结果和每次调用的用量，用户通过工作台查看任务进度。

## 调用方式

| 方案 | 适用场景 | 本项目的取舍 |
| --- | --- | --- |
| A · 原生 fetch | 直接控制请求参数，无额外 SDK | 需自行封装响应类型、错误处理和用量读取 |
| B · OpenAI Node.js SDK（已选） | 通过兼容接口调用 DeepSeek | 可直接使用 TypeScript 客户端，平台保留执行流程控制权。需验证供应商扩展参数的类型适配 |
| C · Vercel AI SDK | 多模型适配、流式交互及工具编排 | 首版暂时用不到这些抽象，需额外验证适配层 |
| D · LangChain.js / LangGraph.js | 多步骤工具调用和复杂状态编排 | 引入工作流设计成本。先跑通实际任务再评估 Harness |

平台服务端使用 OpenAI Node.js SDK 调用 DeepSeek 官方 Chat Completions 接口。按[官方接入文档](https://api-docs.deepseek.com/zh-cn/)，基地址为 `https://api.deepseek.com`，模型 ID 为 `deepseek-flash`，决策时对应 DeepSeek V4.1 Flash。该名称可能随官方升级指向新版本。密钥仅由平台服务端读取。

## 响应方式

| 方案 | 优点 | 代价 |
| --- | --- | --- |
| 流式 | 可提前展示部分文字 | 文件写入前仍需拼接和校验完整 JSON，还要处理中断 |
| 非流式（已选） | 一次接收完整结果，便于解析和计量 | 等待模型完成后才能处理该阶段的内容 |

首版对首字延迟要求较低，调用设置 `stream: false`。工作台百分比来自平台任务阶段，独立于模型响应方式。任务在页面关闭后仍应继续，见[决策 004](004-generation-isolation.md)。

## 思考模式

按[官方思考模式说明](https://api-docs.deepseek.com/zh-cn/guides/thinking_mode/)，Chat Completions 使用 `thinking.type` 切换模式。

| 调用阶段 | 模式 | 理由 |
| --- | --- | --- |
| 需求分析与任务规划 | 默认 disabled | [结果不合格后开启思考重试](018-planning-thinking.md) |
| 首次代码生成 | disabled | 将分析集中在规划阶段 |
| 简单样式修改的代码生成 | disabled | 对只涉及颜色、间距等变更优先控制等待时间 |
| 复杂功能修改 | disabled | 按规划输出代码，保留输出空间 |
| 自动修复 | enabled | 结合错误和源码定位原因 |

简单样式修改仍按正常流程规划。分类规则见[决策 013](013-candidate-files.md)。按应用记录各次调用返回的 usage，包含修复与重试时可获得的用量。限额、重试和用量缺失处理规则见[决策 012](012-model-budget.md)。
