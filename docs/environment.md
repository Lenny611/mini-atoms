# mini-atoms 开发与运行环境

本文记录 macOS 开发环境和 Linux 隔离机验收步骤。Node.js 版本以 `.nvmrc` 为准，脚本和最低版本见 `package.json`，依赖锁定版本见 `package-lock.json`。

## 环境要求与实测版本

生成应用模板使用 Vite 8，完整项目要求 Node.js 22.12.0 或更高版本，使用 npm 管理依赖。建议与下表中的实测版本保持一致。操作系统和架构仅记录本次验证环境。

| 项目 | P1 实测版本 |
| --- | --- |
| 操作系统与架构 | macOS 26.5.2，arm64 |
| Node.js / npm | 22.23.2 / 10.9.8 |
| Next.js / React / React DOM | 16.5.3 / 19.3.1 / 19.3.1 |
| TypeScript | 5.9.3，strict 模式 |
| Tailwind CSS / @tailwindcss/postcss | 4.3.5 / 4.3.5 |
| ESLint / Prettier | 9.39.5 / 3.10.3 |

## 构建模式和前置条件

- 可信 macOS 开发先在仓库根目录 `.env.local` 添加 `MINI_ATOMS_BUILD_MODE=local`，或在当前终端执行 `export MINI_ATOMS_BUILD_MODE=local`。本机构建需要两套模板各自的依赖和可用的 Chromium 或 Chrome，缺少 Linux 隔离。测试入口只从该文件取构建模式，保留离线空密钥及临时数据库。
- Worker 启动时读取配置，进程变量优先，修改后需重启。开发脚本显示 Worker 报告的模式或配置提示。未设置时默认要求 sandbox，空值、未知值、非 macOS 的 local 均无效。模式无效时 Worker 仍可领取任务，在调用模型前停止。旧版预览可继续读取。仅准备目录的 `--prepare-only` 不要求执行器。
- Linux 使用 [Worker 附加配置](../deploy/systemd/mini-atoms-worker.service.d/sandbox.conf) 指定 sandbox。需先在隔离机完成下文的运行文件、服务权限和回收验收。Worker 需能读取管理员维护的 `/opt/mini-atoms/sandbox` 运行文件及检查可执行权限，执行器和 Worker 均不得写入该目录。确保平台与执行器同版，并为 Worker 保留平台模板源码。执行器无需读取平台数据目录。
- 首次调用模型前检查所选框架的运行文件、浏览器和沙箱模式下的套接字权限。静态检查无法保证服务可启动。实际连接、资源或协议异常会停止本轮，保留已发生的模型用量，不转用本机执行。Linux 真实服务链路仍待验收。

## 安装与启动

以下命令适用于已包含 P1 工程文件的工作区，在仓库根目录执行。使用 nvm 的开发者首次运行以下命令。已有对应版本的其他 Node.js 环境可跳过 nvm 步骤。

```sh
nvm install
npm ci
npm ci --prefix templates/react
npm ci --prefix templates/vue
npm run db:generate
npm run db:migrate
./mini-atoms.sh start
```

[开发脚本](../mini-atoms.sh)在 macOS 下使用 Bash、ps、lsof 和 curl。优先使用 nvm 已安装的 .nvmrc 版本，否则检查 PATH 中的 Node.js。脚本从当前终端继承环境变量。配置密钥后请新开终端或先执行 `source ~/.zshrc`。启动时会编译 Worker，处理已有排队任务，可能产生真实费用。

- `./mini-atoms.sh start` 在后台启动两项服务，固定访问 [127.0.0.1:3000](http://127.0.0.1:3000)。端口被占用时退出。浏览器按主机区分游客和本地数据，请保持使用相同地址。
- `./mini-atoms.sh status` 查看脚本记录的进程。日志保存在 `out/dev/web.log` 和 `out/dev/worker.log`，每次启动时覆盖。
- `./mini-atoms.sh stop` 停止脚本启动的服务，等待当前任务结束。手动启动的进程仍需在对应终端按 Ctrl+C 停止。
- 也可先运行 `nvm use`，用 `npm run dev` 单独启动 Web，再按下文启动 Worker。两种启动方式任选一种。只运行 Web 时，提交的任务会排队等待。

## Linux 沙箱升级与故障处理

以下步骤只用于获准的独立测试机。目标为 2C2G、systemd 239、cgroup v1。真实隔离和容量尚未验收，不能据此切换生产服务。

### 暂停构建并保留预览

1. 先在请求入口暂停三个 POST 路由 `/api/projects`、`/api/projects/:id/jobs`、`/api/projects/:id/versions/:versionId/restore`。保留项目查询、预览和挂载失败反馈。应用没有内置停建开关，单停 Worker 仍会受理并排队。若测试机没有入口控制，只在无其他访问者的受控窗口操作。
2. 对测试库执行只读查询 `SELECT status, COUNT(*) FROM jobs WHERE status IN ('queued','running') GROUP BY status;`。正常升级先等队列清空。故障期间避免继续消费积压任务，先核对活动任务与 Worker 的 `TimeoutStopUSec`。Worker 收到 SIGTERM 后等待当前任务结束，超出 systemd 停止期限可能被强制终止。无法安全结束时暂停切换，不强杀、不重放任务。
3. 确认无运行任务后停止 `mini-atoms-worker.service`，等待沙箱实例和 `/run/mini-atoms/sandbox.active` 消失，再停止 `mini-atoms-sandbox.socket`。保留 Web、数据库、项目目录及旧版本，验证同一游客仍能打开并操作已发布预览。失败回退期间保持停建，**不启用旧的宿主构建 Worker**。若存在未结束实例或残留标记，按下文 F3.3 排查。

### 切换和恢复

1. F3 无新增数据库迁移。从 F2 升级前一致备份测试库和项目文件。在独立目录准备同版平台和执行器，勿覆盖运行中的 Web 文件。平台目录为 `/opt/mini-atoms/current`，执行器目录为 `/opt/mini-atoms/sandbox`。按下文 F3.2–F3.5 准备依赖、运行文件和单元，分别以执行账号与 Worker 身份在执行器目录运行 `--check`。不要用管理员检查成功替代服务身份验证。
2. [Web](../deploy/systemd/mini-atoms-web.service) 与 [Worker](../deploy/systemd/mini-atoms-worker.service) 使用同一份隔离库和数据根。[common.env](../deploy/env/common.env.example) 中改用测试路径并指定 `WEB_HOST=127.0.0.1`，避免 Web 单元默认监听全部接口。[worker.env](../deploy/env/worker.env.example) 中保留空密钥。两份配置放在 `/etc/mini-atoms/`，不要在发布包放入 `.env.local`。Worker 附加配置安装在 `/etc/systemd/system/mini-atoms-worker.service.d/sandbox.conf`，环境文件不得覆盖构建模式。
3. 先完成 F3.3 探针验收，撤销探针覆盖，确认服务模板恢复 `--serve`。管理员执行 `systemctl daemon-reload`，再执行 `systemctl start mini-atoms-sandbox.socket`，由连接激活实例。核对 `stat -c '%U:%G %a' /run/mini-atoms/sandbox.sock` 为 `root:mini-atoms-build 660`。
4. 先在临时库和对应项目目录准备两框架各一个可试用 V1、已发布 V2 的合成待办项目，保留对应的测试游客会话。确认测试队列为空后启动 Worker，核实日志显示 `构建模式 sandbox`。仅向验收人员开放测试项目的恢复入口，依次从 V2 恢复 V1 得到 V3，确认编译与验证顺序执行、模型用量不变、新预览可操作且旧预览可读。按[验收计划](plans/013-build-sandbox.md#f37--双框架回归与目标机验收)完成缺失项后再恢复测试入口。

**故障定位**　先核对模式、服务身份、套接字和静态检查。再用 `systemctl list-units --all 'mini-atoms-sandbox@*.service'` 查看实例，核对对应时间段的单元退出状态与下列资源记录。检查[启动脚本](../deploy/systemd/mini-atoms-sandbox-guard)要求的实例路径和[限额检查](../src/server/sandbox/limits.ts)所需的 memsw、pids.events、权限及挂载。缺项、超限或回收不明时维持停建，禁止放宽权限或跳过检查。运行中的 Job 异常中断后不会自动续跑，先核实任务、版本和已有用量，避免重复提交。

### 随联调采集容量

在管理员终端于样本开始前运行以下 Bash 片段，两个实例都退出后按 Ctrl+C。按实例名和时间对照 Worker 阶段，分别记录编译与浏览器验证。控制组可能随退出消失，缺失读数标记为未采到。

```bash
root=/sys/fs/cgroup
while true; do
  date +%s.%N
  awk '/^MemAvailable:|^SwapFree:/' /proc/meminfo
  awk '/^pswpin |^pswpout /' /proc/vmstat
  for mem in "$root"/memory/system.slice/mini-atoms-sandbox@*.service; do
    test -d "$mem" || continue
    group=${mem#"$root"/memory}
    printf '%s\n' "$group"
    for file in "$mem"/memory.{,memsw.}{max_usage_in_bytes,failcnt} \
      "$root/pids$group"/pids.{current,events} "$root/cpu,cpuacct$group/cpu.stat"; do
      printf '%s ' "${file##*/}"
      cat "$file"
    done
  done
  sleep 0.25
done
```

记录整机最低 MemAvailable、换入换出页数增量、内存及内存与交换合计的最大读数（字节，不能相加）、线程采样最大值、限额事件和 CPU 节流。采样可能漏峰，不能用末次采样证明已回收。联调前后用 `du -sk /opt/mini-atoms/sandbox`、`df -k /tmp /opt/mini-atoms` 和 `journalctl --disk-usage` 对照磁盘与全机日志占用。按[资源预算](plans/013-build-sandbox.md#2c2g-ecs-试验预算)同时核对旧版响应、退出后实例和标记消失、下一任务正常。宿主 OOM、限额失效、旧版不可用或清理失败均不通过。

## F3.5 浏览器启动验证

本机已安装 Chrome 时，运行 `PLAYWRIGHT_CHANNEL=chrome npm run test:backend -- f3-browser f3-executor f3-protocol b6-build f1-build g2-planning --workers=1`。使用临时 Unix 套接字及离线样本。固定交互场景由测试入口另开一次浏览器，读取同一份已构建产物。工具调用的计数和页面文案场景在 f3-browser 离线复验，无需运行收费脚本。

Linux 测试发布包需保留 `out/worker/` 下的 `server/sandbox/browser-entry.js`、`server/sandbox/browser.js` 和 `shared/preview.js`。验证沙箱只读加载这三个文件、Playwright、playwright-core、配套 Headless Shell、字体、必要运行库和本轮 dist。字体配置应指向沙箱内的 `/fonts`，浏览器使用独立临时目录。编译和验证分两次连接，验证阶段限时 30 秒。

## F3.4 编译与产物检查

运行 `npm run test:backend -- f3-compile f3-artifacts f3-executor --workers=1`。本地使用可信样本和临时目录，需允许监听临时 Unix 套接字。测试不依赖 Linux 单元。发布目录需保留 `npm run build:worker` 生成的 `out/worker/server/` 下的 `sandbox/compile-entry.js`、`agent/source-policy.js` 和 `lib/framework.js`。Vite 生成的 `.vite/manifest.json` 仅供清点，不进入预览。

## F3.3 隔离测试机验收（待执行）

仅供获准的 systemd 239、cgroup v1 隔离测试机使用。测试发布目录不放业务数据库、项目或密钥。探针阶段保持业务 Worker 停止，生产机不安装本节单元。

1. 在 `/opt/mini-atoms/sandbox` 准备下节所述的独立发布目录。管理员持有运行文件，给独立非特权账号 `mini-atoms-sandbox` 必要的读和执行权限，允许 Worker 读取预检所需文件。执行账号不加附加组。另建 `mini-atoms-build` 调用组，保持成员列表为空。
2. 将[启动与回收脚本](../deploy/systemd/mini-atoms-sandbox-guard)以 root:root、0755 安装在 `/usr/local/libexec/`。将[套接字](../deploy/systemd/mini-atoms-sandbox.socket)和[服务模板](../deploy/systemd/mini-atoms-sandbox@.service)放到测试机的 `/etc/systemd/system/`。仅 [Worker 附加配置](../deploy/systemd/mini-atoms-worker.service.d/sandbox.conf)授予调用组，禁止将共享账号加入系统组或给 Web 配置该组。
3. 仅在测试机为服务模板增加临时覆盖配置。在 [Service] 段设置合成变量 `Environment=F3_FAKE_SECRET=sentinel`，先写空的 `ExecStart=`，再复制模板的 ExecStart 并将末尾的 `--serve` 替换成 `--probe`。用 `systemd-analyze verify` 检查两份单元，重载测试机单元后只启动套接字。探针与业务使用不同握手。测试时无需启动业务 Worker。

将同一版本的客户端和依赖放入双方可读的测试发布目录 `/opt/mini-atoms/current`，保持执行器专用目录的权限。用以下两条命令分别模拟 Web 和 Worker 的服务身份。第一条应非零退出且不创建服务实例，第二条应成功。可先执行第二条作为对照。两个客户端都要能读取探针客户端文件，避免把文件访问错误误当作套接字拒绝。

```sh
systemd-run --wait --pipe -p User=mini-atoms -p Group=mini-atoms \
  /usr/local/bin/node /opt/mini-atoms/current/out/worker/server/sandbox/executor.js --probe-client
systemd-run --wait --pipe -p User=mini-atoms -p Group=mini-atoms -p SupplementaryGroups=mini-atoms-build \
  /usr/local/bin/node /opt/mini-atoms/current/out/worker/server/sandbox/executor.js --probe-client
```

按[验收计划](plans/013-build-sandbox.md#f33--限制执行权限与回收资源)核对实际控制组和挂载。挂起期间通过 `systemctl list-units "mini-atoms-sandbox@*.service"` 找到测试实例，以 `systemctl show` 的 MainPID 核对 /proc 下该进程的 cgroup、mountinfo 和 status。确认 CPU 配额与周期相等、memory 和 memsw 各为 805306368、pids.max 为 128，/tmp 和 /dev/shm 各为独立的 128 MiB tmpfs。分别用 `--probe-fail`、`--probe-hang` 测异常退出和超时，另在挂起时仅终止测试客户端模拟断连。每次修改覆盖配置后重载测试机单元。逐次确认实例退出、进程与暂存文件消失、无关服务未受影响，再换回正常探针复测。测试结束停止测试套接字并撤销探针覆盖配置。

若实例退出后 `/run/mini-atoms/sandbox.active` 残留，立即暂停接收新构建。Worker 在请求模型前预检时和每个阶段结束时等候标记消失。超过 10 秒或无法确认时停止任务，Worker 不会删除标记。管理员停用套接字、核实所有执行实例和对应控制组均无进程、确认暂存资源已回收后才可移除残留标记。不能仅凭标记年龄判断。

## F3.2 沙箱运行文件静态检查

本节供准备隔离测试环境时使用。macOS 无需安装 Bubblewrap，使用上文的两套模板和本机 Chrome 或 Playwright 配套的 Chromium，运行 `npm run test:backend -- f3-runtime` 检查本地依赖和执行器编译入口。

Linux 在独立发布目录准备运行文件。使用 [.nvmrc](../.nvmrc) 指定的 Node.js，在目标平台按上文分别安装平台、React、Vue 依赖，保留开发依赖和原生包。不要从 Mac 复制 node_modules。管理员预置以下文件，执行器只读使用。

- `/usr/bin/bwrap` 和两套模板各自锁定的编译器、Vite、Rolldown、Tailwind CSS Oxide 和 Lightning CSS。
- `out/sandbox/browsers/chromium_headless_shell-<修订版>/` 下放置完整的 Linux Headless Shell 解压目录。修订版取自已锁定的 `node_modules/playwright-core/browsers.json` 中的 `chromium-headless-shell`。x64 子目录为 `chrome-headless-shell-linux64`，保留可执行权限和同目录的 `icudtl.dat`。
- `out/sandbox/fonts/sans.ttf` 和 `out/sandbox/fonts/fonts.conf` 用于浏览器字体与配置。

从发布根目录执行以下命令，编译后检查两个框架，不启动 Worker 或浏览器。

```sh
npm run build:worker
node out/worker/server/sandbox/executor.js --check
```

检查通过时退出码为 0，失败时仅输出固定原因。检查不联网安装依赖，不验证真实挂载、资源限制、字体渲染或进程启动。后续验收见 [F3 计划](plans/013-build-sandbox.md)。

## F2.3 恢复任务升级

等待正在运行的任务结束，停止 Web 和 Worker，先备份数据库与项目目录。使用相同的数据库地址执行 `npm run db:generate` 和 `npm run db:migrate`，再重新构建并启动两个进程。迁移为已有任务保留空的恢复来源。旧 Worker 无法区分历史恢复和普通修改，不可与新 Web 混用。开发库和线上库需分别安排升级。

## 双框架部署和工作台验收

发布包需同时包含 `templates/react` 和 `templates/vue` 的源码、配置及锁文件。在目标环境分别安装平台与两套模板的依赖，保留开发依赖（含 tsc、vue-tsc、Vite 和 Vue 插件）。从仅支持 React 的版本升级时，按下文 F1.1 先迁移，再重建 Web 与 Worker。

构建 Web 后，执行 `PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_PRODUCTION=1 PLAYWRIGHT_PORT=32147 npm run test:worker -- framework-preview`。测试使用隔离库和预设模型响应，覆盖首页创建、原版交互、换框架提示和新版筛选。

## F1.5 构建、浏览器验证与修复

按上文安装平台和两套模板的依赖，保留开发依赖。运行 `npm run test:backend -- --grep F1.5` 检查 Vue 候选构建、表单交互、错误定位、修复后复验和发布保护。React 表单回归使用 `npm run test:backend -- b6-build`。使用本机 Chrome 时设置 `PLAYWRIGHT_CHANNEL=chrome`。

这些测试在临时目录执行实际的类型检查、Vite 构建和浏览器验证，模型响应由测试提供。无需启动线上服务、提供模型密钥或迁移开发库。

## F1.3 候选文件和源码索引

从 F1.2 升级时在仓库根目录运行 `npm ci`，安装 Worker 直接使用的 `@vue/compiler-sfc`。解析器版本与 Vue 模板保持一致，无需改动数据库。按常规流程重新编译并重启 Worker。

运行 `npm run test:backend -- --grep F1.3` 检查框架文件权限、只读工具、组件接口和任务恢复。测试使用临时目录和隔离库，不发起模型请求。

## F1.2 独立模板验证

平台、[React 模板](../templates/react/)和 [Vue 3 模板](../templates/vue/)各自维护依赖与锁文件。Worker 与完整后端测试均需要两套模板的开发依赖。

在仓库根目录运行以下命令，分别检查模板的类型和生产构建，再用浏览器验证存储与挂载协议。

```sh
npm run typecheck --prefix templates/react
npm run build --prefix templates/react
npm run typecheck --prefix templates/vue
npm run build --prefix templates/vue
npm run test:backend -- --grep F1.2
```

浏览器测试无需启动平台或真实模型。模板入口等待父窗口发送项目存储快照，直接打开构建产物无法完成该握手。

## F1.1 项目框架字段

升级前等待活动任务结束并停止 Web 和 Worker。备份数据库与项目目录，执行 `npm run db:generate` 和 `npm run db:migrate`，再按部署方式重新构建并启动两个进程。旧项目自动沿用 React，无需改写历史版本。请勿让新版 Worker 连接尚未迁移的库。

使用 `npm run test:backend -- f1-framework` 在临时库中检查框架识别、迁移与任务归属。验收记录见 [F1 计划](plans/011-multi-framework.md)。

## G2 子任务持久化

更新后执行 `npm run db:generate` 和 `npm run db:migrate`。使用 `PLAYWRIGHT_CHANNEL=chrome npm run test:backend -- g2-` 验证规划、任务状态、私有文档和浏览器交互。测试使用临时数据库，不访问付费模型。历史 Job 不回填子任务。G4 起，Worker 会在规划校验通过后写入子任务。

## G1 调用记录

升级后运行 `npm run db:generate` 和 `npm run db:migrate`，重启已运行的 Worker 后生效。历史记录的新增字段保留空值。使用 `npm run test:backend -- --grep G1` 离线验证思考开关、错误分类及记录。默认开发库可用以下命令查看最近请求。

```sh
sqlite3 -readonly -header data/mini-atoms.db 'SELECT job_id, task_id, stage, round, attempt, duration_ms, finish_reason, error_code, input_tokens, output_tokens, reasoning_tokens, total_tokens, tool_count FROM usage_logs ORDER BY created_at DESC, rowid DESC LIMIT 20;'
```

思考用量已计入输出，不再次累加。工具执行摘要在同一行的 tools 字段内，工具结果回传后的模型请求另计一行。

## G0 只读工具验收

- `npm run test:backend -- g0-` 运行只读工具与单任务调用循环的离线检查，不访问模型。
- `PLAYWRIGHT_CHANNEL=chrome npm run test:tools` 使用服务端环境变量 DEEPSEEK_API_KEY 调用真实模型并消耗额度。已安装 Playwright Chromium 时可省略通道设置。独立验证模型读取未知组件和无需工具直接生成两种情况，使用临时库与候选目录，结束后清理。无需启动 Web 或 Worker。常规测试不运行付费用例。

## B6 构建与浏览器验证

macOS 本地 Worker 和后端构建测试需要可用的 Chromium。已安装 Google Chrome 可设置 `PLAYWRIGHT_CHANNEL=chrome`，否则在仓库根目录执行 `npx playwright install chromium`。不指定通道时本地 Worker 优先使用 Playwright Chromium，找不到时尝试本机 Chrome。Linux 沙箱只使用管理员预置的 Headless Shell。保留平台和模板开发依赖。构建、浏览器验证均不为应用另开端口。

- `npm run test:backend -- b6-` 独立验证类型、构建、表单、修复停止条件、发布与回退。
- `PLAYWRIGHT_CHANNEL=chrome npm run test:worker -- preview.spec.ts` 通过真实工作台验证临时测试应用的交互、版本、权限和存储，需 3000 端口空闲。使用 Playwright Chromium 时省略通道设置。
- 默认项目文件根目录为仓库的 data。测试服务通过 `MINI_ATOMS_DATA_ROOT` 指定隔离目录。若手动覆盖，Web 和 Worker 应使用相同绝对路径。

## B5 固定模板与生成

安装工程或模板依赖变更时，按上文安装对应模板的依赖。候选目录不复制 node_modules。运行 `npm run test:backend -- b5-` 独立验证模板副本、提示词、文件范围和缺密钥的停止路径。单独检查模板可用 `npm run typecheck --prefix templates/react` 与 `npm run build --prefix templates/react`。

默认的 `npm run worker` 会处理队列中的真实用户需求，配置密钥后可能产生费用。只复验 B3 准备阶段时，用 `npm run worker -- --prepare-only`，该模式会领取任务并停在 10%，仅用于隔离测试库。已领取的任务不会自动再次入队。

**真实生成测试需单独执行** `npm run test:generation`。使用临时库和真实模型，先创建记账应用，再在同一项目追加分类统计需求，检查两版发布与基线完整性。每次需求包括规划以及各子任务的交付请求，工具回传、重试和修复可能增加费用，共用一个项目额度。结束时清理，具体业务交互另验。

## 模型配置

在服务端进程设置环境变量，或在根目录创建已被 Git 忽略的 `.env.local`，格式见[不含密钥的示例](../.env.example)。独立 Worker 和真实调用测试加载该文件，进程中已设置的变量优先。Next.js 也会加载该文件。调整后重启相关进程。密钥不得使用 NEXT_PUBLIC_ 前缀。

| 环境变量 | 默认值 | 作用 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 无 | 仅真实请求需要，缺失时在发请求前停止 |
| `PROJECT_TOKEN_LIMIT` | 100000 | 每应用累计已知 Token 限额，0 禁止受理和调用 |
| `MODEL_TIMEOUT_MS` | 120000 | 单次请求超时，单位为毫秒 |
| `MODEL_MAX_REPAIRS` | 2 | 每个任务验证失败后的修复轮数，支持 0–5，0 关闭修复 |
| `MODEL_MAX_RETRIES` | 2 | 每次逻辑调用的额外重试次数，支持 0–5 |

- `npm run test:backend -- b4-` 仅做离线验收，不需要密钥。常规测试不包含付费调用。
- **仅需要真实调用时执行** `npm run test:model`。该命令将记账需求发给 DeepSeek，先规划再生成，可能产生费用。使用独立临时 SQLite 库，结束后清理，不写入开发库，不保存生成源码。每次运行使用独立项目，不共享之前运行的额度。
- 服务端使用 OpenAI Node.js SDK 7.80.0。B5 已接入模型调用。常规后端和浏览器测试不使用真实密钥。

## B3 后台任务

仅在手动分开启动时，保持 Web 服务运行，在第二个终端进入同一仓库根目录执行以下命令。两个进程应指向同一个 SQLite 库。

```sh
nvm use
npm run worker
```

Worker 用项目已有的 TypeScript 编译器生成 `out/worker/`，然后启动独立的 Node.js 进程，不监听 HTTP 端口。它会处理先前排队的任务，也会等待新任务。空闲时每秒检查一次。修改 Worker 源码后重启该命令。两个终端分别按 Ctrl+C 停止服务。

正常生成从排队 0%、领取 5%、准备源码 10% 进入规划 20% 和生成 40%。之后按完成项数推进，候选源码复核后为 70%，随后构建、验证并按需修复。发布落库时为 99%，工作台成功挂载后显示 100%。快速阶段可能短于一次工作台轮询。未配置密钥会停止并说明原因。

## B1 本地存储

Prisma 和 @prisma/client 使用 6.19.3。首次安装和更新依赖后生成客户端，首次启动或新增迁移后运行 `npm run db:migrate`。默认数据库在仓库根目录下的 `data/mini-atoms.db`，迁移命令自动创建目录和空库，重复运行保留原数据。需要覆盖时，在运行迁移和服务的终端中使用同一个 `DATABASE_URL`，格式为 `file:/绝对路径/mini-atoms.db`。

`data/` 已被 Git 忽略。独立测试使用临时库和目录，完成后清理，不向开发库添加项目。详见 [B1 验收记录](plans/002-backend.md)。

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run db:generate` | 根据 Prisma Schema 生成客户端 |
| `npm run db:migrate` | 应用尚未执行的 SQLite 迁移 |
| `npm run worker` | 编译并启动后台任务进程 |
| `npm run test:worker` | 真实 Worker 与工作台联调，自动启动 Web 服务并使用临时库 |
| `npm run test:backend` | 运行后端独立测试，不启动 Web 服务 |
| `npm run check` | 依次执行格式检查、ESLint 和类型检查 |
| `npm run format:check` / `npm run format` | 检查或写入格式，按 `.prettierignore` 跳过 Markdown 等文件 |
| `npm run lint` | 执行 ESLint，警告也会导致检查失败 |
| `npm run typecheck` | 生成 Next.js 路由类型并运行 TypeScript 检查 |
| `npm run build` | 构建生产版本 |
| `npm start` | 启动已完成构建的生产版本 |

## G4 串行生成验收

使用 `PLAYWRIGHT_CHANNEL=chrome npm run test:backend -- g4-` 验证分项交付、预算与发布条件。下方 Worker 测试包含生成期间关页重开、刷新后操作旧版及预览挂载检查。均使用临时数据库和测试源码，不发起付费请求。

浏览器测试默认使用 3000。若已有开发服务占用该端口，可先构建生产版，再用 `PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_PRODUCTION=1 PLAYWRIGHT_PORT=32147 npm run test:worker` 和相同环境下的 `npm run test:e2e` 依次复验。端口仅供测试服务使用，内嵌预览与测试页面共用端口。

## 首页与工作台浏览器测试

先停止占用 3000 端口的开发服务。已安装 Google Chrome 时，运行 `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e`。测试会临时启动本地服务。默认使用 Playwright Chromium，可先运行 `npx playwright install chromium` 再执行 `npm run test:e2e`。测试自动迁移独立临时库并在结束后清理。开发服务串行运行测试，生产构建并行运行。空列表、排队工作台和未知项目截图分别保存到 `test-results/home.png`、`test-results/b2-workspace.png` 和 `test-results/workspace.png`。

先执行 `npm run build`，再运行 `PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_PRODUCTION=1 npm run test:e2e` 可复验生产构建。

运行 `PLAYWRIGHT_CHANNEL=chrome npm run test:worker` 单独验证后台领取、工作台重开、进度查询和终态停止轮询。该测试自动管理 Worker 的启动和停止，与暂停领取的 B2 测试使用不同的临时数据库。两套浏览器测试依次运行，均需 3000 端口空闲。

## 兼容性说明

- 本机运行 Turbopack 时，CSS 编译进程绑定通信端口失败。平台的 dev 和 build 脚本均显式使用 Webpack。生成应用仍按[单端口预览决策](decisions/009-single-port-preview.md)使用 Vite Build。
- ESLint 9 已停止维护。P1 暂时保留该版本以兼容现有插件，升级前需复核插件的版本要求。
