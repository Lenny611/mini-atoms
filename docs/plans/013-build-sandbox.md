# 013 · F3 构建沙箱隔离

**状态**　[总计划](010-core-improvements.md)的 F3，P0。[选型已完成](../decisions/027-build-sandbox.md)，实施计划已确认，F3.1–F3.6 离线通过，[F3.7](#f37--离线回归与目标机验收记录) 离线通过，Linux 实测及真实体验待安排。

## 交付目标

服务器上的首次生成、追加修改、每轮修复和历史恢复都在隔离环境内完成类型检查、Vite 构建和 Playwright 启动验证。沙箱只能取得本轮需要的输入。任何环节无法确认隔离或验证成功时停止，不在宿主机重跑，不发布半成品。旧版及下一项正常任务仍可用。macOS 可信开发环境可显式选用本机构建。

| 当前链路 | F3 要保留或改变的行为 |
| --- | --- |
| [受理](../../src/server/services/project.service.ts)与 [Worker](../../src/server/workers/generation.ts) | Next.js 校验游客及项目，SQLite 排队，单 Worker 串行领取。项目框架由服务端决定。刷新、关页不取消或重复提交 |
| [生成](../../src/server/agent/generate.ts)与[复验](../../src/server/agent/verify.ts) | 首建复制模板，修改复制已发布源码。规划、逐项写入、检查点和额度留在 Worker。只有明确的应用错误进入原修复循环，默认最多两轮，每轮重新隔离验证 |
| [恢复](../decisions/026-restore-job.md) | 从 V1 取源码，以 V2 为发布基线，不使用旧 dist，不规划、不修复、不记模型用量。与普通生成共用构建入口 |
| [发布与回退](../../src/server/services/version.service.ts) | Worker 保存源码和已验证产物，短事务复核任务、框架、来源和基线，发布到 99%。[单端口预览](../decisions/009-single-port-preview.md)就绪才切换到 100%。当前新版启动失败可回退，历史试用失败不回退 |

F3 接入前的[构建器](../../src/server/agent/build.ts)先检查业务导入、CSS 和 Vue 组件，再在临时目录链接宿主模板 node_modules。编译子进程只传 PATH 和 NODE_ENV，类型检查与构建各限 30 秒。Chromium 使用宿主 PATH 和 HOME，开启浏览器沙箱，拦截请求并以空存储验证受限 iframe。上述措施仍让工具接触宿主文件系统，未统一限制网络、内存、进程树和整轮时长。当时验证仅加载 HTML、JS、CSS，之后却复制整个 dist，回传前应统一收紧。

本轮不改变项目数据、游客权限、模型协议、业务存储或发布 API。宿主仍做文件清点和生成上下文的静态源码索引，需限制输入大小，不能宣称所有源码解析都已隔离。Worker 崩溃后的 Job 续跑、历史版本清理、公网开放及 F4 的通用环境诊断另行处理。

## 已确认的实施边界

[选型结论](014-sandbox-selection.md)沿用 Bubblewrap + systemd + cgroup v1。[第一轮](014-bubblewrap-preflight.md#第一轮最小探针)验证隔离与限额，[第二轮](014-bubblewrap-preflight.md#第二轮-react-样本验证)用三个独立单元跑通一次 React 表单。无需第三轮选型。实施时将类型检查与 Vite 合并到编译沙箱，退出后再开浏览器沙箱。合并后的峰值、Vue 和异常回收随实际代码验收。以下授权、资源及本地开发原则已确定。资源起测值随后续实测校准。

### Worker 通过本机 Unix 套接字请求固定服务

按[决策 027](../decisions/027-build-sandbox.md#worker-启动授权)，由管理员部署 systemd 的 socket 单元和固定服务模板。Worker 只连接套接字并传入受控数据。systemd 按连接启动执行服务，无需常驻额外 Node.js 进程，也无需给 Worker 设置 sudo、直接调用 systemd-run 或管理任意服务的权限。

1. 套接字放在 root 控制的 /run 子目录，由 root 持有，专用组可连接，权限 0660。仅在 [Worker 附加配置](../../deploy/systemd/mini-atoms-worker.service.d/sandbox.conf)配置 SupplementaryGroups，禁止将共享账号加入系统级组成员列表。[Web 单元](../../deploy/systemd/mini-atoms-web.service)不附加该组。参见 systemd 239 的 [socket 配置](https://github.com/systemd/systemd/blob/v239/man/systemd.socket.xml)及[服务执行身份](https://github.com/systemd/systemd/blob/v239/man/systemd.exec.xml)。
2. 采用 `Accept=yes` 和 `MaxConnections=1`，设置连接及执行截止时间。[systemd 239](https://github.com/systemd/systemd/blob/v239/man/systemd.socket.xml) 可拒绝超额连接。Job 由 SQLite 排队，Worker 串行领取。仅在确认未发送请求时允许限时重连，结果不明时停止，禁止重复执行。每个连接只处理一个阶段，先确认前一实例完成清理再进入下一阶段。运行文件和单元由管理员维护，执行器使用独立非特权账号，仅授予选定运行文件的读取权限。为其单独准备浏览器与模板依赖，不能为读取浏览器缓存而开放数据根目录。
3. Web、Worker 继续使用现有 mini-atoms 账号，共用 SQLite 与[项目目录](../../src/server/lib/project-files.ts)。原有 0700 目录、0600 文件和 0077 掩码不变。服务专用附加组限制普通进程的直接连接，不构成同 UID 进程间的强隔离。若需要抵御已被完全控制的 Web 进程，应另行拆分账号并设计共享数据权限。
4. 服务端固定阶段与命令，通过套接字收发限量数据。沙箱不得继承控制连接、附加组权限或 Worker 环境。客户端断连时终止本轮，不将用户关页视作 Worker 断连。

### 资源与本地开发

- **交换空间**　保留宿主 Swap。每阶段物理内存上限和内存与交换合计上限均为 768 MiB，允许在总预算内换出。两项限额不可相加。F3.3 在运行不可信输入前读取该实例的 memory.limit_in_bytes 和 memory.memsw.limit_in_bytes。后者在[第一轮](014-bubblewrap-preflight.md#第一轮最小探针)未有效限制，由管理员预置固定的[服务启动前步骤](https://github.com/systemd/systemd/blob/v239/man/systemd.service.xml)，只按系统确定的本实例控制组设置合计限额。该步骤不解析请求、不接受外部路径。禁止开放控制组写权限给 Worker、执行器或沙箱。设置或核验失败则停止。
- **macOS 本地开发**　采用服务端变量 `MINI_ATOMS_BUILD_MODE`，启动时确定一次。可信 Mac 在根目录 `.env.local` 写 `MINI_ATOMS_BUILD_MODE=local`，沿用 [mini-atoms.sh](../../mini-atoms.sh) 或独立 Worker 以及现有浏览器选择。测试进程仅取构建模式，显式进程变量优先，保留离线测试的空密钥和临时库设置。模式不得来自 HTTP、模型或生成项目。F3.6 已接入以下规则，Linux 仍待实测。

| 配置 | 行为 |
| --- | --- |
| macOS 显式 local | 使用现有本机 tsc 或 vue-tsc、Vite、Playwright。仅限可信开发，缺少 Linux 进程和资源隔离。无需 Linux 虚拟机 |
| sandbox 或未设置 | 默认要求沙箱。ECS Worker 单元明确指定 sandbox，缺少运行条件时提示，不自动切换。Mac 未配置时提示设置 local |
| 非 macOS 配置 local，或任意平台配置空值、未知值 | 拒绝构建，在发出模型请求前给出配置错误。现有已发布预览不依赖执行器 |

本地和沙箱共用输入检查、阶段错误、产物校验、修复和发布逻辑。只有执行方式不同。两种模式均保留 Chromium 沙箱、iframe、密钥过滤和隔离测试数据。本地模式不能作为线上故障回退。

## 服务器沙箱边界

- **控制权**　Worker 经受限启动器仅能请求固定阶段和受控输入。禁止授予通用系统服务或容器管理权限。不接受动态命令、挂载、镜像或环境变量。只使用本地已核验运行环境，缺失即停。
- **输入**　[框架配置](../../src/server/lib/framework.ts)选择对应模板。可信制品准备阶段按 [React](../../templates/react/package-lock.json)、[Vue](../../templates/vue/package-lock.json) 各自锁文件独立 npm ci，保留开发依赖，校验目标平台原生包。运行时不安装依赖。仅传框架标识与[白名单](../../src/server/agent/files.ts)内的有界业务文件，可信运行环境提供固定配置、入口和存储桥。仅只读提供本框架锁定的依赖及必要运行库。禁止传整个仓库、候选根、平台整套依赖、数据库、其他项目、密钥、SPEC、会话或旧 dist。
- **运行**　非 root、只读根、限制临时写区和日志、私有 PID 与 IPC、移除多余能力、禁止提权、保留 seccomp。禁用外网，仅留沙箱自身回环，不映射端口。按 [Playwright 指引](https://playwright.dev/docs/docker)核验用户命名空间与 Chromium 沙箱，使用私有共享内存。不接受特权模式、宿主 IPC、关闭 seccomp 或关闭浏览器沙箱。
- **回传**　阶段消息、退出状态和资源事件相互核对。控制消息与工具输出分离。仅接收 index.html 与符合预览路径的 assets/*.js、assets/*.css 普通文件。流式限制数量、单文件、总字节与诊断长度，拒绝重复、越界、链接、特殊文件和不完整结果。验证与发布使用同一份不可变暂存内容，防止检查后替换。产物始终按不可信内容提供，保留 [CSP 与 iframe 限制](../../src/shared/preview.ts)。
- **失败**　仅明确的类型、构建或应用挂载错误返回受限业务诊断。执行器、依赖、浏览器启动、超时、超限、协议及未知异常均停止，禁止触发模型修复。首次模型请求前检查模式、所需运行文件和沙箱套接字等已知条件。文件存在不能证明服务可执行，实际连接后仍需核验。中途故障保留既有用量，不追加修复费用。日志只记允许的阶段、类别、耗时和资源指标。

## 2C2G ECS 试验预算

下表为实施预算。已有单次 React 数据，尚未覆盖正式执行器。仅在获准的隔离测试机验证，不在生产机施压。运行环境准备及全套测试与在线负载分开。

| 项目 | 起测值与判定方式 |
| --- | --- |
| 并发和 CPU | 全机最多一个活动沙箱，每阶段上限 1 CPU。检查实际配额和节流。并发提交只排队，Web 可持续读项目及旧预览 |
| 内存 | 每阶段 768 MiB，包含实际占用的临时内存文件和共享内存。内存与交换合计上限同为 768 MiB。目标机 MemTotal 约 1871 MiB，建议整机最低 MemAvailable 至少 256 MiB |
| 进程与写入 | 暂试 128 个进程或线程、128 MiB 工作写区、128 MiB 私有共享内存。按真实样本校准文件与输出上限，计入内存预算。记录运行环境磁盘、暂存和日志增长 |
| 时间与清理 | 类型检查、Vite 各 30 秒，浏览器阶段 30 秒，每轮含启动和传输共 120 秒，额外 10 秒内核实回收。CPU 配额只限速，超时由外部监督终止整个实例 |

核查实际控制器和限额，不能只看启动参数。若系统与常驻进程已占满预算，停止试验并讨论调整。宿主 OOM、限额未生效、旧版不可用或清理失败均不通过。

## 分步实施与独立验收

每项由 SubAgent 执行，主 Agent 审核、集成并复验，记录命令、结果和未验项。每项独立提交，提交前等待用户指令。F3.1–F3.5 依据已确认的选型实施，先用专项测试独立验证，F3.6 统一切换所有生产入口。中间版本不作为隔离版部署。

依赖顺序为 F3.1 → F3.2 → F3.3 → F3.4 → F3.5 → F3.6 → F3.7。F3.1–F3.2 可先在 macOS 验收。F3.3 需要获准的同版本 Linux 隔离环境，不在生产机安装单元或做故障试验。每项可独立提交，后续复用同一版本的有效记录。

### F3.1 · 定义执行协议与错误分类

- [x] **目标与范围**　在 src/server 下定义仅供 Worker 与执行器使用的契约，复用框架、路径规则及 Zod。在服务端解析构建模式，固定阶段、执行标识、框架、输入文件、进度事件、终态与诊断。将两次连接分别定义为编译与浏览器验证。编译连接依次回报 typecheck、build，验证连接回报 runtime，保留现有 onStage 进度。用同一任务及修复轮次关联两阶段，每次执行标识唯一。按字节限制单文件、总量和消息长度，读取或分配内存前检查。暂不改变生产调用。
- [x] **验收**　只允许编译或验证，禁止传宿主路径、命令、挂载和环境变量。区分应用错误、基础设施错误和主动停止。仅应用错误可转换为现有 VerificationError。只有可信执行器确认进程退出、结果完整及临时资源回收后，才发送唯一成功终态。乱序、重复、超量、标识不符、未知终态及提前断连均不得发布。
- [x] **验证**　新增 tests/f3-*.spec.ts 契约测试，覆盖模式选择、错误配置、双框架合法消息和上述拒绝路径。纯逻辑即可，无需服务器。

### F3.2 · 准备可信运行文件与可用性检查

- [x] **目标与范围**　按两套锁文件准备只读模板依赖和浏览器运行文件清单。明确 Node、原生包、字体、Playwright、Chromium 及可信入口的版本关系。核对 [Worker 编译入口](../../tsconfig.worker.json)，显式纳入独立执行器入口，确保干净构建能产出。执行器不加载 Worker 的 local-env、Prisma 或模型模块。
- [x] **验收**　按执行模式检查所需运行文件。macOS 本地模式无需 bwrap 或 systemd，缺模板或版本不匹配时返回固定原因。运行时不联网安装。静态检查只证明依赖齐备，权限和进程启动由后续步骤确认。
- [x] **验证**　用干净构建目录检查两套清单及执行器入口，模拟缺失和版本漂移。实际编译与 Chromium 启动分别在 F3.4、F3.5 验收。

### F3.3 · 限制执行权限与回收资源

- [ ] **目标与范围**　按套接字激活方案在 deploy/systemd 和 src/server 实现固定执行服务、Worker 客户端和外部监督。用与正式服务相同的账号及附加组运行固定测试客户端，分别验证 Worker 可连接、Web 被拒绝、沙箱不能访问控制连接。启动前步骤只处理本实例的 memsw，校验失败时不得启动业务命令。建立连接后先核对实例的 v1 CPU、memory、memsw、pids 实际归属和限额，再接收输入。由可信端限制并发和截止时间。断连主动终止，外部超时兜底，按实例清理。正常退出清理本次实例和暂存目录，异常遗留仅回收能确认归属且不再活动的资源。
- [ ] **验收**　实际限制网络、权限、CPU、内存、进程数和写入。正常结束、启动失败、异常退出、超时及 Worker 断开均能回收。无法确认清理时阻止继续启动并给出脱敏原因，恢复后下一任务成功。
- [ ] **验证**　用可信探针读取临时标记、伪密钥和另一测试项目，尝试写只读区和连接受控测试端点，均应受阻。核对真实服务进程的四项限额，检查合计限额缺失时拒绝运行。用低测试限额触发超限，受控模拟超时、断连和执行器不可用，复核进程、目录、日志、配额事件和无关实例。

### F3.4 · 隔离编译并校验产物

- [ ] **目标与范围**　迁移 [build.ts](../../src/server/agent/build.ts) 的源码策略和编译阶段，复用 Vue 块、资源、模块与 CSS 检查。固定执行 tsc 或 vue-tsc，再运行 Vite。编译进程组退出后，执行器只回传受限产物，Worker 在私有目录按本轮暂存。封存文件清单与内容摘要，验证与发布均核对同一清单，拒绝增删和替换。按[预览路由](../../src/app/preview/[projectId]/[versionId]/[...resource]/route.ts)校验资源路径。
- [ ] **验收**　两框架按顺序产出可用静态文件。静态策略拒绝时不能触发 typecheck 进度。保留 Vite 8 的只读依赖加载方式。保留业务文件定位，编译超时不作类型错误。无效输出整批拒绝，不污染候选与发布目录。
- [ ] **验证**　复用 [React](../../tests/b6-build.spec.ts) 与 [Vue](../../tests/f1-build.spec.ts) 样例，分别注入类型、模板、导入和样式错误。另测缺入口、资源缺失、链接、路径冲突、超量和截断输出，核对清理。

### F3.5 · 隔离 Playwright 启动验证

- [ ] **目标与范围**　将内存路由、空存储握手、页面错误、ready 和可见内容检查移入只读产物验证器。迁移 b6-build、f1-build、g2-planning 和 tools.live 的 verifyInteraction 回调为固定测试场景，仅在测试入口启用固定交互断言。生产协议不接收测试脚本、函数或调试端口。
- [ ] **验收**　保留 iframe、CSP、禁用 Service Worker 和请求拦截。资源缺失、挂载异常、空白页面无法通过。浏览器缺失、启动失败或进程异常与应用错误分开，验证期间不能改写待发布文件。
- [ ] **验证**　两框架运行真实 Chromium，分别核对表单输入、提交和结果。注入页面异常、无 ready、缺浏览器和超时，检查分类与进程回收。收费脚本仅静态核对，离线复用其交互场景。

### F3.6 · 统一接入生成、修复、恢复和发布

- [x] **目标与范围**　在 buildAndVerify 统一选择本地或沙箱执行器，verifyAndPublish 和恢复分支共用入口。保留 macOS 显式本地路径，禁止沙箱失败后切换。同步 .env.example、开发脚本和使用说明，确保现有启动方式能发现配置错误。在 generateCandidate 前检查已知不可用条件，恢复分支直接检查执行器，保持 prepare-only 语义。逐阶段回传进度，任务停止后忽略迟到结果。在[版本服务](../../src/server/services/version.service.ts)将候选复制到未发布版本目录后、进入原事务前，核对源码与本轮输入以及 dist 与已验证清单。保留事务内任务、来源和基线复核。成功、失败及基线冲突均清理本轮临时资源。
- [ ] **验收**　明确的应用错误在原额度及轮次内修复，每轮全新验证。基础设施故障无修复请求，恢复全程零模型用量。发布内容与验证内容一致。基线变化、迟到消息和失败产物不能覆盖当前版。
- [ ] **验证**　使用隔离库、预设响应和真实执行器复跑 [修复](../../tests/f1-repair.spec.ts)、[恢复](../../tests/f2-restore-worker.spec.ts)与[工作台](../../tests/framework-preview.spec.ts)。模拟请求前不可用、构建中断连和验证后产物替换，分别核对零模型请求、不新增修复用量和拒绝发布。核对旧版交互与下一任务。用现有 Mac 本地启动与测试入口检查双框架可用，Linux 沙箱失联时检查进程记录确认无宿主回退。

[工作台用例](../../tests/framework-preview.spec.ts)直接调用 runNextJob，可证明业务流程。[进程用例](../../tests/worker-flow.spec.ts)覆盖 prepare-only 和缺密钥停止，尚未用独立 Worker 服务完成一次 Linux 发布。F3.6 在隔离 Linux 环境复用一项历史恢复样本，通过临时库、无密钥的真实 Worker 服务和正式权限配置，核对套接字连接、零模型调用、发布与 Web 读取。同步采集资源数据，无需为独立进程另建模型模拟服务。

### F3.7 · 双框架回归与目标机验收

- [x] **目标与范围**　补齐专项测试、资源记录、升级和故障处理说明。核对 F3.6 已同步的 .env.example、开发脚本提示和模式说明，更新[使用说明](../../README.md)、[环境](../environment.md)、[架构](../../Architecture.md)和总计划。回退时停止接收新构建，保留已发布预览，不启用旧宿主执行路径。
- [x] **验收**　按下表分别记录技术、容量和体验证据。未经验证的环境、框架和场景明确留空待验。目标机资源或隔离未达标时不宣告可部署。
- [x] **离线验证**　汇总各项验收记录并执行仓库要求的离线回归。同一代码版本已通过的回归直接引用记录。
- [ ] **目标机与体验验证**　只补测下表待验项。真实模型及生产操作分别需要明确授权。

## 验收记录

### F3.1 · 离线契约验收通过

[执行协议](../../src/server/sandbox/protocol.ts)采用 4 字节大端长度前缀和 UTF-8 JSON 控制帧，清单通过后按顺序读取原始文件字节。初始上限为控制帧 64 KiB、诊断 4 KiB、每批 128 个文件、单文件 4 MiB、每批共 16 MiB。文件数量覆盖本轮完整快照，与模型单轮变更文件数分开计算。[Worker 端](../../src/server/sandbox/worker.ts)校验进度顺序和唯一终态，确认连接正常结束后才返回结果或转换应用诊断。

- macOS arm64，Node.js 22.23.2，npm 10.9.8。主 Agent 在临时副本复验，`npm run test:backend -- f3-` 的 [8 项测试](../../tests/f3-protocol.spec.ts)全部通过，覆盖模式、双框架、越权字段、字节上限、乱序、标识不符、断连及错误分类。`npm run check`、`npm run build:worker`、`npm run build` 均通过。
- 本次仅通过内存数据模拟通信。F3.3 负责实际套接字读写、每连接单请求、断连回收及退出证据。F3.6 接入业务入口前，现有构建方式不变。未运行真实模型或服务器验收。

### F3.2 · 离线静态检查通过

[运行文件清单](../../src/server/sandbox/runtime.ts)依据各自锁文件核对模板、依赖版本、编译入口及目标平台原生文件。React 与 Vue 的 Vite 分别为 8.4.5、8.4.6，Rolldown 分别为 1.5.1、1.6.0。Playwright 1.66.1 对应 Headless Shell 修订版 1260。[独立入口](../../src/server/sandbox/executor.ts)本阶段只支持静态检查，准备方式见[环境说明](../environment.md#f32-沙箱运行文件静态检查)。

- macOS arm64，Node.js 22.23.2，npm 10.9.8。在临时副本空输出目录执行 `npm run build:worker`，确认独立入口未加载 local-env、Prisma、模型模块或宿主构建器。未设置浏览器通道时，旧缓存 1217 未被选用，本机选中 Chrome。分别移除两框架的 Oxide 二进制文件、样式入口，均返回 dependency。
- 首次 Web 构建发现测试子进程缺少 NODE_ENV，后续检查发现测试生成的 JS 被 ESLint 扫描。已限定测试环境并在用例结束时清理临时发布目录。复验 `npm run test:backend -- f3-` 通过 12/12，含 [F3.2 四项](../../tests/f3-runtime.spec.ts)。`npm run check`、`npm run build:worker` 和 `npm run build` 均通过。
- Linux 浏览器和字体使用模拟文件验证目录与版本检查。实际 Linux 发布目录、只读挂载、编译与浏览器启动未验，随 F3.3–F3.5 实施。本次未接入生产入口，未调用真实模型。

### F3.3 · 本地开发及离线验证通过，Linux 验收待安排

[Worker 客户端](../../src/server/sandbox/worker.ts)经[套接字](../../src/server/sandbox/connection.ts)请求[固定服务](../../deploy/systemd/mini-atoms-sandbox@.service)。[启动脚本](../../deploy/systemd/mini-atoms-sandbox-guard)核对实例归属后设置 memsw，以实例标记防止未确认回收时进入下一次执行。[执行器](../../src/server/sandbox/executor.ts)先[核验权限和限额](../../src/server/sandbox/limits.ts)，再发送握手。只允许在发送请求前的空握手阶段有限重连。业务和[测试探针](../../src/server/sandbox/probe.ts)使用不同握手，F3.3 提交时业务模式返回 unavailable。现有生产构建流程未切换。

- macOS arm64，Node.js 22.23.2，npm 10.9.8。首次监听临时 Unix 套接字被本地工具权限限制，经授权在临时目录复验。主 Agent 执行 `npm run test:backend -- f3- --workers=1` 通过 18/18，含 [F3.3 六项](../../tests/f3-executor.spec.ts)。真实本地套接字覆盖分段收发、断连、超时、重连及业务拒绝，使用模拟限额和探针。另以子进程确认 fd 0 可双向通信。
- `npm run check`、`npm run build:worker`、`npm run build`、脚本 `bash -n` 通过。启动脚本在临时文件模拟的控制组中验证错误归属、限额异常、重复进入、跨实例清锁和进程残留。未写入系统控制组。
- 按用户安排，保留 F3.3 的 Linux 验收项。按[测试机步骤](../environment.md#f33-隔离测试机验收待执行)检查实际单元兼容性、授权、隔离、超限与回收。系统单元尚未安装，未访问生产 ECS，未调用模型。

### F3.4 · 编译与产物校验离线通过，Linux 待验

[执行器](../../src/server/sandbox/executor.ts)在 F3.4 处理 compile 请求，F3.5 增加 verify。[编译沙箱](../../src/server/sandbox/compile.ts)只读提供本轮源码、对应模板的依赖及三个固定入口文件。[编译入口](../../src/server/sandbox/compile-entry.ts)复用[源码策略](../../src/server/agent/source-policy.ts)，再依次运行 tsc 或 vue-tsc 和 Vite。编译器标准输出与控制消息分开，阶段超时及未知故障不触发修复。

[产物检查](../../src/server/sandbox/artifacts.ts)核对 HTML、Vite 清单中静态及动态依赖和实际文件，剔除清单，仅回传允许的预览文件。Worker 私有暂存记录各文件的 SHA-256 摘要，读取暂存或复查未发布副本时核对文件集合与内容。清单检查无法证明应用行为，后续仍需浏览器验证。生产构建与发布入口在 F3.6 切换。

- macOS arm64，Node.js 22.23.2，npm 10.9.8，Chrome。临时副本运行 `npm run test:backend -- --workers=3`，173/173 通过，含 F3 的 26 项。新增 [双框架编译](../../tests/f3-compile.spec.ts)、[产物封存](../../tests/f3-artifacts.spec.ts)和[套接字编译消息](../../tests/f3-executor.spec.ts)共 8 项。原 React、Vue 表单在原有构建路径均通过交互回归。
- 新驱动使用可信样本在本机实际执行类型检查和 Vite。Vue 初始占位模板缺少生成规范要求的 script setup，按既有策略在类型检查前拒绝，使用合规组件通过。两框架真实产物均含 HTML、入口脚本、动态 App 脚本和 CSS，复查通过。套接字测试模拟编译返回，验证成功和超时分类。
- 首次工程检查发现回调名 use 触发 React Hook 规则，改名后 `npm run check`、`npm run build:worker`、`npm run build` 通过。未访问服务器或调用真实模型。Linux 只读挂载、实际编译与超限回收未验。

### F3.5 · 浏览器验证离线通过，Linux 待验

[Worker](../../src/server/sandbox/worker.ts)在独立的 verify 连接中只发送封存产物，成功后再次核对摘要。[执行器](../../src/server/sandbox/executor.ts)为验证设置 30 秒期限，[浏览器沙箱](../../src/server/sandbox/verify.ts)只读挂载 dist 并在退出后复查。应用错误可进入原修复流程，浏览器异常和超时按基础设施故障处理。F3.5 提交时尚未切换生产 Worker。

- [验证核心](../../src/server/sandbox/browser.ts)保留 Chromium 沙箱、受限 iframe、CSP、空存储握手、页面异常和可见内容检查。四处交互回调迁至[固定测试场景](../../tests/helpers/browser.ts)，交互测试额外打开一次浏览器读取同一份产物。生产协议拒绝测试场景、脚本与启动参数。收费脚本只静态核对，工具交互样例在[离线测试](../../tests/f3-browser.spec.ts)中复验。
- macOS arm64，Node.js 22.23.2，npm 10.9.8，Chrome。React、Vue 3 表单均从 0 输入并提交 12，结果为 12。另在独立临时目录只放三个运行文件、playwright 和 playwright-core，使用[独立入口](../../src/server/sandbox/browser-entry.ts)验证两套只读构建样本。每套四个文件验证前后的 SHA-256 摘要一致。
- `npm run check`、`npm run build:worker`、`npm run build` 和 `git diff --check` 通过。`npm run test:backend -- --workers=3` 首轮 174/177 通过，含 F3 全部 30 项。Vue 修复、恢复失败处理、版本列表三项超时。保持代码及超时限制不变，以 `npm run test:backend -- --last-failed --workers=1` 复测 3/3 通过，首次超时原因未确认。
- 未访问服务器或调用真实模型。Linux 实际挂载、Chromium 嵌套沙箱、资源限额及整组回收待隔离机验收。

### F3.6 · 统一构建与发布离线通过，Linux 待验

[Worker](../../src/server/workers/generation.ts) 在生成和恢复前预检。[构建入口](../../src/server/agent/build.ts) 每轮重新检查运行条件，按启动配置选择执行方式。业务文件在复制和读取前限制大小。发布前在未发布目录复核业务文件字节及产物清单和摘要，再以领取时的基线、来源和框架进入原事务。生成保留源码检查点并清理临时 dist，恢复清理整份候选。清理异常重试后只记固定提示。

- macOS arm64，Node.js 22.23.2，npm 10.9.8，Chrome。临时副本以根目录 `.env.local` 显式选用 local，模型密钥置空。隔离空库启动编译后的 Worker，确认本地模式、进程空值及显式 sandbox 的配置提示。未启动开发队列。
- [预检与断连](../../tests/f3-failure.spec.ts) 使用预设响应、模拟运行条件和真实临时 Unix 套接字。配置错误时零请求，编译收到 typecheck 后断连只保留规划与生成两笔用量，无修复或发布。[构建快照](../../tests/f3-build.spec.ts) 和[发布测试](../../tests/f3-flow.spec.ts) 覆盖源文件与产物替换、任务停止、旧版保留及未发布目录清理。
- `npm run check`、`npm run build:worker`、`npm run build`、`bash -n mini-atoms.sh` 通过。后端 `npm run test:backend -- --workers=2` 首轮通过 175/181。React 生成、Vue 修复、运行文件检查、用量、规划及纠正提示共六项超时，原超时限制下 `npm run test:backend -- --last-failed --workers=1` 通过 6/6，原因未确认。
- 调整候选目录清理异常处理后，以 `npm run test:backend -- f3- f1-repair f2-restore-worker b3-worker --workers=1` 复验 41/41 通过，含全部 34 项 F3 用例。
- 生产构建配合 `PLAYWRIGHT_CHANNEL=chrome PLAYWRIGHT_PRODUCTION=1 PLAYWRIGHT_PORT=32147`，依次运行 `npm run test:worker` 和 `npm run test:e2e -- --workers=2`。Worker 首轮 5/6，双框架创建、修改、旧版交互、恢复零用量和恢复后追加截止日期通过。独立 Worker 缺密钥场景因临时目录未提供模式及运行文件提前停止。修正[测试环境](../../tests/worker-flow.spec.ts)后，`npm run test:worker -- worker-flow` 两项通过。端到端测试 19/19 通过。一次并行检查遇到 Playwright 重建 test-results，改为串行复验。
- 未访问生产服务器，未调用真实模型。真实 Linux Worker 权限、无宿主回退的进程记录、恢复发布和 2C2G 资源回收待隔离机验收。

### F3.7 · 离线回归与目标机验收记录

本机为 macOS arm64，Node.js 22.23.2、npm 10.9.8、Chrome。沿用 [F3.6](#f36--统一构建与发布离线通过linux-待验) 提交 `f77e10c` 的记录，首次失败及复测分开统计。已核对 [.env.example](../../.env.example)、[开发脚本](../../mini-atoms.sh)、[模式读取](../../src/server/lib/build-mode.ts)和 [Worker 附加配置](../../deploy/systemd/mini-atoms-worker.service.d/sandbox.conf)。可信 Mac 显式选 local，Linux 只用 sandbox。

| 框架 | 本机类型检查、Vite、Chrome | 表单与版本操作 |
| --- | --- | --- |
| [React](../../tests/b6-build.spec.ts) | tsc、构建、启动均通过 | 从 0 提交 12 得 12。待办 V1 加筛选得 V2，跨标签页另发 V3，恢复 V1 得 V4，追加截止日期得 V5 |
| [Vue 3](../../tests/f1-build.spec.ts) | vue-tsc、构建、启动均通过 | 从 0 提交 12 得 12。待办 V1 加筛选得 V2，恢复 V1 得 V3，追加截止日期得 V4 |

[工作台联调](../../tests/framework-preview.spec.ts)对两种框架均验证了旧版可操作、试用数据不写回、恢复时请求数为零且用量不变、恢复后修改基线正确。首建和修改使用预设响应。关页重开、跨项目隔离和启动失败回退另见[进程](../../tests/worker-flow.spec.ts)和[预览](../../tests/preview.spec.ts)用例。

**目标机证据待补。** [选型第二轮](014-bubblewrap-preflight.md#第二轮-react-样本验证)测得 React 单样本 tsc、Vite、Chromium 三个临时单元的内存峰值分别为 162.4、152.9、162.6 MiB。正式实现合并类型检查与 Vite，且另有限制 memsw 的启动步骤。下表只记录正式实例，不能用选型值或 Mac 数据填充。

| 隔离机样本 | 编译 / 浏览器耗时 | 两阶段各自 memory 与 memsw 峰值、线程峰值、CPU 节流 | 整机最低 MemAvailable、换页、旧版响应 | 回收、磁盘增量和下一任务 |
| --- | --- | --- | --- | --- |
| React | 待测 | 待测 | 待测 | 待测 |
| Vue 3 | 待测 | 待测 | 待测 | 待测 |

**故障与时限。** 本次审查发现执行器回复终态时 systemd 可能尚未完成清理，两个阶段的单独计时也没有覆盖封存与复核。沿用既有实例标记，[Worker 连接](../../src/server/sandbox/connection.ts)在预检及收到业务握手后的请求结束时最多等 10 秒，仅在确认标记不存在时放行。残留或检查失败不允许进入模型修复或发布。[整轮时限](../../src/server/sandbox/worker.ts)覆盖两次连接、封存、复核和候选复制。时限到达后中止连接，在文件操作边界拒绝迟到结果。清理核实仍有独立上限。

[离线故障用例](../../tests/f3-failure.spec.ts)使用真实临时 Unix 套接字和隔离库，模拟 Linux 预检、编译器及浏览器。预检报告未清理时没有模型请求。编译中断后保留已有的两笔用量，不发修复请求。同一 Worker 在同一项目受理下一项任务，经编译和验证两个连接发布 V1，核对发布字节。[执行器用例](../../tests/f3-executor.spec.ts)用临时标记和模拟时钟覆盖残留、移除、读取失败、整轮超时，不能据此认定真实 cgroup 已回收。

**本次复验。** 在临时副本运行 `npm run test:backend -- f3- b6-build f1-build f1-repair f2-restore-worker --workers=1`，44/44 通过，含全部 36 项 F3 测试。未变动的工作台、首页和其他后端场景沿用上次结果。未连接服务器，未调用真实模型。

`npm run build:worker`、`npm run build`、`npm run check`、`git diff --check` 通过。首次工程检查时 ESLint 扫描到测试生成的压缩文件，已排除 `test-results/**` 后复验通过，仍检查测试源码。运维说明的 Shell 片段只核对 Bash 语法，未在 Linux 执行。

### 验收范围与结论

工程改动按[开发指南](../../AGENTS.md)执行 npm run check、npm run build，涉及 Worker 加跑 npm run build:worker。专项测试采用 `npm run test:backend -- f3-`。涉及真实执行器的后端测试用 `--workers=1` 避免多个测试争用同一沙箱。常规回归可在 Mac 本地构建。Linux 专项只覆盖本地无法证明的权限、限额、回收、沙箱执行与接入路径，缺运行条件时明确记为未验。测试用临时数据库、项目目录和空闲端口，不能连接开发队列。仅文档执行 git diff --check。

| 类别 | 操作与证据 | 结果 |
| --- | --- | --- |
| 离线技术 | 本轮工程检查、双端构建与专项回归，结合 F3.6 的后端、Worker 和端到端记录 | 通过，含复测 |
| 离线版本与故障 | [替换防护和迟到结果](../../tests/f3-flow.spec.ts)、[基线变化与回退](../../tests/f2-restore-worker.spec.ts)、[预检及断连](../../tests/f3-failure.spec.ts)。本机使用临时库和套接字 | 离线通过 |
| Linux 隔离与回收 | 在获准的隔离机按[环境说明](../environment.md#linux-沙箱升级与故障处理)验证授权、网络与文件边界、进程归属、限额和异常回收。通过无密钥 Worker 恢复样本核对发布及 Web 读取，确认故障后无宿主回退、旧版可操作、下一任务成功 | 待验 |
| 2C2G 容量 | 与上述双框架联调同步采样，填入上表。仅在发现异常时追加针对性复测 | 待验 |
| 真实体验 | 获明确授权后在测试环境用真实模型分别创建两框架应用，手动复核四版操作、旧版连续可用、恢复零用量及恢复后追加日期。记录交互、耗时、用量与异常，原题另列 | 待授权、待验 |

**暂不部署。** 真实权限、资源预算或回收结果未确认时，不切换生产 Worker。出现故障时保留已发布预览，暂停新构建，不启用旧宿主执行路径。
