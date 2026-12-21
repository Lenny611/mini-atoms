# 后端开发规范

遵循[通用规范](common.md)。平台使用 Next.js Route Handlers、TypeScript、Prisma、SQLite 和 Zod。项目目录和表的职责见[本地运行方案](../decisions/008-template-and-local-runtime.md)。

## 分层与复用

| 位置建议 | 职责 |
| --- | --- |
| src/app/api | Route Handler 校验请求、识别游客、检查访问权限并返回 HTTP 响应 |
| src/server/services | 负责项目归属、任务受理、版本发布和额度规则，供 API 和 Worker 共用 |
| src/server/agent | 组织上下文、规划、生成、验证和修复 |
| src/server/workers | 领取已持久化任务，调用服务并记录进度 |
| src/server/lib | 集中维护 Prisma 客户端、模型客户端、文件和构建工具的配置 |

通过 Prisma 操作 SQLite，结构变更保留迁移记录。涉及项目归属的查询必须限定访问范围。用短事务或原子条件更新保护任务领取和版本切换，模型调用、构建和浏览器验证放在事务外。避免为每张表重复封装通用 CRUD。

文件操作用 node:fs/promises，路径用 node:path，ID 用 crypto.randomUUID。执行构建优先使用固定命令和参数，按需使用 execa。需要结构化日志时可用 Pino，记录项目、任务、阶段、耗时和错误类别。不得记录密钥、完整源码或用户隐私数据。

## 业务 API 契约

前后端共享以下响应约定，预览 HTML、脚本和样式按原资源类型提供。错误码供程序判断，消息供用户阅读。

```json
{"success":true,"data":{"projectId":"p1","jobId":"j1"}}
```

```json
{"success":false,"error":{"code":"JOB_ACTIVE","message":"该应用已有生成任务正在执行。"}}
```

| HTTP 状态 | 用途 |
| --- | --- |
| 200 / 201 / 202 | 查询或操作成功 / 创建资源 / 已受理后台任务 |
| 400 / 403 / 404 | 输入无效 / 无权访问 / 资源不存在 |
| 409 / 429 / 500 | 当前状态冲突 / 请求过频 / 服务内部错误 |

任务受理后返回 202 和任务标识。查询任务成功时，即使任务已停止，也用 200 返回真实任务状态和可公开的停止原因。不要将内部异常堆栈返回浏览器。

## 生成与发布

1. 受理前检查项目归属、预算和活动任务。持久化成功后返回，后台执行独立于浏览器连接。
2. 复用 OpenAI Node.js SDK 调用 DeepSeek，按[模型决策](../decisions/005-model-access.md)配置。每次调用均检查预算并记录可获得的用量。请求重试由一个层级负责。若用 p-retry 统一控制，关闭同一请求的 SDK 自动重试。
3. 用 Zod 分别校验[规划和代码协议](../decisions/007-json-output.md)。另行检查可写范围、路径越界、重复路径和符号链接。整批通过后只写候选目录。
4. 单独执行类型检查、Vite Build 和浏览器验证。通过 Playwright 等工具验证挂载与关键交互，测试数据不得改写用户数据。可恢复问题自动修复并复验。
5. 按[预览决策](../decisions/009-single-port-preview.md)切换版本，保证刷新时仍能加载可用版本。任务无法继续时说明原因，保留上一次成功结果。

改动后重点验证越权请求、重复受理、模型输出异常、构建失败和预算耗尽等路径。具体额度及重试上限遵循后续确认的业务规则。
