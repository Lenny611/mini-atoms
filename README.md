# mini-atoms

用自然语言创建可交互的 Web 应用。描述你想做的工具，Agent 会规划任务、生成代码、构建并验证应用。你可以直接操作工作台里的应用预览，再通过对话继续修改。

> **适用范围**　适合个人使用或可信团队单机试用。生成的是 React + TypeScript 前端应用。当前构建环境缺少操作系统级隔离，请勿直接向不受信任的公网用户开放。

## 快速开始

需要 Node.js 22.12 及以上、npm 和 Chromium。推荐使用 [`.nvmrc`](.nvmrc) 指定的版本。已有本机 Chrome 时可按[环境说明](docs/environment.md)选择浏览器，跳过 Chromium 安装。

```bash
git clone https://github.com/Lenny611/mini-atoms.git
cd mini-atoms
npm ci
npm ci --prefix templates/react
npm run db:generate
npm run db:migrate
npx playwright install chromium
```

启动前在当前终端设置环境变量 `DEEPSEEK_API_KEY`。如果尚未配置，可在 Bash 或 Zsh 中运行以下命令，输入密钥后按回车。输入不会回显，密钥仅在当前会话及其子进程中生效。

```bash
read -rs DEEPSEEK_API_KEY
export DEEPSEEK_API_KEY
```

**真实模型调用会产生费用。** Worker 启动后会处理队列中的任务，并把需求和必要的项目内容发送给 DeepSeek。请勿提交密钥或在需求中包含敏感信息。

```bash
./mini-atoms.sh start
./mini-atoms.sh status
```

打开 [http://127.0.0.1:3000](http://127.0.0.1:3000)。用 `./mini-atoms.sh stop` 停止服务。若进度一直为 0%，先检查 Worker 是否运行，再查看 `out/dev/worker.log` 和 `out/dev/web.log`。

[开发脚本](mini-atoms.sh)已在 macOS 验证。也可在两个终端分别执行 `npm run dev` 和 `npm run worker`。只启动 Web 时任务会留在队列中。

## 创建和修改应用

点击侧栏的「新建应用」回到首页，或在「我的应用」里切换项目。窄屏下通过左上角菜单打开侧栏。切换项目不会取消已提交的生成任务。

首页提供「待办清单」「预算账本」「学习计划」三个需求示例。点击示例只会填入可编辑的文字，已有草稿时会先询问是否替换。点击「开始创建」或按 Enter 才会提交需求，Shift+Enter 可换行。

工作台在桌面上并排显示对话和预览，手机上对话在上、预览在下。[查看两页的桌面和窄屏截图](docs/design/README.md)。

| 工作台操作 | 结果 |
| --- | --- |
| 在对话框发送修改需求 | 启动新的生成任务。旧版仍可操作，新版就绪后才切换并显示 100%。 |
| 打开「版本记录」 | 按从新到旧的顺序查看交付说明。能确认预览对应的版本时，列表会标出「当前预览」。暂不支持手动切换或回滚。 |
| 切换桌面或手机预览 | 调整显示宽度，手机预览最宽 390px。表单中尚未提交的内容会保留。 |
| 点击「刷新预览」 | 重新加载当前应用。已保存到浏览器的数据会保留，未提交的内容可能丢失。刷新失败时仍可操作原预览。 |

查看版本、切换尺寸和刷新预览都不会创建生成任务或调用模型。

## 试用一个记账应用

1. 在首页输入「做一个记账应用，能按类别记录支出并显示总额」。
2. 在预览中记录餐饮 25 元、交通 5 元，确认合计为 30 元。再发送「增加按类别统计，保留已有账目」。
3. 新版就绪后返回首页，从「我的应用」重新打开记账应用，确认两笔记录仍在，且分类金额正确。

关闭页面不会取消已受理的任务。Agent 会自动纠正不合格的计划，尝试修复构建或运行错误。无法继续时，工作台会说明原因。浏览器启动验证无法覆盖所有业务操作，交付前请实际走一遍关键流程。

## 数据与额度

| 项目 | 当前行为 |
| --- | --- |
| 游客身份 | 通过有效期 30 天、访问时续期的 Cookie 识别。清除 Cookie 或过期后无法通过原身份访问项目。请保持使用同一浏览器和地址。 |
| 项目与版本 | SQLite 保存项目、对话、任务与用量，磁盘保存源码及构建产物。工作台根据对话中的交付说明展示版本记录，尚无用量面板。 |
| 应用业务数据 | 账目等数据由工作台按项目保存在当前浏览器。清除站点数据可能丢失记录。暂不支持云端备份和跨设备同步。 |
| 模型费用 | 默认使用 `deepseek-flash`。每应用累计额度默认 100,000 Token，通过 `PROJECT_TOKEN_LIMIT` 调整。重试和修复也计费，按已知用量检查，无法保证账单严格封顶。 |

## 单机部署

以下配置用于可信环境，尚未完成生产验收。先停止本地开发服务，完成依赖安装、浏览器准备和数据库迁移。保留平台与模板的开发依赖，Worker 构建生成应用时仍需使用它们。

```bash
npm run check
npm run build
npm run build:worker
```

从仓库根目录分别启动两个常驻进程。Next.js 提供页面、API 和同端口预览，Worker 串行处理生成任务。

| 进程 | 启动命令 |
| --- | --- |
| Web | `env -u DEEPSEEK_API_KEY npm start -- --hostname 127.0.0.1` |
| Worker | `node out/worker/server/workers/main.js` |

- 仅向 Worker 注入模型密钥。两个进程共用同一数据库、项目目录和额度配置。默认数据库为 `data/mini-atoms.db`，项目文件在 `data/projects/`。自定义路径时，设置 `DATABASE_URL=file:/绝对路径/mini-atoms.db` 和 `MINI_ATOMS_DATA_ROOT=/绝对路径/数据目录`。迁移命令使用相同的数据库地址。
- 持久化并一起备份数据库和项目目录。服务端备份不含浏览器中的账目等业务数据。升级前先停止接收新请求，等待当前任务结束。Worker 异常退出后，运行中的任务尚不能自动续跑。
- 开放公网前还需隔离生成代码的构建与执行环境，补齐访问控制、请求限流和平台级费用保护。详见[架构与运行边界](Architecture.md)。

## 开发文档

[环境与测试](docs/environment.md) · [开发代理指南](AGENTS.md) · [开发规范](docs/standards/) · [工作台设计](docs/design/README.md) · [技术决策](docs/decisions/) · [实施与验收记录](docs/plans/)
