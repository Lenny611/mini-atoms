# mini-atoms 本地开发环境

本文记录 mini-atoms 平台工程的开发环境。Node.js 版本以 `.nvmrc` 为准，脚本和最低版本见 `package.json`，依赖锁定版本见 `package-lock.json`。

## 环境要求与实测版本

项目要求 Node.js 22.0.0 或更高版本，使用 npm 管理依赖。建议与下表中的实测版本保持一致。操作系统和架构仅记录本次验证环境。

| 项目 | P1 实测版本 |
| --- | --- |
| 操作系统与架构 | macOS 26.5.2，arm64 |
| Node.js / npm | 22.23.2 / 10.9.8 |
| Next.js / React / React DOM | 16.5.3 / 19.3.1 / 19.3.1 |
| TypeScript | 5.9.3，strict 模式 |
| Tailwind CSS / @tailwindcss/postcss | 4.3.5 / 4.3.5 |
| ESLint / Prettier | 9.39.5 / 3.10.3 |

## 安装与启动

以下命令适用于已包含 P1 工程文件的工作区，在仓库根目录执行。使用 nvm 的开发者首次运行以下命令。已有对应版本的其他 Node.js 环境可跳过 nvm 步骤。

```sh
nvm install
npm ci
npm run db:generate
npm run db:migrate
npm run dev
```

以后打开新终端时，先运行 `nvm use`，再运行 `npm run dev`。如果终端仍显示 Node.js 18，用 `node -v` 和 `npm -v` 确认当前环境。依赖锁文件变更后重新执行 `npm ci`。

默认访问 [localhost:3000](http://localhost:3000)，端口变化时以终端输出为准。B2 需要先完成 SQLite 迁移，无需模型密钥。新游客看到空列表，提交后任务停留在等待执行阶段。按 Ctrl+C 停止服务。

## B1 本地存储

Prisma 和 @prisma/client 使用 6.19.3。首次安装和更新依赖后生成客户端，首次启动或新增迁移后运行 `npm run db:migrate`。默认数据库在仓库根目录下的 `data/mini-atoms.db`，迁移命令自动创建目录和空库，重复运行保留原数据。需要覆盖时，在运行迁移和服务的终端中使用同一个 `DATABASE_URL`，格式为 `file:/绝对路径/mini-atoms.db`。

`data/` 已被 Git 忽略。独立测试使用临时库和目录，完成后清理，不向开发库添加项目。详见 [B1 验收记录](plans/002-backend.md)。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run db:generate` | 根据 Prisma Schema 生成客户端 |
| `npm run db:migrate` | 应用尚未执行的 SQLite 迁移 |
| `npm run test:backend` | 运行后端独立测试，不启动 Web 服务 |
| `npm run check` | 依次执行格式检查、ESLint 和类型检查 |
| `npm run format:check` / `npm run format` | 检查或写入格式，按 `.prettierignore` 跳过 Markdown 等文件 |
| `npm run lint` | 执行 ESLint，警告也会导致检查失败 |
| `npm run typecheck` | 生成 Next.js 路由类型并运行 TypeScript 检查 |
| `npm run build` | 构建生产版本 |
| `npm start` | 启动已完成构建的生产版本 |

## 首页与工作台浏览器测试

先停止占用 3000 端口的开发服务。已安装 Google Chrome 时，运行 `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e`。测试会临时启动本地服务。默认使用 Playwright Chromium，可先运行 `npx playwright install chromium` 再执行 `npm run test:e2e`。测试自动迁移独立临时库并在结束后清理。开发服务串行运行测试，生产构建并行运行。空列表、排队工作台和未知项目截图分别保存到 `test-results/home.png`、`test-results/b2-workspace.png` 和 `test-results/workspace.png`。

先执行 `npm run build`，再运行 `PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_PRODUCTION=1 npm run test:e2e` 可复验生产构建。

## 兼容性说明

- 本机运行 Turbopack 时，CSS 编译进程绑定通信端口失败。平台的 dev 和 build 脚本均显式使用 Webpack。生成应用仍按[单端口预览决策](decisions/009-single-port-preview.md)使用 Vite Build。
- ESLint 9 已停止维护。P1 暂时保留该版本以兼容现有插件，升级前需复核插件的版本要求。
