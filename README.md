# mini-atoms

mini-atoms 是一个用自然语言创建和修改 Web 应用的平台。用户描述需求，AI Agent 负责分析、规划、生成代码和基础验证。用户在工作台里直接操作生成的应用，再通过对话继续修改。

**当前状态**　[前端 P1–P5](docs/plans/001-frontend.md)和[后端 B1–B6](docs/plans/002-backend.md)已接入。游客可提交需求、查看项目、刷新或重开工作台。Worker 已接入[按任务生成](docs/decisions/014-task-generation.md)，一次规划后将[任务清单写入 SQLite](docs/decisions/016-task-persistence.md)，按顺序为各项创建独立会话，全部交付后统一验证、修复和发布。

首次真实联调在代码生成阶段停止。[改造计划](docs/plans/004-task-generation.md)的 G0 已通过单任务真实调用，G1–G4 已通过离线或工作台测试，第二次真实联调在规划阶段耗尽输出额度，现已[关闭规划及重试的思考模式，截断后最多精简一次](docs/decisions/022-planning-retry.md)，完整真实生成待 G5 验收。配置密钥后启动 Worker 会使用真实模型并可能产生费用。未配置时任务停止，工作台显示原因。

候选源码通过类型检查、Vite 构建与浏览器启动验证后才发布。工作台内嵌可交互应用，修改期间保留原版，新版挂载后才显示 100%。历史版本列表和用量统计展示留待 B7、B8。首版 MVP 的开发预算为 6–8 小时。

[生成复杂度限制计划](docs/plans/005-generation-complexity.md)已完成 C1–C4 离线验收和工作台联调。每次规划最多 5 个任务，含修复合计最多变更 8 个不同文件。生成和修复使用本轮 SPEC，不再重复附加用户原文。工作台在预览就绪后显示本版范围，按需列出简化方式、暂未实现的功能和能力限制。

[工具调用控制与任务恢复计划](docs/plans/006-task-recovery.md)已接入 R0 诊断、R1 动态工具循环及 [R1a 模板按需只读](docs/decisions/020-template-read-access.md)。每个子任务最多执行 15 次工具调用，连续 3 轮没有新信息时停止读取。R2 在每项交付后核对候选源码，发生中断时仅清理当前项的部分写入。R3 在子任务收到空正文或连续 3 轮读取无新信息时，核对候选后在原 Job 内自动重建一次当前会话，沿用剩余重试次数、工具次数和项目额度。

[规划自动纠正](docs/plans/007-planning-retry.md)会在校验失败时向模型指出具体错误，要求重新提交完整计划。纠正期间进度保持 20%，修改时可继续操作原版。电子书架真实复测中，首次规划出现路径越界，自动纠正后成功发布。完整交互验收仍待完成。

## 本地开发

先按[本地开发环境](docs/environment.md)安装依赖、准备浏览器并迁移数据库。在已设置 `DEEPSEEK_API_KEY` 的终端中，用[开发脚本](./mini-atoms.sh)管理 Next.js（页面与 API）和后台 Worker。

```bash
./mini-atoms.sh start   # 后台启动
./mini-atoms.sh status  # 查看运行状态
./mini-atoms.sh stop    # 停止两项服务
```

启动后访问 [http://127.0.0.1:3000](http://127.0.0.1:3000)。日志位于 `out/dev/web.log` 和 `out/dev/worker.log`。停止时会等待 Worker 完成当前任务。

## 首版要跑通的体验

以创建记账应用为例。

1. 用户输入“做一个记账应用，可以记支出、查看合计”。
2. Agent 生成应用并进行基础验证。用户在预览里填写金额、提交记录，确认合计随之变化。
3. 用户继续输入“增加按类别统计”。Agent 修改当前应用。用户能在预览里查看分类统计，并继续记账。
4. 用户从项目列表重新打开应用，查看历史版本。在同一浏览器中，已保存的账目应仍可读取。

**验收重点是用户能完成实际操作。** 仅展示页面外观或成功加载预览，无法证明记账流程可用。

## 首版范围

| 功能 | 目标 |
| --- | --- |
| Agent 代码生成 | 分析需求、规划任务、生成或修改代码，执行基础验证并尝试修复错误 |
| 交互式工作台 | 在同一工作台中对话、操作应用、查看修改结果 |
| 项目与版本管理 | 列出已有应用，查看每个应用的版本 |
| 模型与额度管理 | 提供默认模型，按应用限制生成额度并统计模型消耗 |

## 生成与预览原则

关闭或刷新页面不影响已受理的生成任务。修改期间继续运行原版本，新版本通过验证且预览就绪后再切换。Agent 自主处理可恢复异常，仅在无法继续执行时通知用户。详见[生成任务的三条原则](docs/decisions/004-generation-isolation.md)。

## 已确定的技术选型

| 对象 | 选择 | 决策依据 |
| --- | --- | --- |
| mini-atoms 平台 | Next.js、React、TypeScript，后端使用 Route Handlers，Agent 使用 TypeScript | [平台架构](docs/decisions/001-platform-architecture.md) |
| 用户生成的应用 | React + TypeScript 多文件纯前端应用，使用 React Hooks 和浏览器本地存储 | [生成应用架构](docs/decisions/002-generated-app-architecture.md) |
| 工作台预览 | Vite Build 编译，Next.js 单端口提供版本化资源，工作台右侧通过受限 iframe 内嵌应用 | [应用预览](docs/decisions/009-single-port-preview.md) |
| 模型接入 | OpenAI Node.js SDK 直连 DeepSeek V4.1 Flash，非流式，按任务切换思考模式 | [调用方式对比](docs/decisions/005-model-access.md) |
| 代码生成 | 固定模板、分阶段生成、文件级增量修改 | [策略对比与模板建议](docs/decisions/006-code-generation.md) |
| 模型输出 | JSON Output，文件规划与代码生成两套协议 | [格式对比与协议示例](docs/decisions/007-json-output.md) |

浏览器本地保存的是账目等应用业务数据。清除站点数据可能导致记录丢失。首版不提供业务数据的云端备份、跨设备同步或多人共享。首版本地运行采用 SQLite 存平台数据、本地文件系统存源码快照、工作台按项目代理 localStorage 读写。详见[固定模板与本地运行方案](docs/decisions/008-template-and-local-runtime.md)。

## 平台开发规范

- [通用规范](docs/standards/common.md)规定复用顺序、共享类型和提交前检查。
- [前端规范](docs/standards/frontend.md)说明 shadcn/ui、Tailwind CSS 和 Lucide React 的使用及工作台状态管理。
- [后端规范](docs/standards/backend.md)说明 Prisma、SQLite 和 Zod 的职责、业务接口与后台任务约定。

## 开发文档

- [前端布局与实现说明](docs/design/README.md)包含首页和工作台设计图、交互流程与验收场景。
- [架构说明](Architecture.md)涵盖各部分职责、生成与修改流程、数据边界和待定问题。
- [开发代理指南](AGENTS.md)说明修改仓库时应遵守的项目约定和验证要求。
