# 014 · 沙箱与安全构建技术选型

**状态**　选型已完成，见[决策 027](../decisions/027-build-sandbox.md)。

**结论**　首选 Bubblewrap + systemd + cgroup v1。仅当实现出现无法解决的阻塞时重新评估备选。

## 任务边界与交付

- [x] 按[服务器检查清单](014-bubblewrap-preflight.md)记录目标机条件、未知项和阻塞项。只读调查与后续隔离试验分开授权。
- [x] [第一轮](014-bubblewrap-preflight.md#第一轮最小探针)验证基础隔离、资源限额及正常回收。
- [x] [第二轮](014-bubblewrap-preflight.md#第二轮-react-样本验证)完成 React 构建和 Chromium 表单交互。

本任务不改 Worker、数据库和发布流程，不迁移服务器，不调用模型。独立于 F3.1–F3.7 验收和提交。试验仅使用合成数据，生产部署另行安排。

## 隔离哪些步骤

[生成与修复](../../src/server/agent/verify.ts)和[历史恢复](../../src/server/workers/generation.ts)都调用 [buildAndVerify](../../src/server/agent/build.ts)。本次关注每个候选版本的验证。Next.js 生产构建、Worker 编译和模板依赖安装属于可信发布准备。

| 顺序 | 当前步骤 | 建议执行位置与边界 |
| --- | --- | --- |
| 1 | 首建从模板开始，修改取当前发布源码，恢复取指定历史源码 | Worker 复核项目、框架、基线、文件类型和大小，只交付本轮白名单业务文件。规划期源码索引仍在宿主，需限制输入 |
| 2 | 临时工程复制模板，检查导入、CSS、Vue 块和资源，链接模板依赖 | 编译沙箱内执行构建前静态检查。按[框架配置](../../src/server/lib/framework.ts)提供只读入口、配置及独立依赖。React 与 Vue 按各自锁文件预装，运行时断网 |
| 3 | React 用 tsc，Vue 用 vue-tsc，均带 `--noEmit --pretty false` | 编译沙箱。类型通过才执行下一步，分别记录耗时与错误 |
| 4 | `vite build --configLoader runner` 生成 dist | 同一编译沙箱，只能写临时区和有上限的输出区。保留 runner，避免向共享依赖写入 |
| 5 | 当前浏览器验证读取 HTML、JS、CSS，随后复制整个 dist | 编译进程组退出后由 Worker 限量接收普通文件，拒绝越界、链接和额外文件。只读封存 index.html 及允许的 assets 下 JS、CSS |
| 6 | Playwright 启动 Chromium，在受限 iframe 内拦截资源请求，用空存储检查挂载、ready、异常和可见内容 | 第二个沙箱只接收封存产物和可信验证器。保留 Chromium 内部沙箱、CSP、私有 IPC，不开端口。另用固定表单操作复验 |
| 7 | 通过后复制快照并在短事务中发布 | [版本服务](../../src/server/services/version.service.ts)只发布已验证的同一份产物。沙箱无权访问数据库和发布目录。失败保留旧版，恢复不修复、不计模型用量 |

## 同一标准下的方案对比

| 方案 | 优势 | 成本与风险 | 选择条件 |
| --- | --- | --- | --- |
| 仅用 [Bubblewrap](https://github.com/containers/bubblewrap) | 按进程创建文件系统和网络等命名空间，可复用固定依赖，无新增常驻引擎 | 挂载策略自行维护，单独使用缺少整组 CPU、内存、任务数配额及外部监督 | 不独立采用 |
| Bubblewrap + systemd 239 + cgroup v1 | 复用现有系统和命名空间，无需切换层级 | 控制器分开挂载，需逐组验证，memsw 无法单独证明禁用交换 | [首选实施方案](014-bubblewrap-preflight.md#硬件与-v1-验证方案)，限额或回收不可靠则停止 |
| Bubblewrap + [systemd 资源控制](https://manpages.debian.org/trixie/systemd/systemd.resource-control.5.en.html) + [cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html) | 复用现有 systemd，按阶段设置限额和终止整组进程，免维护容器镜像 | 需维护 Linux 运行库、挂载白名单、服务授权和 Chromium 兼容性。macOS 需 Linux 虚拟机或测试机 | 现机未启用，作为替代环境验证。服务身份能按固定策略启动，实际控制器、双层沙箱和清理全部通过才推荐采纳 |
| 短生命周期 Docker 容器 | 可复现镜像，依赖、资源配置和生命周期工具集中 | 引擎常驻、镜像占磁盘，需限制[引擎控制权限](https://docs.docker.com/engine/security/)。[Rootless 限额](https://docs.docker.com/engine/security/rootless/troubleshoot/)也依赖 cgroup v2 和 systemd | 当挂载维护或环境复现成本过高时复测。缺少 v2 时不能假设换 rootless Docker 就能解决 |
| 独立 Linux 构建节点 | 将编译和浏览器峰值移出 Web 主机，可单独扩容 | 新增机器、鉴权、源码传输、产物校验及断连处理。节点内仍需沙箱 | 同机资源不足或需更强主机隔离时另行评审，未经授权不外发源码 |

**建议分两阶段串行。** 单沙箱少一次启动，但浏览器能接触编译依赖和源码。三沙箱便于分开限制类型检查和 Vite，代价是重复准备同一工程。两阶段方案让编译进程退出后再启动浏览器，便于分开判断内存峰值和故障。若启动成本过高，再对照单沙箱测量。

**权限设计待确认。** [现有 Worker](../../deploy/systemd/mini-atoms-worker.service)是系统服务。优先试由管理员预置、仅接收受控任务标识的固定服务模板，或经核验的专用用户管理器。限制每阶段运行时间，整组终止，按任务回收临时空间。禁止赋予 Worker 通用 sudo、任意 systemd 单元创建或 Docker 引擎控制权。单独启动的服务不能继承 Worker 的密钥、主目录、文件描述符或管理套接字。

**共同底线。** 使用非特权身份、最小只读运行环境、独立 PID/IPC/网络、有限写区和日志。验证 [Chromium 内部沙箱兼容性](https://playwright.dev/docs/docker)，禁止以关闭沙箱、共享宿主 IPC 或开放宿主根目录解决兼容问题。隔离不可用时停止，禁止宿主回退。只有明确的应用错误进入原有修复循环，基础设施失败不消耗修复额度。同机方案仍共享内核，不能据此开放不可信公网访问。

## 如何做决定

两轮实测已确认当前 ECS 能隔离执行构建工具和 Chromium，选型结束。[F3](010-core-improvements.md) 实施时随代码验收权限、超限回收、双框架兼容和发布保护。无需单独安排第三轮。
