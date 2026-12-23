# 008 · ECS 单机部署

保留 Alibaba Cloud Linux 3 和现有 2 GiB Swap。用 SSH 管理主机，浏览器直接访问 `http://<公网IP>:3000`。首次试用仅允许可信来源访问，HTTP 流量未加密。遵循[单机运行边界](../../Architecture.md)，不迁移本地项目。密钥由用户单独配置，仅注入 Worker。

| 阶段 | 验收条件 | 进度 |
| --- | --- | --- |
| D1 基础环境 | 普通用户可运行 Node.js、npm 和 Git，数据可读写，目录权限、Swap 和 SSH 重连正常 | 已通过 |
| D2 依赖与兼容性 | 记录部署提交，安装平台与模板依赖，验证模板类型检查、构建及 Chromium 沙箱内交互 | 已通过 |
| D3 生产构建 | 初始化空 SQLite 库并迁移，检查工程、构建 Web 和 Worker，记录内存及 Swap 使用 | 已通过 |
| D4 服务管理 | systemd 分别管理 Web 与 Worker，验证开机自启配置、异常重启及日志 | 已通过 | |
| D5 受限公网访问 | 核对安全组和防火墙，实测 IP 加端口访问、游客身份、API 和隔离环境下的预览 | 已通过 |
| D6 真实验收 | 用户发起创建及修改，检查交互、版本切换、持久化、用量和资源峰值 | 待执行 |
| D7 更新与备份 | 验证更新不打断任务、失败保留原版本，隔离恢复数据库和项目文件 | 待执行 |
| D8 运维文档 | 记录实际环境、部署、回退、恢复及排障步骤 | 待执行 |

## 部署范围与顺序

在 2 核 2 GB ECS 上原生运行 Next.js 和单个串行 Worker。Web 提供页面、API 及[同端口预览](../decisions/009-single-port-preview.md)。两进程共享 SQLite 和本地项目目录。Worker 调用 DeepSeek，通过 Vite 构建应用，再用 Chromium 验证。无需为生成应用单独开放端口。

依次执行 D1–D6（P0），通过真实验收后执行 D7–D8（P1）。D1–D4 分别在服务器上独立验证，D5 开始前后端联调，D6 由用户发起付费调用。每阶段记录实测结果、未通过项及未验证项。

本轮不引入 Docker、Nginx、域名、HTTPS、外部数据库、对象存储或 CI/CD。暂不面向陌生用户开放，不扩展 Worker 并发或实现中断任务自动续跑。

## D1 基础环境初始化

- [x] 核对资源和 Swap，安装 Git、Node.js 和 npm。
- [x] 创建专用系统用户，分配代码、数据、配置和备份目录权限。
- [x] 重新连接 SSH，验证服务用户运行时及目录访问权限。

按 [Node.js 版本文件](../../.nvmrc)和[环境说明](../environment.md)核对运行时。用服务用户在数据目录写入并读回临时文件，验证完成后清理。此阶段不启动应用、不配置密钥、不开放端口。

SSH 重连后，以非登录系统用户 `mini-atoms` 在精简环境中运行 Node.js v22.23.2、npm 10.9.8、Git 2.43.7 均成功。Node.js 官方安装包通过 SHA256 校验，Node.js 和 npm 入口位于 `/usr/local/bin`。Swap 已启用 2 GiB，磁盘剩余约 31 GiB。

| 目录 | 属主与权限 | 验收结果 |
| --- | --- | --- |
| `/opt/mini-atoms` 及其 `releases/` | `root:mini-atoms 0750` | 服务用户可访问、不可写 |
| `/var/lib/mini-atoms` 及其 `projects/` | `mini-atoms:mini-atoms 0700` | 两处临时读写与清理均通过，前者兼作服务用户主目录 |
| `/etc/mini-atoms` 和 `/var/backups/mini-atoms` | `root:root 0700` | 仅管理员可访问 |

## D2 项目依赖与兼容性

- [x] 获取 GitHub `main`，记录目标提交和部署目录，核对实际提交。使用独立可写构建目录，发布目录保持管理员控制。
- [x] 执行 `npm ci` 和 `npm ci --prefix templates/react`，保留两套开发依赖。
- [x] 安装与项目 Playwright 匹配的 Chromium 和 Linux 依赖，确认服务用户能找到浏览器。
- [x] 分别执行 `npm run typecheck --prefix templates/react` 和 `npm run build --prefix templates/react`。

**验收**　两套依赖安装、模板类型检查及 Vite 构建分别通过。以服务用户启用 `chromiumSandbox: true` 启动浏览器，在本地测试页输入、点击并读回预期结果。记录实际浏览器版本及兼容性处理，不调用模型。

**实测记录**　GitHub `main` 为 `74c663316f836f7628cbc130de57909458c62056`。ECS 直连 GitHub 拉取超时，改用本地 `git archive` 从该提交导出源码，经 SSH 传到 `/var/lib/mini-atoms/build-74c6633`。该临时构建目录不含 Git 历史，平台与模板锁文件的 SHA256 均与目标提交一致。后续备份应排除构建目录。

两套 `npm ci` 均成功，平台安装 421 个包，模板安装 79 个包。模板 `tsc --noEmit` 通过，Vite 8.4.5 构建成功（339 ms）。

通过 `dnf` 安装共享库与基础字体。Playwright 1.66.1 安装 Chromium 和 Headless Shell 161.0.8219.4（revision 1260）及 FFmpeg。默认浏览器路径可执行，无缺失动态库。以 `mini-atoms` 用户运行，浏览器环境仅含 PATH、HOME，开启沙箱后在本地拦截页面输入并点击，读回 `mini-atoms D2`，断言通过。未调用模型，尚未验证平台预览。

## D3 生产配置、数据库与构建

- [x] 在 `/etc/mini-atoms/common.env` 设置下表公共变量。预留管理员控制的 `worker.env`，由用户填写 `DEEPSEEK_API_KEY`。安装和构建阶段不加载密钥。
- [x] 用相同的数据库地址执行 `npm run db:generate` 和 `npm run db:migrate`，确认新库归属及写权限。若目标已有业务数据，停止初始化并核对路径。
- [x] 依次运行 `npm run check`、`npm run build` 和 `npm run build:worker`，记录内存和 Swap 峰值。

| 公共变量 | 实测配置 |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | `file:/var/lib/mini-atoms/mini-atoms.db` |
| `MINI_ATOMS_DATA_ROOT` | `/var/lib/mini-atoms` |
| `PROJECT_TOKEN_LIMIT` | `100000` |

Worker 沿用 `MODEL_TIMEOUT_MS=120000`、`MODEL_MAX_RETRIES=2`、`MODEL_MAX_REPAIRS=2`。用量按[项目额度规则](../decisions/012-model-budget.md)统计。

**验收**　迁移全部应用，项目、版本、任务表为空。三条检查和构建命令均成功，未发生内存不足导致的进程终止。密钥不进入构建产物或仓库。

**实测记录**　ECS 使用 D2 的 `74c6633` 源码，以无密钥的精简环境构建。公共配置和留空的 `worker.env` 均属 root，权限为 `0600`。Prisma Client 6.19.3 生成成功，5 项迁移全部生效。新库归 `mini-atoms` 所有，权限为 `0600`，构建前后 7 张业务表均为空。

| 命令 | 结果 | 耗时 | 全机内存峰值 | Swap 峰值 |
| --- | --- | ---: | ---: | ---: |
| `npm run check` | 通过 | 34.0 秒 | 983.8 MiB | 0.5 MiB |
| `npm run build` | 通过 | 46.4 秒 | 1031.4 MiB | 0.5 MiB |
| `npm run build:worker` | 通过 | 7.6 秒 | 676.1 MiB | 0.5 MiB |

每 200 毫秒采样，全机内存按 `MemTotal - MemAvailable` 计算，`oom_kill` 计数保持为 0。已在 D2 构建目录确认 `.next/BUILD_ID`、`.next/server` 和 `out/worker/server/workers/main.js` 存在。未启动服务，真实生成的资源消耗待 D6 验证。

## D4 systemd 服务管理

- [x] 在 `deploy/systemd/` 编写两个服务单元，在 `deploy/env/` 提供不含密钥的配置示例。
- [x] 将 `/opt/mini-atoms/current` 指向已构建版本，设为两个服务的工作目录。以 `mini-atoms` 运行，明确配置包含 `/usr/local/bin` 的 PATH。
- [x] Web 仅加载公共配置，默认命令为 `npm start -- --hostname 0.0.0.0 --port 3000`。监听前确认入站规则不会放行未授权来源。
- [x] Worker 另加载专用配置，运行 `node out/worker/server/workers/main.js`，不监听 HTTP 端口。
- [x] 配置开机自启、异常重启及 journald 日志。

**验收**　用 `systemctl is-enabled` 和 `systemctl is-active` 分别检查 `mini-atoms-web`、`mini-atoms-worker`。在无活动任务时验证独立启停及异常重启。SSH 断开后服务保持运行，本机请求 3000 端口成功，日志无密钥。进程重启不保证中断任务续跑。

**实测记录**　[Web](../../deploy/systemd/mini-atoms-web.service) 和 [Worker](../../deploy/systemd/mini-atoms-worker.service) 已安装，服务器单元文件与仓库文件的 SHA256 一致，`systemd-analyze verify` 通过。使用原有服务器配置，仓库仅提供[公共示例](../../deploy/env/common.env.example)和 [Worker 示例](../../deploy/env/worker.env.example)。`current` 指向 `/opt/mini-atoms/releases/74c6633`，发布目录为 `root:mini-atoms 0750`。

两服务以 `mini-atoms` 运行，均为 enabled、active。未重启主机。Web 正常停止时 npm 返回 143，加入 `SuccessExitStatus=143` 后独立启停通过。模拟异常退出时两服务各自动重启一次，另一服务 PID 不变。SSH 重连后本机首页 HTTP 200，Worker 无 TCP 监听。任务表始终为空，journald 未发现密钥标记，未调用模型。

**D4 当时的监听范围**　firewalld 未运行，云安全组入站来源尚未核实。ECS 通过 `/etc/systemd/system/mini-atoms-web.service.d/10-local-only.conf` 临时设置 `WEB_HOST=127.0.0.1`，当时仅本机可访问。D5 已解除临时覆盖。

## D5 公网 IP 访问与离线联调

- [x] 核对 ECS 安全组和主机防火墙，仅允许指定可信来源访问 TCP 3000，保留 SSH 规则。云侧权限不足时记录待配置项。
- [x] 确认入站限制后，移除 D4 的 10-local-only.conf 覆盖，执行 `systemctl daemon-reload`，检查活动任务并重启 Web，核实监听地址为 `0.0.0.0:3000`。
- [x] 断开 SSH 后，从允许的外部网络直接打开 `http://<公网IP>:3000`。检查首页、空列表、游客 Cookie、刷新后的身份延续和 API 响应。
- [x] 按[环境说明](../environment.md)在隔离数据库和项目目录中依次运行工作台及首页测试。用相同 HTTP 访问条件复核 iframe 加载、表单交互及刷新后存储。

**验收**　分别记录公网连通、普通 HTTP 下的游客身份、API 和预览交互结果。本机测试不能代替公网验收。正式库不写入测试项目，不产生模型费用。

**公网实测**　用户确认安全组 TCP 3000 入站仅允许自己的公网 IP，未通过云控制台复核。主机 firewalld 未运行。任务数为 0 时将 D4 临时覆盖改名为 `10-local-only.conf.disabled`，重新加载 systemd 并仅重启 Web。监听地址为 `0.0.0.0:3000`，本机首页 HTTP 200，Web 和 Worker 均为 active。

从本地 Chrome 直连 ECS 公网 IPv4 的 3000 端口，不经过 SSH 转发。首次访问及刷新时首页和 `GET /api/projects` 均返回 200，游客和空列表正确显示，HttpOnly 游客 Cookie 保持一致，页面脚本错误数为 0。正式环境仅访问首页和列表，未提交生成请求。

**隔离联调**　ECS 使用生产构建、临时数据库与项目目录，测试服务仅监听 `127.0.0.1:32147`。依次运行 `npm run test:worker`（4/4 通过）和 `npm run test:e2e`（12/12 通过）。额外使用普通 HTTP 域名 `d5.test` 复测 `tests/preview.spec.ts`，首次 Node 测试进程无法解析域名，限定测试进程和 Chromium 将该域名解析到回环地址后通过（1/1）。覆盖同端口 iframe 表单、刷新与跨版本存储、项目隔离和挂载失败恢复。未改系统 DNS，未调用模型。公网真实生成及修改留待 D6。

**D6 试跑与 Worker 热修**　首次真实提交在 T2 因单次请求超过 32,000 字符停止，另一个任务在文件校验阶段失败。为只更新 Worker，改动三处：将 `MAX_INPUT_CHARS` 提高到 200,000 并同步记录压缩和提示阈值（[决策 015](../decisions/015-read-tools.md)、[023](../decisions/023-planning-feedback.md)），Vite 构建改用 `--configLoader runner`，避免只读共享 `node_modules` 下的 `.vite-temp` 写入。ECS 上以 `74c6633` 源码加上述改动的独立发布目录 `74c6633-runner200k` 重新编译 Worker，校验发布目录与本地 `out/worker` 一致后，将 `current` 原子切换到该目录并仅重启 `mini-atoms-worker`。切换前后无排队或运行中任务，Web PID 不变且本机首页和 `GET /api/projects` 均返回 200，Worker 日志显示已启动，数据库行数、项目目录与两个密钥配置文件均未变化，未调用模型。旧发布目录保留用于回退；前端未重新部署。本地离线验证受当前 macOS 环境 Chromium 沙箱崩溃影响，关闭沙箱后相关测试单独通过。

## D6 用户真实生成验收

- [ ] 用户配置密钥后，在无活动任务时重启 Worker。用户提交“帮我做一个电子书架，可以添加书籍、删除书籍、记录阅读状态”。
- [ ] 观察规划、子任务、进度、构建、浏览器验证及发布。实际添加、删除书籍并修改阅读状态，保留一条记录。
- [ ] 核对剩余额度后追加“增加一个搜索功能，可以根据书名搜索书籍”。修改期间操作旧版并刷新，检查任务继续且未重复提交。
- [ ] 新预览就绪后验证搜索、原有操作及保留记录。任务结束后重启服务，用同一浏览器和地址重新打开项目。

**验收**　完整通过一次创建和一次修改。记录 CPU、内存及 Swap 峰值、生成与构建耗时、浏览器验证耗时、磁盘增量、Token 用量和异常退出情况。区分额度不足、模型失败和部署故障，无法测得的指标标为未验证。

## D7 自动化更新与备份

- [ ] 编写 `scripts/setup.sh`、`scripts/deploy.sh` 和 `scripts/backup.sh`。支持本地通过 SSH 发起更新、备份及查询部署提交。
- [ ] 独立构建新版本，构建失败保留原服务。切换前暂停受理，等待在途任务结束，确保备份时无写入。
- [ ] 将一致的 SQLite 数据库与项目文件备份到 `/var/backups/mini-atoms/`，记录对应代码版本。检查迁移兼容性后执行迁移、切换版本并检查服务健康。
- [ ] 验证回退路径。迁移不兼容时需匹配数据库及项目快照，避免仅切换代码。根据磁盘实测确定版本和备份保留策略。

**验收**　重复部署保留数据和密钥配置；在隔离环境模拟构建失败、验证旧版可用，恢复备份并核对项目与版本归属。服务器备份不含浏览器业务数据。

## D8 运维文档

- [ ] 新增 `docs/deployment.md`，记录实测环境、首次部署、环境变量、日常启停、日志、更新、回退、恢复及排障步骤。
- [ ] 补充资源实测值和运行限制，更新 README 入口及相关环境说明。

**验收**　逐项核对命令、路径、服务名和链接，执行 `git diff --check`。示例使用占位符，不记录真实 IP、凭据或用户数据。
