# 011 · F1 生成应用支持 React 与 Vue 3

**状态**　[决策 024](../decisions/024-generated-app-framework.md) 已采纳方案 A，F1.1–F1.6 离线通过，真实模型及面试原题待验。对应[核心改造计划](010-core-improvements.md)的 F1。

## 交付目标

用户输入「用 Vue 3 做一个可增删、可勾选的待办清单」，得到实际使用 Vue 3 的可交互应用。追加「增加未完成筛选」时继续使用 Vue 3，保留已有清单。指定 React 或省略框架时沿用 React。平台仍使用 Next.js，工作台仍通过同端口 iframe 预览。

本轮只支持新建时确定框架。不提供跨框架迁移、额外模型路由请求、任意依赖安装或第二套 Agent Loop。版本恢复和操作系统级隔离分别由 F2、F3 处理。

## 框架选择与提示规则

[生成入口](../../src/server/agent/generate.ts)先复制模板，再调用规划器。因此，首次受理时就要确定框架。服务端通过本地规则从首次需求中识别明确的技术要求，写入项目，Worker 按项目读取。模型无权改变框架或指定模板路径。

| 输入情形 | 受理行为 |
| --- | --- |
| 「用 Vue 3」「请用 vue3」「基于 Vue.js 开发」 | 选 Vue 3，忽略大小写与版本前空格 |
| 「用 React」「做个清单」「做一个 Vue 教程目录」「不要 Vue，用 React」 | 选 React，区分技术指令、内容主题与否定表达 |
| 「不用 React，改用 Vue 3」 | 选 Vue 3 |
| 同时明确要求两套框架、指定 Vue 2 等不支持的版本 | 受理前提示支持范围，不创建收费任务 |
| 已有项目要求切换框架 | 提示沿用原框架，保留输入和原预览，不创建任务、不扣额度 |

首版保留现有输入框，不新增选择器。工作台不常驻显示框架，只有后续明确要求切换时才提示沿用原框架。普通业务需求继续按现有规则直接执行。

## 分步实施与独立验收

按 F1.1 至 F1.6 顺序推进。前五步通过内部测试显式指定框架，公开创建入口保持原行为，待全流程可用再开放 Vue 3。每步记录实际命令、结果和未验证项。

### F1.1 · 框架定义与旧数据兼容

- [x] 在[项目模型](../../prisma/schema.prisma)新增 `Project.framework`，取值限定为 `react`、`vue3`。提交增量迁移，历史项目默认 React。修改任务从所属项目读取，不从对话或文件名重新推断。
- [x] 建立服务端固定配置表，集中声明模板目录、入口、可读可写范围、业务依赖及检查命令。未知值停止处理，不拼接用户提供的路径。单独测试上述需求识别规则。
- [x] **验收**　在空库和带 React 项目、版本与任务的旧库副本分别迁移。核对版本指针、历史任务和原文件不变。两个框架交替领取任务不串配置，非法值在模型调用前被拒绝。

**F1.1 验收记录**　[增量迁移](../../prisma/migrations/20261223000200_project_framework/migration.sql)通过 SQLite CHECK 限定项目框架。[配置与识别规则](../../src/server/lib/framework.ts)已独立测试，公开创建仍默认 React。[Worker](../../src/server/workers/generation.ts)在准备候选目录之前拒绝未知配置，并暂时阻止 Vue 3 任务进入 React 生成流程。此阶段不验证 Vue 3 生成。

- `npm run test:backend -- f1-` 的 [5 项离线测试](../../tests/f1-framework.spec.ts)全部通过。覆盖需求识别、配置白名单、旧版源码与记录保留、交替领取及追加需求的框架归属。被阻止的任务没有模型用量记录。
- 另用改造前五次迁移创建临时旧库，写入已发布版本和完成任务，连续执行两次 `npm run db:migrate`。首轮新增字段，第二轮无待执行迁移。原项目为 React，版本指针、任务状态、数据库完整性与外键检查均正常。
- Node.js 22.23.2、npm 10.9.8 下，`npm run db:generate`、`npm run check`、`npm run build:worker` 和 `npm run build` 通过。受限环境首次运行后端测试时 Chrome 启动失败，影响 7 项。使用本机 Chrome 复跑，`npm run test:backend` 126/126 通过。生产构建在 32147 端口依次运行 `npm run test:worker` 4/4、`npm run test:e2e` 18/18 通过。未调用真实模型，未升级开发库或线上库。

### F1.2 · 最小 Vue 3 模板

- [x] 与 [React 模板](../../templates/react/)并列新增 [Vue 3 模板](../../templates/vue/)，独立安装并锁定 Vue 3、TypeScript、Vite、Vue 插件、vue-tsc 和样式依赖。首版业务代码只引入 Vue 与本地允许的模块。
- [x] 固定 `src/main.ts`，先初始化存储，再加载 `src/App.vue`。沿用存储接口、基础样式、挂载节点与 ready/error 消息。挂载失败不能发送就绪消息。
- [x] **验收**　两套模板分别执行 `npm ci`、`npm run typecheck`、`npm run build`，使用对应的 `--prefix`。通过浏览器测试确认能挂载、读写和重载，启动异常发送错误信号。无需调用模型。

**F1.2 验收记录**　两套模板在各自的干净临时目录执行 `npm ci`、`npm run typecheck`、`npm run build`，均通过。[Vue 锁文件](../../templates/vue/package-lock.json)使用 Vue 3.5.48、Vite 8.4.6、@vitejs/plugin-vue 6.1.2 和 vue-tsc 3.4.5。临时副本的 App.vue 注入类型错误后，vue-tsc 报 TS2322，恢复后通过。

- [浏览器专项测试](../../tests/f1-templates.spec.ts) 2/2 通过。在受限 iframe 中，两套模板均读取初始值 7，点击写入 8，重载后仍显示 8。Vue 的 onMounted 抛出异常时只上报错误，未发送就绪信号。
- `npm run check`、`npm run build` 通过。本机 Chrome 下 `npm run test:backend` 128/128 通过。测试使用临时组件和父窗口模拟存储快照，未调用真实模型，尚未接入 Vue 生成与工作台发布流程。

### F1.3 · 候选文件、工具和检查点

- [x] 修改[文件规则](../../src/server/agent/files.ts)、[只读工具](../../src/server/agent/read-tools.ts)和[任务检查点](../../src/server/agent/task-checkpoint.ts)。首次使用对应模板，修改复制当前发布快照，恢复时按同一框架复核基线。
- [x] Vue 可写 `src/App.vue`、`src/styles.css`，以及 `src/components/` 的 Vue 组件和 `src/composables/`、`src/utils/` 的 TypeScript 文件。入口、存储、基础样式和依赖摘要按[决策 020](../decisions/020-template-read-access.md)只读，配置与锁文件隐藏。React 保持原规则。
- [x] [源码摘要](../../src/server/agent/source-index.ts)使用 Vue 单文件组件解析器提取脚本、依赖和组件接口，复用现有 TypeScript 分析。无法可靠提取时标明需读原文，禁止捏造接口。
- [x] **验收**　两套候选分别测试列目录、搜索、读写、跨框架文件拒绝、路径越界和模板保护。第二项任务中断后只恢复该项，前序成果不变。Vue 组件的 props 和事件可被后续任务查到。

**F1.3 验收记录**　`npm run test:backend -- --grep F1.3` 6/6 通过。测试显式设置项目框架，使用临时项目、数据库和离线交付结果，未调用真实模型。

- [文件、工具与恢复](../../tests/f1-files.spec.ts)覆盖两套模板的可读、可写与隐藏文件。包含跨框架或越界路径的写入整批拒绝。Vue 书架的 T2 从上下文获得 T1 的 `bookTitle` 参数与 `removeBook` 事件。模拟 T2 部分写入后中断，仅恢复 T2，调用顺序为 T1、T2、T2。基于已发布快照修改卡片时，原版源码保持不变。
- [组件摘要](../../tests/f1-index.spec.ts)覆盖继承类型、导入与事件，排除组件实现、注释和默认值。使用与模板一致的 `@vue/compiler-sfc` 3.5.48 解析单文件组件，沿用 TypeScript 语法树与每文件 1,500 字符上限。动态声明仅列出可确定的键，并提示按需读取源码。
- `npm run check`、`npm run build`、`npm run build:worker` 通过。本机 Chrome 下 `npm run test:backend` 134/134、`npm run test:worker` 4/4、`npm run test:e2e` 18/18 通过。工作台回归使用 React。
- 快照测试使用临时构建产物验证文件复制。Vue 提示词、实际构建验证和公开创建仍分别由 F1.4、F1.5、F1.6 交付。

### F1.4 · 规划、分项生成与纠正

- [x] 统一适配[提示词](../../src/server/agent/prompts.ts)、[协议示例](../../src/server/agent/protocol.ts)、规划反馈、任务上下文及工具循环。只提供当前框架的规则、依赖和入口。保持现有 JSON 结构、任务数、文件数、工具次数和项目额度。
- [x] Vue 首建必须修改 `src/App.vue`，使用 `<script setup lang="ts">` 与 `<template>`，样式统一写入 `src/styles.css`。追加修改可只改子组件。错误提示和会话重建沿用同一框架。
- [x] **验收**　离线输入两组计划和多任务交付。Vue 计划误写 App.tsx 时给出 App.vue 纠正提示，反向同验。复查合法计划、只改组件、工具恢复、重复计费防护和预算耗尽路径。

**F1.4 专项验收**　运行 `npm run test:backend -- f1-generation`，[React 与 Vue 3 两组离线测试](../../tests/f1-generation.spec.ts)均通过。用临时库和预设响应检查 SDK 请求，未调用真实模型。

- 首次规划故意指定另一框架的入口。初版测试复现 Vue 示例仍为 App.tsx、React 纠正提示未指出入口的问题。改造后，系统示例与重试反馈均使用当前项目入口。Vue 提示要求 `<script setup lang="ts">`、`<template>` 和独立样式文件。
- T2 在读取入口后收到空正文，重建会话时保留剩余 14 次工具调用额度，重新读取文件。再次交付错误入口时整批拒绝，纠正后成功写入。T1 只执行一次。基于临时快照追加需求时仅修改子组件，入口内容不变。
- 每个框架分别模拟 11 次请求，每次 10 Token，产生 11 条用量记录，含 3 次工具调用。额度耗尽后拒绝新任务。测试中的临时构建产物仅用于建立修改基线，Vue 实际构建和工作台验收留待 F1.5、F1.6。
- `npm run check`、`npm run build:worker`、`npm run build` 通过。本机 Chrome 下 `npm run test:backend` 136/136、`npm run test:worker` 4/4 通过。工作台联调使用 React。

### F1.5 · 构建、浏览器验证与自动修复

- [x] [构建器](../../src/server/agent/build.ts)使用对应可信模板与依赖。React 用 tsc，Vue 用 vue-tsc，随后执行 Vite 和现有浏览器验证。命令来自服务端固定配置，保留超时和环境限制。
- [x] Vue 文件先解析再校验脚本导入、模板资源引用和块类型。首版拒绝外部块、预处理器、自定义块、内联 style 块及越界资源引用。仅检查脚本不足以覆盖模板编译时产生的资源请求。
- [x] [修复流程](../../src/server/agent/verify.ts)识别 .vue 诊断路径，按框架选择兜底入口。修复后重新执行完整验证，失败不替换已发布版本。
- [x] **验收**　两种框架分别通过正常构建并实际操作表单。注入类型错误、Vue 模板语法错误、非法资源引用和挂载异常，核对拦截阶段、修复文件及复验结果。超出修复上限时旧版本可用。

**F1.5 专项验收**　使用临时数据库与候选目录，实际执行模板类型检查、Vite 生产构建和 Chrome 浏览器验证。只替换模型响应，未调用付费模型。

- [Vue 构建测试](../../tests/f1-build.spec.ts)与 [React 构建回归](../../tests/b6-build.spec.ts)均通过。在两套表单中输入 12 并保存，合计均从 0 变为 12。Vue 类型错误定位到 App.vue，挂载错误归入运行验证阶段。
- 22 个无效 Vue 样例在启动外部编译命令前被拒绝，覆盖外部块、样式块、预处理器、非法导入、资源引用和模板语法错误。对静态及具名绑定的资源属性采取保守限制，仅保留静态页内锚点。该检查不能替代 F3 的构建隔离。
- [修复与发布保护](../../tests/f1-repair.spec.ts)验证了两次交付。首次只把 TS2322 指向的 Card.vue 正文发给修复请求，修复后重新构建、挂载并发布。修改版挂载失败时选中 App.vue，模拟修复引入类型错误，达到本例的一轮修复上限后停止，版本数量、发布指针、原入口源码和预览 HTML 均未改变。
- `npm run check`、两套模板类型检查、`npm run build:worker`、`npm run build` 通过。本机 Chrome 下 `npm run test:backend` 140/140、`npm run test:worker` 4/4、`npm run test:e2e` 18/18 通过。公开入口和工作台联调仍使用 React。

### F1.6 · 开放入口与端到端验收

- [x] 在[创建事务](../../src/server/services/project.service.ts)接入已确认的识别方案。验证首页提交、工作台追加、刷新重开和旧项目升级。确认部署包包含两套模板及构建依赖，更新 README、AGENTS、环境说明、架构及相关决策。
- [x] **离线回归**　用隔离库运行 `npm run check`、`npm run build`、`npm run build:worker`、`npm run test:backend`，再依次运行 `npm run test:worker`、`npm run test:e2e`。按[环境说明](../environment.md)核对浏览器。新增用例纳入相应套件。
- [ ] **真实验收**　仅在明确授权后使用真实模型。对下表逐项记录框架证据、交互结果、版本号、用量和异常。核对模板依赖、实际挂载入口和生成源码，不能只看页面文案或截图。

| 场景 | 操作与通过条件 |
| --- | --- |
| 同题对照 | 两个新项目分别指定 Vue 3、React 创建待办清单。新增两条、勾选一条、删除另一条，刷新后剩余项及状态正确 |
| 追加需求 | 两个项目分别增加未完成筛选。生成时旧版仍可操作，新版就绪后切换，原有记录可读且筛选正确 |
| 默认与兼容 | 无框架指令的新项目使用 React。迁移前的 React 项目可预览、修改和重新发布 |
| 面试复验 | 原题可用后，两题均明确指定 Vue 3，分别核对框架和原题交互清单。原题缺失时标记未验证 |

**完成条件**　逐项填写 F1.1–F1.6 结果。离线通过、真实模型验收、面试原题复验分别记录。F1 不改变现有主机构建隔离限制。

**F1.6 离线验收**　Node.js 22.23.2、npm 10.9.8 和本机 Chrome 下，`npm run check`、`npm run build:worker`、`npm run build` 通过。隔离库运行 `npm run test:backend` 141/141 通过。生产构建在 32147 端口依次运行 `npm run test:worker` 6/6、`npm run test:e2e` 18/18 通过。补充否定与标题识别后，重新构建并复验双框架工作台 2/2 通过。

- [入口测试](../../tests/f1-framework.spec.ts)覆盖默认 React、指定框架、内容主题、冲突、主版本不支持、跨游客访问及未知配置。普通修改无需重复指定框架。首次要求两套框架或不支持的主版本时不创建项目。
- [工作台联调](../../tests/framework-preview.spec.ts)从首页分别创建 Vue 3 与 React 清单。两者均核对发布快照的依赖、挂载入口和应用源码。V1 新增两项、勾选一项、删除另一项，刷新后状态正确。明确要求切换时才提示沿用原框架，输入保留，任务和用量记录数量不变。提交普通修改后提示消失，旧版可继续添加待办，V2 可筛选未完成项。每个项目模拟 4 次请求，共 40 Token，无真实费用。
- 独立临时库用前五次迁移和 React V1 构建快照验证升级。初次用 SQL 直接写入追加任务，文本时间戳与 Prisma 查询不匹配。改用 Prisma 创建消息与任务后，Worker 按迁移默认值 React 读取原版并发布 V2，V1 源码不变。未修改开发库或线上库。
- 核对 Git 归档含两套模板、入口、依赖清单和锁文件。依赖需按[环境说明](../environment.md)在部署目标安装。未部署 ECS，未调用真实模型，未取得面试原题。

**F2 规划前复核**　核对 F1.1–F1.6 的提交、实现与验收记录。Node.js 22.23.2、npm 10.9.8 下，`PLAYWRIGHT_CHANNEL=chrome npm run test:backend -- f1-` 在受限环境首次通过 16/20，出现 Chrome 启动异常。沙箱外使用本机 Chrome 复跑通过 20/20。沿用已有 Web 生产构建，按[环境说明](../environment.md)复跑 `framework-preview`，React 与 Vue 3 均通过（2/2）。本次只复跑专项离线测试，真实模型及面试原题仍待验。
