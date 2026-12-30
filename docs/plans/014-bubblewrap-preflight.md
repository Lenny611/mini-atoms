# Bubblewrap 技术可行性验证 · 服务器检查清单

对应[沙箱与安全构建技术选型](014-sandbox-selection.md)。**2026-12-30 已完成线上 ECS 只读检查及单独获准的第一轮最小探针、第二轮 React 样本验证。Vue 与故障试验未执行。** 本文用于判断能否进入隔离试验，不能凭只读结果宣布方案可用。

[008 部署记录](008-ecs-deployment.md)曾记录 Alibaba Cloud Linux 3、2 核 2 GB、2 GiB Swap、非登录账号 mini-atoms、systemd 系统服务和 React 模板。旧版 Chromium 在宿主启动成功。本次结果见文末。

## 执行约定

取得目标机只读检查授权后，在 Linux Bash 中逐段执行。优先使用已有普通账号，无权限就记「未确认」，不切换 root、不修改权限或内核配置。命令不安装软件、不启动任务、不重启服务。不要运行无字段限制的 systemctl show、systemctl status，不要打印环境变量、进程参数、读取服务环境文件或上传完整日志。只回填末尾表格，隐藏 IP、主机名、个人路径、账号标识和项目内容。

## 1. 系统、内核与运行位置

```bash
grep -E '^(NAME|VERSION_ID)=' /etc/os-release
uname -rm
getconf GNU_LIBC_VERSION
nproc
ps -p 1 -o comm=
systemctl --version | head -n 1
systemd-detect-virt
id -u
```

记录发行版、内核、架构、glibc、可见 CPU 数、PID 1 和虚拟化类型。只报告当前身份是否为 root 或 Worker 服务用户。若处于另一层容器内，需额外确认外层权限和配额。nproc 不等于可用 CPU 配额。

## 2. Bubblewrap、命名空间与安全策略

```bash
for tool in bwrap systemd-run unshare; do
  command -v "$tool" || printf '%s missing\n' "$tool"
done
if command -v bwrap >/dev/null; then
  bwrap --version
  stat -Lc '%A %U:%G' "$(command -v bwrap)"
  bwrap --help | grep -E -- 'unshare-(user|pid|ipc|net)|ro-bind|clearenv|die-with-parent|seccomp'
fi
for key in user.max_user_namespaces user.max_mnt_namespaces user.max_pid_namespaces user.max_net_namespaces user.max_ipc_namespaces kernel.unprivileged_userns_clone kernel.apparmor_restrict_unprivileged_userns; do
  sysctl "$key"
done
for ns in user mnt pid ipc net; do
  test -e "/proc/self/ns/$ns" && printf '%s present\n' "$ns"
done
if command -v getenforce >/dev/null; then getenforce; fi
if test -r /sys/module/apparmor/parameters/enabled; then cat /sys/module/apparmor/parameters/enabled; fi
```

- 缺 bwrap 记「缺组件」，后续另行安排测试机安装。记录发行版打包版本及是否带 setuid，不能直接假定与上游行为一致。参见 [Bubblewrap](https://github.com/containers/bubblewrap) 和 [bwrap 参数](https://manpages.debian.org/trixie/bubblewrap/bwrap.1.en.html)。
- 所需命名空间上限为 0 或明确禁止非特权创建时，当前普通用户路径受阻。非零仅表明有配额。部分内核没有特定 sysctl，缺键不代表关闭。
- SELinux、AppArmor 启用本身不判失败。记录强制策略，后续以服务身份验证创建和嵌套权限，不关闭保护。命名空间文件存在也不能证明有权创建。

## 3. Worker 的真实运行约束

```bash
for unit in mini-atoms-web.service mini-atoms-worker.service; do
  systemctl show "$unit" -p LoadState -p ActiveState -p User -p Group \
    -p Slice -p ControlGroup -p Delegate -p KillMode -p NoNewPrivileges \
    -p RestrictNamespaces -p PrivateUsers -p ProtectControlGroups \
    -p MemoryCurrent -p MemoryMax -p TasksCurrent -p TasksMax -p CPUQuotaPerSecUSec
done
pid=$(systemctl show mini-atoms-worker.service -p MainPID --value)
if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && test -r "/proc/$pid/status"; then
  grep -E '^(NoNewPrivs|Seccomp|Threads|VmRSS|VmSwap):' "/proc/$pid/status"
fi
if id -u mini-atoms >/dev/null 2>&1; then
  systemctl show "user@$(id -u mini-atoms).service" -p ActiveState -p Delegate
fi
```

对照[仓库服务单元](../../deploy/systemd/mini-atoms-worker.service)。记录服务是否存在、是否运行、身份是否匹配和限制字段。未启动不主动启动。Seccomp 数值只表明过滤模式，不能推断具体允许哪些系统调用。不同 systemd 版本可能缺字段。

Worker 是系统服务。SSH 用户能执行 systemd-run 不代表 Worker 能创建受控单元。用户管理器未运行时不能直接依赖 `systemd-run --user`。Worker 的 Delegate=no 不阻止管理员另行预置独立系统服务。两种路径都需要后续核验固定授权及断连回收。

## 4. cgroup 版本、控制器和上级配额

```bash
findmnt -rn -t cgroup,cgroup2 -o TARGET,FSTYPE
stat -fc %T /sys/fs/cgroup
root=/sys/fs/cgroup
if test -r "$root/cgroup.controllers"; then
  cg=$(systemctl show mini-atoms-worker.service -p ControlGroup --value)
  dir="$root"
  if [[ "$cg" == /* && "$cg" != / && -d "$root$cg" ]]; then dir="$root$cg"; fi
  while true; do
    printf '%s\n' "$dir"
    for key in cgroup.controllers cgroup.subtree_control cpu.max memory.current memory.high memory.max memory.swap.max pids.current pids.max; do
      if test -r "$dir/$key"; then
        printf '%s ' "$key"
        cat "$dir/$key"
      fi
    done
    if [[ "$dir" == "$root" ]]; then break; fi
    dir=$(dirname "$dir")
  done
fi
```

- 根挂载为 cgroup2fs 且存在 cgroup.controllers 时检查统一层级。若仅 v1 或混合挂载，记录挂载位置与缺项，暂停按统一 v2 路径下结论。不要改启动参数或重启。
- [内核文档](https://docs.kernel.org/admin-guide/cgroup-v2.html)区分可用控制器 controllers 和向子组开启的 subtree_control。检查 cpu、memory、pids。叶节点未向下开启不代表自身未受限。根节点可能没有部分配额文件。
- cpu.max 的配额除以周期得到 CPU 核数上限。memory.max 单位字节，pids.max 计线程。max 表示该层未设上限，上级限制仍有效。若后续使用独立服务，必须读取该试验单元及其祖先的实际配额，不能沿用 Worker 的结果。

## 5. 整机资源、磁盘和共享内存

```bash
grep -E '^(MemTotal|MemAvailable|SwapTotal|SwapFree|Shmem):' /proc/meminfo
vmstat 1 5
df -hT /tmp /dev/shm /opt/mini-atoms /var/lib/mini-atoms
df -i /tmp /dev/shm /var/lib/mini-atoms
for path in /tmp /dev/shm /opt/mini-atoms /var/lib/mini-atoms; do
  findmnt -n -T "$path" -o OPTIONS | tr , "\n" | grep -E "^(ro|rw|noexec|nosuid|nodev|size=.*)$"
done
```

分别在空闲和已有正常业务期间记录可用内存、Swap、CPU 等待、可用磁盘与 inode，不制造负载。vmstat 首行通常是开机以来均值，后续样本看 si/so 是否持续换入换出。挂载选项仅回报 ro/rw、noexec、nosuid、nodev 和容量限制。宿主 /dev/shm 不能直接共享给沙箱。临时写区和私有共享内存需另测。

按 F3 草案的 768 MiB 单阶段限额和 256 MiB 余量初筛。若基线 MemAvailable 已低于两者之和，先评估常驻负载，不能据此批准压力试验。即使高于该值也不能证明构建峰值可承受。

## 6. 发布目录、框架依赖与浏览器

```bash
app=/opt/mini-atoms/current
for path in "$app" /var/lib/mini-atoms /usr/local/bin/node; do
  stat -Lc '%A %U:%G' "$path"
done
for file in package-lock.json node_modules/playwright/package.json \
  templates/react/package-lock.json templates/react/node_modules/.bin/tsc \
  templates/react/node_modules/.bin/vite templates/vue/package-lock.json \
  templates/vue/node_modules/.bin/vue-tsc templates/vue/node_modules/.bin/vite; do
  if test -r "$app/$file"; then printf '%s readable\n' "$file"
  else printf '%s missing-or-denied\n' "$file"; fi
done
if test -x /usr/local/bin/node; then env -i PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/node --version; fi
if test -r "$app/node_modules/playwright/package.json"; then
  grep -m1 '"version"' "$app/node_modules/playwright/package.json"
fi
cache=/var/lib/mini-atoms/.cache/ms-playwright
if test -d "$cache"; then
  find "$cache" -mindepth 1 -maxdepth 1 -type d -name 'chromium*' -printf '%f\n'
fi
```

目录依据 008，路径变更时按已知部署清单替换。核对 Node 与 [.nvmrc](../../.nvmrc)、Playwright 与浏览器修订版、双框架工具及锁文件。当前账号不可读和实际缺失分别记录。默认缓存为空可能是浏览器装在其他位置。静态检查无法证明原生包、字体、动态库和 Chromium 沙箱可用。

服务用户的 HOME 可能正是数据根目录。只向沙箱提供经核验的浏览器运行文件和独立临时 HOME，不能挂载整个 HOME、平台依赖、项目目录或 /etc。

## 7. 参考命令（仅供隔离测试机排障）

下面的命令会创建临时进程或单元。**不要在生产机执行**。在无密钥的 Linux 测试环境中，以拟采用的非 root 账号操作。每组单独执行并记录退出状态。不可用时停止该路径，禁止以提权、修改全局策略或禁用 Chromium 沙箱继续。

本机 bwrap 0.4.0 的帮助未列出 --clearenv，以下用 env -i 在启动前清空继承环境。最小命名空间试验只使用可信系统程序，不传业务代码。示例适用于 /usr 合并且 /bin 为 usr/bin 链接的系统，按实际动态加载器布局准备只读运行库。试验挂载范围仅用于探针。

```bash
unshare --user --map-root-user --net --pid --fork /usr/bin/true
env -i PATH=/usr/bin:/bin /usr/bin/bwrap --unshare-user --unshare-pid --unshare-net --unshare-ipc \
  --die-with-parent --new-session --ro-bind /usr /usr \
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp /usr/bin/true
```

unshare 仅在新命名空间内映射 UID，结果与 bwrap 可能因策略不同而不同。两条命令退出 0 仅说明最小启动成功。若提示文件缺失，先核对动态加载器路径。

以下仅适用 cgroup v2 且已运行并获委派的用户管理器，不能用于当前 ECS 的 v1 交换验收。若选系统服务模板，需在该模板下复测同一检查，不直接改用管理员身份。

```bash
systemd-run --user --wait --pipe --collect \
  -p CPUQuota=100% -p MemoryMax=768M -p MemorySwapMax=0 \
  -p TasksMax=128 -p RuntimeMaxSec=15s -p KillMode=control-group \
  /bin/sh -ec '
    group=$(sed -n "s/^0:://p" /proc/self/cgroup)
    test -n "$group"
    cd "/sys/fs/cgroup$group"
    for f in cpu.max memory.max memory.swap.max pids.max; do
      printf "%s " "$f"
      cat "$f"
    done'
```

核对 CPU 配额与周期比为 1，内存为 805306368 字节，交换上限为 0，任务上限为 128。命令选项不支持、用户总线缺失、控制器未委派要分别记录。此处只读回试验单元限额，不证明超限回收或 Worker 授权生效。参见 [systemd-run](https://manpages.debian.org/trixie/systemd/systemd-run.1.en.html)。

下方保留两轮实测记录，后续按 [F3](010-core-improvements.md) 实现验收。

## 2026-12-30 · 线上 ECS 只读结果

使用已有 SSH 管理员会话（UID 0），未切换身份。可读性仅代表该会话。未创建命名空间或临时单元，未运行应用构建、浏览器、负载试验或模型，未安装、改配置或重启。检查开始和结束时两服务均为 active。

| 项目 | 实测结果 |
| --- | --- |
| 系统 | Alibaba Cloud Linux 3，KVM，x86_64，内核 5.10.134-20.3.al8.x86_64，glibc 2.32，2 个可见 CPU，PID 1 为 systemd，systemctl 报 239 |
| 服务 | Web、Worker 均为 mini-atoms 系统服务，Delegate=no，RestrictNamespaces=no，PrivateUsers=no。Worker 主进程 NoNewPrivs=0、Seccomp=0。服务账号的用户管理器 inactive，未核验启动独立单元的授权 |
| 组件 | bubblewrap-0.4.0-2.2.al8.x86_64，root 所有、0755、无 setuid。systemd-run、unshare 存在。帮助列出用户、网络、PID、IPC 隔离及只读绑定、seccomp，未列出 --clearenv |
| 命名空间 | user、mnt、pid、net、ipc 上限各 7321，五类接口存在，kernel.unprivileged_userns_clone=1。SELinux Disabled，未发现 AppArmor 模块开关和对应限制键。未实测服务账号创建权限 |
| 资源控制 | 仅挂载 cgroup v1。两服务 CPU 组均为根，CFS quota 为 -1，周期 100000 微秒。memory、pids 各有服务组。Worker 及其上级 memory 与 memsw 限额均为 9223372036854771712，未见有效小额上限。Worker 的 pids.max 为 11714，system.slice 为 max |
| 实际内存 | MemTotal 约 1871 MiB，三次 MemAvailable 约 1401–1403 MiB。Swap 约 2048 MiB，已用约 69 MiB。vmstat 后四个间隔 si/so 均为 0，CPU 空闲 95%–99%。仅短时低负载，未覆盖正常构建峰值 |
| 服务占用 | systemd MemoryCurrent 约 Web 110 MiB、Worker 361 MiB，任务数 26、13。主进程 RSS 约 28、151 MiB。统计口径不同，不叠加 |
| 磁盘 | 根分区 ext4 40 GiB，剩约 25 GiB，inode 使用 12%。/tmp、程序与数据目录位于该分区。/dev/shm 为 936 MiB tmpfs，nosuid、nodev |
| 依赖 | Node v22.23.2。current 与 Worker 工作目录均有 React tsc、Vite 和 Playwright 1.66.1，均缺 templates/vue。默认缓存有 Chromium 与 Headless Shell 修订版 1260，未启动 |
| 发布目录 | Web 主进程工作目录与 current 相同，Worker 工作目录不同，后者与 [008](008-ecs-deployment.md) 的 74c6633-runner200k 热修目录相同。未核实两版内容差异或原因，不能据此判定运行故障 |

**只读阶段结论**　现机不满足原定 cgroup v2 方案，后续两轮使用 v1。双框架试验需独立准备同一版本的两套模板。不要在当前机器上直接执行第 7 节。

### 本次补充核对命令

挂载为 v1 时，按实际控制器归属查限额。工作目录只比对是否相同，不打印实际路径。下列路径按本次 ECS 挂载布局编写。

```bash
for unit in mini-atoms-web.service mini-atoms-worker.service; do
  pid=$(systemctl show "$unit" -p MainPID --value)
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] || continue
  echo "$unit"
  awk -F: '$2 ~ /(^|,)(cpu|pids|memory)(,|$)/ {print $2,$3}' "/proc/$pid/cgroup"
  if test "/proc/$pid/cwd" -ef /opt/mini-atoms/current; then echo same; else echo different-or-inaccessible; fi
done
cat /sys/fs/cgroup/cpu,cpuacct/cpu.cfs_{quota,period}_us
for sub in '' system.slice system.slice/mini-atoms-worker.service; do
  for file in /sys/fs/cgroup/memory/"$sub"/memory.{limit_in_bytes,memsw.limit_in_bytes} /sys/fs/cgroup/pids/"$sub"/pids.max; do
    if test -r "$file"; then echo "$file"; cat "$file"; fi
  done
done
```

## 硬件与 v1 验证方案

[决策 027](../decisions/027-build-sandbox.md)已确定首选方案。以下记录目标机条件，尚未测出最低硬件配置。

### 硬件和容量初筛

2026-12-30 补充只读采样。Web 与 Worker 均 active。建议隔离机匹配相同架构、系统版本、内核、控制器和常驻服务负载，使用合成项目及完整双模板。

| 检查项 | 当前 ECS 证据 | 进入试验及通过条件 |
| --- | --- | --- |
| CPU 架构、可用核数与争用 | x86_64，客户机可见 2 个逻辑 CPU，两服务允许使用 0–1。CPU 组位于根，无 CFS 配额。短采样空闲约 98%，steal 为 0 | 复现 2 vCPU，单个沙箱先限 1 CPU 时间配额。记录节流、阶段耗时和旧预览响应。若属突发实例，另核对控制台 CPU 积分和基线，不能由核数推断持续算力 |
| 内存与交换 | MemTotal 1871 MiB，补测 MemAvailable 约 1406 MiB。Swap 约 2 GiB，已用约 71 MiB，短采样未持续换页 | 起测前检查可用内存是否达到 768 + 256 = 1024 MiB。正常样本整机最低可用内存目标 256 MiB，无 OOM 或持续换页。另记 Worker 缓冲与浏览器进程组峰值。Swap 不计入可用物理内存 |
| 临时写入与共享内存 | 宿主 /dev/shm 上限 936 MiB | 提供独立写区与私有共享内存，暂各限 128 MiB。两者若由内存支持，实际使用计入 768 MiB 预算。核验 Chromium 实际使用路径，不能只看宿主挂载大小 |
| 磁盘、inode、I/O | 根盘剩 24674 MiB，约 230 万空闲 inode。/tmp 与数据同盘。两个 1 秒区间设备利用率为 2.4% 和 0% | 分开统计依赖、临时输出、候选、版本快照、日志与清理后增量。可用空间和 inode 要覆盖最大同时存在的副本及预留量。实测连续构建的读写等待和旧版响应。云盘 IOPS、吞吐上限需由实例配置另核对 |

补充只读命令如下。iostat 和 vmstat 排除首行累计统计。仅采集已有负载，不做磁盘写入测速。

```bash
LC_ALL=C lscpu | grep -E '^(Architecture|CPU\(s\)|Thread.s. per core|Core.s. per socket|Socket.s.):'
for unit in mini-atoms-web.service mini-atoms-worker.service; do
  systemctl show "$unit" -p ActiveState -p TasksMax -p LimitNOFILE
  pid=$(systemctl show "$unit" -p MainPID --value)
  if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && test -r "/proc/$pid/status"; then
    grep '^Cpus_allowed_list' "/proc/$pid/status"
  fi
done
df -BM --output=size,avail,iavail,target /tmp /dev/shm /var/lib/mini-atoms
if command -v iostat >/dev/null; then LC_ALL=C iostat -dx 1 3 | awk '/^Device|^vda /'; fi
vmstat 1 4
```

### cgroup v1 实现试验（待授权，仅隔离机）

这些是操作系统和权限条件。硬件初筛通过仍需逐项实测。优先用固定系统服务模板，由受控入口校验任务与阶段，独立非特权账号执行。先用无密钥的系统探针验证实际服务上下文，再串行运行两个沙箱。不能仅给整个 Worker 设限，否则单次构建耗尽资源可能连带中断调度。

| 项目 | 试验方法与判据 |
| --- | --- |
| 权限和归属 | 预置固定命令与最小挂载集合，核验实际服务进程及 Chromium 子进程的 /proc/PID/cgroup。CPU、memory、pids 在 v1 可分别归组，须逐个确认独立路径及祖先限制。不能从现有 Worker 的路径推断新服务 |
| CPU | 试用 CPUQuota=100%，读取 cpu.cfs_quota_us 和 cpu.cfs_period_us，比值应为 1，观察 cpu.stat 节流计数。配额限制累计时间，不保证独占一核。见 [CFS 配额](https://docs.kernel.org/scheduler/sched-bwc.html) |
| 内存与交换 | 试用 MemoryLimit=768M，核对 memory.limit_in_bytes 为 805306368。记录 memory.max_usage_in_bytes、memory.failcnt、memory.oom_control、memory.stat 和 memsw 计数。按 [v1 内存控制器](https://docs.kernel.org/admin-guide/cgroup-v1/memory.html)，memsw 是内存与交换总上限，设为相同值也不能证明零交换。按[决策 027](../decisions/027-build-sandbox.md)允许受限交换，另核对 memory.memsw.limit_in_bytes 为 805306368。无法设置时停止，禁止关闭整机 Swap |
| 任务数与文件描述符 | 试用 TasksMax=128，核对 [pids.max 与 pids.current](https://docs.kernel.org/admin-guide/cgroup-v1/pids.html)，计入浏览器线程。两常驻服务 LimitNOFILE 为 262144，独立沙箱另核对打开文件峰值和上限 |
| 超时与退出 | 核验 [systemd 239 控制项](https://github.com/systemd/systemd/blob/v239/man/systemd.resource-control.xml)与发行版实际支持，分别设置阶段与整轮截止时间。试用 KillMode=control-group，模拟超时、Worker 断连、子进程异常退出。核实实例进程清空、暂存回收及下一任务成功，不能依赖发起端断开自动结束服务 |

以上供 F3.3 实现时参考，不另设选型试验。

## 第一轮最小探针

经单独授权，管理员用 systemd-run 启动一个临时系统服务，指定 mini-atoms 用户和组、15 秒运行上限、整组终止及自动卸载。外层与 bwrap 内均断言非 root。仅运行系统工具和合成文件测试，不接触业务数据。以下是本次单元的实测值，不能外推到现有 Worker。

| 项目 | 结果 |
| --- | --- |
| 隔离 | bwrap 0.4.0 启用 user、IPC、PID、net 命名空间后成功启动。沙箱看不到宿主临时标记的原路径、平台数据和配置目录。显式只读映射可读、写入失败。沙箱同路径写入不影响宿主文件 |
| 环境与网络 | 启动器通过 env -i 清空继承环境，合成变量不可见。网络命名空间与外层不同，仅有 lo，未向外发请求 |
| 控制器 | CPU、memory、pids 均归属该服务的独立 v1 组。CPUQuota=100% 回读 100000/100000，MemoryLimit=768M 回读 805306368 字节，TasksMax=128 回读 128 |
| 交换 | memory.memsw.limit_in_bytes 为 9223372036854771712，未设置有效的内存与交换合计上限。不能认定已禁用交换 |
| 回收 | 单元用时 72 ms，退出码 0。临时标记已删除，1 秒后单元 not-found、inactive，三个控制组目录均已消失。Web 和 Worker 前后均 active |

本轮证明管理员可启动受限非 root 单元，限额已写入内核，正常退出可回收。未验证 Worker 自主授权、超限行为、超时与异常回收、零交换、双框架构建或 Chromium。72 ms 为整个探针运行时长，不代表应用构建时间。

## 第二轮 React 样本验证

2026-12-30 经授权在同一 ECS 使用 current 下的 React 模板及其只读依赖。复制可信入口、存储桥、样式和配置到独立临时目录，仅在副本中用合成表单替换空白 App。未访问业务数据，未使用模型或线上任务队列。没有运行仓库完整 Worker 流程。

为分开测量峰值，本次使用三个串行的临时系统服务，每阶段各启动一次 bwrap。正式方案中类型检查和 Vite 合并到同一沙箱的资源表现待测。管理员发起，执行账号为 mini-atoms，每阶段核对 CPU 配额为一个核的时间、内存 768 MiB、TasksMax 128。命令限时 30 秒，服务限时 35 秒。只读挂载模板依赖，Vite 写入临时 dist，浏览器只读挂载 dist 和验证运行文件，看不到 /app 或平台数据目录。

| 阶段 | 命令耗时 | v1 控制组内存峰值 | CPU 节流周期 / 总周期 | 结果 |
| --- | ---: | ---: | ---: | --- |
| Node.js 执行 tsc --noEmit --pretty false | 3.76 秒 | 162.4 MiB | 34 / 38 | 退出码 0 |
| Vite 8.4.5 build --configLoader runner | 1.42 秒 | 152.9 MiB | 4 / 14 | 19 个模块、4 个文件，dist 磁盘占用 244 KiB |
| Playwright + Chromium 161.0.8219.4 | 1.78 秒 | 162.6 MiB | 13 / 18 | 挂载、提交和重载通过 |

验证器指定 chromiumSandbox: true，使用独立网络命名空间、私有 /dev/shm、内存路由、预览 CSP 和受限 iframe。收到 ready 后合计为 0，输入 12 并提交变为 12。重载 iframe 后从模拟父窗口内存快照读取，第二次 ready 后仍显示 12。未使用真实工作台或持久化业务存储。

三个命令耗时相加 6.96 秒，不含准备、服务调度与回收等待。峰值读取 memory.max_usage_in_bytes，三阶段 memory.failcnt 均为 0。每阶段开始前及结束后整机 MemAvailable 约 1402–1404 MiB，未连续采样运行中最低值。开始前和结束后 SwapFree 均为 2024408 KiB，不能证明运行期间没有交换。每个服务结束约 1 秒后均为 inactive、not-found，三个控制器下对应目录均消失，临时目录已删除。Web 与 Worker 前后均 active。

**限制**　仅一次 React 小样本，未限制临时写区独立容量，未验证大项目、Vue、连续负载、Worker 授权、异常回收或生产发布。Vite 本次提示 runner 已弃用，升级前需复核替代加载方式与只读依赖的兼容性。本次未改动模板或配置。
