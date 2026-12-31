# mini-atoms 架构说明

mini-atoms 在一台主机上常驻两个应用进程。**Next.js 受理请求并提供预览，Node.js Worker 在后台生成、验证和发布应用。** 两者通过 SQLite 协调任务，通过本地文件系统共享版本。浏览器关闭后，已受理的任务仍可继续。

本文描述当前实现。启动与部署见 [README](README.md)，选型依据见[技术决策](docs/decisions/)，迭代过程见[实施与验收记录](docs/plans/)。

## 运行拓扑

```mermaid
flowchart LR
  UI["浏览器 · 工作台"] -->|提交需求、轮询进度| Web["Next.js · 页面与 API"]
  Web -->|创建任务、查询版本| DB[("SQLite")]
  Worker["Node.js Worker"] -->|领取任务、更新进度和版本| DB
  Worker <-->|规划、生成、修复| Model["DeepSeek"]
  Worker <-->|Linux 本机套接字| Executor["systemd 按连接启动执行器"]
  Executor -->|每阶段独立运行| Sandbox["Bubblewrap 编译或浏览器验证"]
  Worker -->|写入候选和版本快照| Disk[("本地项目目录")]
  Disk -->|已发布的构建产物| Web
  Web -->|同端口版本化资源| Frame["工作台内的受限 iframe"]
  Frame <-->|预览就绪、存储消息| UI
  UI <-->|按项目读写| Storage[("浏览器 localStorage")]
```

工作台与 API 位于同一个 Next.js 工程。生成应用使用独立的 [React](templates/react/) 或 [Vue 3](templates/vue/) 模板，均使用 TypeScript，由 Vite 构建为前端资源。每个应用都在浏览器中运行，无需单独的后端或监听端口。

项目的 `framework` 字段决定 Worker 使用的[框架配置](src/server/lib/framework.ts)。[受理服务](src/server/services/project.service.ts)从首次需求识别明确的框架指令，在创建事务中写入 `react` 或 `vue3`。历史项目和未指定框架的新项目使用 React。相互冲突的框架或不支持的主版本在任务创建前拒绝。Worker 领取任务后按项目读取配置，未知值在模型调用前停止。

工作台不常驻显示框架。追加需求沿用原框架，明确要求切换时返回 `FRAMEWORK_CHANGE`，保留输入和原预览，不写入对话、任务或用量。

两套模板都先接收工作台的存储快照，再加载业务组件。Vue 入口通过 `app.config.errorHandler` 捕获组件错误，等待首次渲染更新完成后才报告就绪。接入进度见 [F1 计划](docs/plans/011-multi-framework.md)。

## 请求与任务生命周期

一次用户提交对应一个 `Job`，一个 Job 可以拆成多个有序的 `Task`。Task 完成表示该项文件已交付，整个应用仍须统一验证。

| [项目接口](src/app/api/projects/) | 行为 |
| --- | --- |
| `GET /api/projects` | 按最近更新时间列出当前游客的项目 |
| `POST /api/projects` | 创建项目并提交首次需求 |
| `POST /api/projects/:id/jobs` | 以当前发布版本为基线提交修改 |
| `GET /api/projects/:id` | 返回对话、活动任务、最近结束的任务和当前版本，供工作台轮询与重开 |
| `POST /api/projects/:id/versions/:versionId/restore` | 校验历史来源及确认时的发布基线，成功返回 202 和恢复任务标识 |
| `POST /api/projects/:id/versions/:versionId/failure` | 上报预览启动失败，服务端核验后决定是否回退 |

恢复任务将历史来源记入 `Job.restoreFromVersionId`，确认时的发布版记入 `Job.baseVersionId`。两者均通过项目与版本联合外键约束。恢复不追加用户需求，也不调用模型。详见[决策 026](docs/decisions/026-restore-job.md)。

普通生成的[受理事务](src/server/services/project.service.ts)核对游客归属、活动任务与项目额度，保存用户消息和排队任务。成功返回 HTTP 202 和项目、任务 ID。同项目已有活动任务时返回 409，项目不存在或无权访问时返回 404。

[Worker](src/server/workers/main.ts)按创建顺序查找任务，仅当状态仍为 `queued` 时才能原子更新为 `running`。工作台读取持久化状态，刷新或重开不会再次提交需求。

[恢复分支](src/server/workers/generation.ts)在读取对话和调用模型前识别恢复来源。核对同项目的成功来源和发布基线，按项目框架复制源码到独立候选。重新执行类型检查、构建和浏览器验证，不沿用旧构建产物，不自动修复。发布事务复核来源状态、任务、框架和基线，新增版本并写入恢复说明。恢复版的后续修改沿用发布快照，恢复任务没有生成规格和子任务。预览启动失败时回到恢复前的发布版。下表描述普通生成进度。

| 进度 | 对应事件 |
| --- | --- |
| 0%–10% | 请求已入队，Worker 领取并准备源码 |
| 20% | 规划与自动纠正 |
| 40%–70% | 按已完成的子任务数推进，全部交付并复核后到 70% |
| 72%–98% | 类型检查、构建、浏览器验证、必要的修复与发布 |
| 99% | 服务端已保存版本，Job 为 `succeeded`，无需等待用户在线 |
| 100% | 工作台收到目标预览的就绪信号，仅在浏览器显示 |

进度反映执行阶段。模型请求、工具读取和重试期间百分比可能保持不变。无法继续时，Worker 将 Job 和运行中的 Task 标为 `failed`，工作台显示停止原因。首次生成失败时不展示候选页面，修改失败时原版仍可操作。

## Agent 如何生成和修改应用

1. **建立候选副本。** 首次生成复制固定模板，后续修改复制当前发布版本。每个 Job 独占候选目录，模型只能写入允许的业务源码路径。
2. **规划并校验。** [规划器](src/server/agent/planning.ts)根据用户需求、源码接口摘要和可用的上版 SPEC 生成交付说明、应用规格和任务列表。校验结构、规模、文件操作及依赖顺序，全部通过后才保存 SPEC 和任务。每轮最多 5 项任务，含修复最多变更 8 个不同文件。
3. **逐项生成。** [执行器](src/server/agent/generate.ts)从数据库领取首个未完成项，为它创建独立会话。模型先获得本轮规格、任务和相关接口摘要，再按需列目录、读文件或搜索。只读快照包含候选业务源码、允许读取的模板内容、`SPEC.md` 和按任务表生成的 `plan.json`。
4. **核对交付。** 每项提交计划内变更文件的完整内容。漏交、多交或空文件会被拒绝。写入后通过[检查点](src/server/agent/task-checkpoint.ts)复核源码、计划、前序成果和版本基线。只有其他源码仍与预期一致时，才允许还原当前项的部分写入。

### 候选文件与组件接口

[文件规则](src/server/agent/files.ts)、[只读工具](src/server/agent/read-tools.ts)和检查点按项目框架限定可访问路径。Vue 允许修改 `src/App.vue`、`src/styles.css`、`src/components/` 下的 Vue 组件及 `src/composables/`、`src/utils/` 下的 TypeScript 文件。入口、存储和基础样式只读，依赖仅展示摘要。恢复前重新核对框架与版本基线。

[源码索引](src/server/agent/source-index.ts)用 Vue 单文件组件解析器和 TypeScript 提取导入、参数与事件。索引不执行组件代码，也不沿导入路径读取文件。单个文件的摘要最多 1,500 字符，无法完整提取时提示子任务按需读取源码。

[规划与生成提示词](src/server/agent/prompts.ts)、[规划协议示例](src/server/agent/protocol.ts)和[自动纠正提示](src/server/agent/plan-feedback.ts)使用项目对应的入口和文件规则。首次生成必须修改该框架的应用入口，追加需求可以只修改子组件。工具会话重建时重新读取项目框架，沿用原有工具次数和项目额度。Vue 组件由构建器复核脚本、模板和资源引用。

### 额度与恢复

Worker 通过 OpenAI Node.js SDK 非流式调用 DeepSeek。规划和代码生成关闭思考，验证失败后的修复开启思考。下列限制分别控制请求大小、模型支出与自动恢复次数。

| 范围 | 当前规则 |
| --- | --- |
| [项目额度](src/server/services/usage.service.ts) | 每应用默认累计 100,000 Token。受理及每次请求前检查已知用量。缺失用量记为未知，额度不能保证实际账单严格封顶。 |
| [单次请求](src/server/agent/attempt.ts) | 序列化输入最多 200,000 个 JavaScript 字符。规划输出最多 4,096 Token，生成和修复最多 16,384 Token，均受剩余额度限制。 |
| [规划纠正](src/server/agent/plan-feedback.ts) | 首个校验错误转为固定提示，替换上次反馈，重新提交完整计划。首次截断允许精简一次，再次截断停止。网络与输出重试共享默认两次重试机会。 |
| [子任务恢复](src/server/agent/tool-loop.ts) | 每项最多执行 15 次工具调用。空正文或连续 3 轮读取无新信息时，检查点通过且预算允许才重建当前会话，最多一次。已完成项、工具计数和用量保留。 |

子任务恢复占用一次重试，恢复后必须重新读全待修改文件。生成或修复输出截断时直接停止。自动恢复期间只展示进度，不要求用户重新提交。上述恢复依赖当前 Worker 的内存检查点，无法在进程退出后续跑。

<a id="b6-验证与恢复边界"></a>
## 验证、发布与预览回退

**构建模式。** [Worker](src/server/workers/generation.ts) 在首次模型请求和恢复构建前检查[运行条件](src/server/agent/build.ts)。服务器默认走[固定套接字](src/server/sandbox/connection.ts)，由 systemd 按连接启动独立执行器。编译阶段只传受限业务源码，浏览器阶段只传已封存的产物，两个阶段分别由 Bubblewrap 隔离。可信 macOS 可显式配置 local，复用编译入口、产物检查和浏览器验证。配置错误、执行器故障、超限或断连会停止任务，不自动切换模式。参见[决策 027](docs/decisions/027-build-sandbox.md)。

**执行与回收。** Linux 的[套接字单元](deploy/systemd/mini-atoms-sandbox.socket)只允许一个并发连接。每个[服务实例](deploy/systemd/mini-atoms-sandbox@.service)先核验限额，再接收本阶段输入。Worker 只在请求尚未发出且握手未收到任何字节时有限重连。连接中断后执行器终止子进程，systemd 负责整组回收。Worker 在预检和每个阶段结束时等待管理员脚本移除[实例标记](deploy/systemd/mini-atoms-sandbox-guard)。最多等待 10 秒，无法确认清理时禁止修复或发布。编译、封存、浏览器验证和复核共用 120 秒截止时间。Web 直接读取已发布文件，旧版预览不依赖执行器。Linux 上的实际授权、资源控制和回收效果见[验收记录](docs/plans/013-build-sandbox.md#验收记录)。

**验证。** [构建器](src/server/agent/build.ts)按项目框架选择平台维护的模板与依赖，只将候选业务文件写入临时工程。Vue 文件须包含 `<script setup lang="ts">` 与 `<template>`。构建器先解析组件，检查脚本导入与模板资源，拒绝外部块、预处理器、样式块和自定义块。React 用 `tsc`，Vue 用 `vue-tsc`，通过后再运行 Vite 构建和 Playwright 启动验证。浏览器通过内存拦截加载候选资源，检查资源加载、启动异常、挂载信号和可见内容。验证使用独立数据。表单提交、金额计算等业务正确性仍须单独验收。

**发布前复核。** [版本服务](src/server/services/version.service.ts) 在新版本目录复制完成后，对比本轮业务源码字节和已验证产物的文件清单、摘要。核对成功后才进入短事务，复核运行中的任务、框架、来源和基线。失败时移除未发布副本。

**修复。** 只有明确的应用错误可进入修复。 [验证流程](src/server/agent/verify.ts)向模型提供本轮 SPEC、有限诊断、相关文件正文和其他接口摘要。优先选择诊断命中的业务文件。诊断未命中文件时，使用当前框架的 App 组件，构建错误还会提供业务样式。修复不能覆盖未提供正文的已有文件。默认最多修复两轮，每次都从类型检查重新开始。

**发布。** 先复制完整快照，再在[短事务](src/server/services/version.service.ts)中检查任务完成状态和版本基线，创建版本、更新当前版本指针并保存交付说明。若基线已变，候选不能覆盖当前版本。

**版本记录。** [项目详情](src/server/services/project.service.ts)按项目查询关联任务成功的版本，交付消息仅补充说明。工作台根据发布指针标记「已发布」，根据已挂载的预览版本 ID 标记「正在查看」。启动失败回退后，失败版本从列表移除。

**历史试用。** 选择历史版本只改变工作台的预览目标。按[决策 025](docs/decisions/025-history-preview.md)隔离历史窗口的存储写入。历史版本加载失败时保留原画面，不调用发布失败接口。返回当前版时重新查询发布指针。

**预览切换。** [工作台](src/components/workspace/PreviewPanel.tsx)保留旧 iframe，直到新窗口发送 `mini-atoms:ready`，再切换画面并显示交付说明。启动报错或 15 秒未就绪时，在线状态下重载一次。重试后若超时，工作台再请求预览 HTML，只有请求成功或返回 404 才上报。离线或网络中断时不触发回退。

**回退。** 服务端只接受当前游客、项目和当前版本匹配的回退请求。回退后恢复基线指针，首次发布则清空指针。失败版本留存，关联 Job 改为 `failed`，该版本资源停止提供。

## 数据归属与访问边界

| 位置 | 内容与用途 |
| --- | --- |
| [SQLite](prisma/schema.prisma) | 默认 `data/mini-atoms.db`。保存游客、项目、消息、任务、版本和模型用量。每次模型请求在同一条 `UsageLog` 上补记诊断，避免重复统计用量。 |
| [项目目录](src/server/lib/project-files.ts) | 默认 `data/projects/<projectId>/`。按 Job 分隔 `metadata/` 中的规格和 `candidates/` 中的候选源码，按版本在 `versions/` 保存源码与 `dist/`。 |
| [浏览器存储](src/components/workspace/previewStorage.ts) | 工作台按项目代理 localStorage，同项目的正式版本共用数据，历史试用只读入副本。账目等业务数据不在平台备份中。待挂载窗口的写入暂存，旧版有新写入时重新加载新版，避免覆盖。 |

- **身份与资源。** 服务端通过有效期 30 天、访问时续期的 HttpOnly Cookie 识别游客。预览 HTML 校验游客身份，脚本和样式使用绑定项目与版本的一小时签名路径。不要分享签名链接。平台保存版本记录，当前界面仅展示可用版本。
- **浏览器隔离。** iframe 允许脚本及表单事件，不授予同源权限。[内容安全策略](src/shared/preview.ts)禁止表单外发。工作台校验消息来源窗口，按绑定项目处理读写。
- **服务端隔离。** 模型密钥仅供 Worker 使用，构建子进程只接收必要环境变量。需求与必要项目内容会发送给模型服务。诊断不存完整模型响应、思考正文或密钥。

## 运行限制

当前适合可信用户单机使用。Web 与 Worker 必须共享数据库和持久化项目目录，升级前应等待运行中的任务结束。跨标签页并发写入、应用业务数据迁移和版本清理策略仍需另行处理。

macOS 本地模式缺少操作系统级构建隔离。宿主仍负责有限源码索引，Web 和 Worker 仍共用账号。面向不受信任的公网用户前，仍需完成 Linux 构建隔离及资源回收验收，补齐访问控制、请求限流和平台级费用保护。
