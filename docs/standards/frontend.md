# 前端开发规范

遵循[通用规范](common.md)和[已确认的两页布局](../design/README.md)。平台采用 Next.js App Router、React、TypeScript。使用 shadcn/ui、Tailwind CSS 和 Lucide React 实现平台界面。

## 组件选择

| 需求 | 优先复用 | 放在哪里 |
| --- | --- | --- |
| 输入、发送、进度、加载 | Textarea、Button、Progress、Skeleton | src/components/ui |
| 弹窗、确认、版本菜单 | Dialog、AlertDialog、DropdownMenu 或 Select | src/components/ui |
| 需求输入 | 首次创建与持续修改共用 PromptInput | src/components/shared |
| 项目列表 | ProjectList、ProjectItem | src/components/home |
| 多轮对话和预览 | ChatPanel、GenerationProgress、PreviewPanel | src/components/workspace |

先查已有组件，再按需加入 shadcn/ui 组件。保留其键盘操作、焦点管理和无障碍语义。纯图标按钮提供可读名称。用 Tailwind 统一间距、颜色和焦点样式，类名合并复用项目的 cn 工具。

PromptInput 负责文本输入、空白校验和提交中的禁用状态。页面传入提示语和提交回调，分别触发创建或修改。中文输入法正在组合文字时，回车不能误发。提交未被受理时保留文字。

## 数据与交互

- 页面负责编排布局。需要事件、浏览器 API 或交互状态的组件再设置客户端边界。
- 输入和弹窗使用局部状态。服务端数据优先用 TanStack Query 管理，统一通过轻量 fetch 适配函数处理[业务响应](backend.md)。项目和任务查询键包含相应 ID，切换项目时不得展示前一项目的数据。
- 仅在任务活跃时轮询，结束后停止并更新版本列表。刷新后按项目读取活动任务与可用版本。关闭页面只停止客户端观察，不能取消后台任务。
- 进度取自服务端。自动修复期间保留已有预览，切换就绪后才显示 100%。持久状态放在页面内，短时通知可用 Sonner。
- 需要跨组件共享且无法合理局部管理的界面状态时再引入 Zustand。出现 Markdown、日期格式化或拖动分栏需求后，再评估 react-markdown、dayjs 或 react-resizable-panels。

## 预览验收

按[单端口内嵌预览决策](../decisions/009-single-port-preview.md)用受限 iframe 加载已发布产物。不要在工作台直接执行生成源码。存储消息按已绑定的预览窗口和项目校验。

至少检查首页提交一次只创建一个任务、修改期间刷新仍可操作旧版、成功后能操作新版、失败后旧版仍可用，以及跨项目切换时数据互不混用。
