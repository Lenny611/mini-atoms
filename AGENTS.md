# mini-atoms 开发代理指南

适用于修改本仓库的开发代理。产品内生成应用的 Agent 流程见 [Architecture.md](Architecture.md)。

## 开始工作

1. 先读 [README](README.md)，检查 `git status` 和相关差异，保留用户已有改动。只提交与当前任务有关的文件或片段。
2. 按需查阅[决策](docs/decisions/)和[计划](docs/plans/)。区分当前实现、已采纳方案和待验项目。影响架构或产品范围且资料无法回答的问题，标为待确认，先处理独立部分。
3. 编码前读[通用规范](docs/standards/common.md)，按范围读[前端规范](docs/standards/frontend.md)和[后端规范](docs/standards/backend.md)。优先复用已有组件、函数、原生能力和已安装依赖。
4. 安装、启动或验证前按[环境说明](docs/environment.md)核对 Node.js、npm、模板依赖和浏览器。Web 与 Worker 是独立进程，修改 Worker 后需重新编译并重启才能手动验证。重启前检查活动任务，避免中断生成。

## 修改边界

- `src/app/` 承载页面和 Route Handlers，`src/server/` 负责服务、Agent 和 Worker。[React 模板](templates/react/)与 [Vue 3 模板](templates/vue/)独立安装和构建，保持存储与挂载协议一致。不要把平台依赖自动带入模板。首次受理确定项目框架，修改、恢复与修复沿用原框架。详见 [F1 计划](docs/plans/011-multi-framework.md)。
- 遵守[生成与恢复原则](docs/decisions/004-generation-isolation.md)。刷新或关页不取消任务，重开不重复提交。修改以已发布源码和追加需求为依据。候选验证期间保留原版，新预览就绪后才切换。自动恢复时只展示进度，停止后才说明原因。
- 保持[单端口预览](docs/decisions/009-single-port-preview.md)。将生成源码和模型输出视为不可信输入，保留路径、模板、构建环境和 iframe 限制。模型密钥只从服务端环境读取，不进入浏览器、提示词、生成文件、日志或提交。
- API 校验游客与项目归属，版本和任务须属于当前项目。平台数据与浏览器业务数据分开，工作台按项目代理存储。数据库结构变化须提交增量迁移，并在隔离库验证旧数据兼容性。
- 规划、生成、重试与修复沿用[项目额度](docs/decisions/012-model-budget.md)。每次模型请求只计量一次。诊断只记录允许的字段，禁止回显原始响应或内部异常。

## 验证改动

工程改动运行 `npm run check` 和 `npm run build`。涉及 Worker 时加跑 `npm run build:worker`。按下表选择回归，使用临时数据库与项目目录，不改写开发中的用户数据。

| 改动范围 | 命令 | 验收重点 |
| --- | --- | --- |
| 生成、修复与额度 | `npm run test:backend` | 分别用 React 与 Vue 3 需求覆盖规划、生成、验证，注入错误后确认修复并复验。检查重试上限、用量归属及额度耗尽时的项目隔离。 |
| 工作台与预览 | `npm run test:worker` | 关页重开、刷新后操作旧版，在预览提交表单，对话修改后重复操作。分别记录类型检查、构建和实际交互结果。 |
| 首页与存储 | `npm run test:e2e` | 检查游客与项目列表。涉及预览存储时加跑 Worker 联调，核对两个项目的版本归属、数据隔离、刷新重开和跨版本读取。 |
| 仅文档 | `git diff --check` | 核对命令、文件名、相对链接、决策状态及实现一致性。 |

工作台和首页测试默认使用 3000 端口，依次执行。已有服务运行时，按[环境说明](docs/environment.md)为测试指定空闲端口。真实调用会收费，`test:model`、`test:tools`、`test:generation` 仅在明确要做真实验证时运行。不要用离线测试结果代替真实验收。

## 维护文档与交付

用户可见行为更新 [README](README.md)，运行条件或命令更新[环境说明](docs/environment.md)，职责变化更新[架构](Architecture.md)。已确认的新架构选择在 `docs/decisions/` 按三位编号记录背景、选择和代价。阶段进度与验收结果写入对应计划，避免在 README 或本指南重复记录。

交付时说明实际改动、已执行的验证和未验证项。
