import { ArrowUpRight, Check } from "lucide-react";

const examples = [
  {
    name: "待办清单",
    description: "记录任务，跟踪完成情况",
    prompt:
      "创建一个待办清单，支持新增、勾选和删除任务，显示未完成数量，刷新后保留任务。",
    color: "from-[#f3f1ff] to-[#e3e2fc] text-[#7565dc]",
    heading: "今日待办",
  },
  {
    name: "预算账本",
    description: "按类别记录开销，查看合计",
    prompt:
      "创建一个预算账本，记录每笔支出的金额、类别和备注，显示支出总额，支持删除记录，刷新后保留数据。",
    color: "from-[#ebfaf3] to-[#d6f2e6] text-[#29916c]",
    heading: "本月支出",
  },
  {
    name: "学习计划",
    description: "拆分学习目标，跟踪进度",
    prompt:
      "创建一个学习计划，支持添加学习任务、标记完成和删除，显示学习进度，刷新后保留记录。",
    color: "from-[#fff4e9] to-[#fae4d4] text-[#cf753b]",
    heading: "学习进度",
  },
] as const;

type Example = (typeof examples)[number];

function Illustration({ example }: { example: Example }) {
  const study = example.name === "学习计划";
  return (
    <span
      aria-hidden
      className={`relative grid grid-cols-1 h-[86px] sm:h-28 w-28 shrink-0 place-items-center overflow-hidden bg-linear-to-br sm:w-full ${example.color}`}
    >
      <span className="absolute inset-0 bg-[radial-gradient(currentColor_0.7px,transparent_1px)] bg-size-[10px_10px] opacity-15" />
      <span className="grid h-[86px] w-36 scale-[0.65] gap-1.5 rounded-xl border border-black/5 bg-white p-3 shadow-[0_7px_20px_#31386e16] transition-transform sm:scale-100 motion-safe:sm:group-hover:-translate-y-1">
        <span className="text-[10px] leading-3 font-bold text-[#3b415a]">
          {example.heading}
        </span>
        {example.name === "预算账本" ? (
          <>
            <span className="text-sm leading-none font-bold">¥ 680.00</span>
            <span className="flex h-6 items-end gap-1">
              {[45, 76, 54, 100, 65, 46, 82].map((height, i) => (
                <span
                  key={i}
                  className="flex-1 rounded-t-sm bg-current odd:opacity-50"
                  style={{ height: height + "%" }}
                />
              ))}
            </span>
          </>
        ) : (
          <>
            {study && (
              <span className="h-2 rounded-full bg-current/15">
                <span className="block h-full w-2/3 rounded-full bg-current" />
              </span>
            )}
            {(study ? ["w-4/5", "w-1/2"] : ["w-4/5", "w-1/2", "w-2/3"]).map(
              (width, i) => (
                <span key={width} className="flex items-center gap-2">
                  {!study && i === 0 ? (
                    <Check
                      className="size-3 rounded-full bg-current stroke-white p-0.5"
                      strokeWidth={4}
                    />
                  ) : (
                    <span className="size-3 rounded-full border-2 border-current/50" />
                  )}
                  <span
                    className={`h-1.5 rounded-full bg-current/25 ${width}`}
                  />
                </span>
              ),
            )}
          </>
        )}
      </span>
    </span>
  );
}

export function PromptExamples({
  disabled,
  onChoose,
}: {
  disabled: boolean;
  onChoose: (prompt: string) => void;
}) {
  return (
    <section
      aria-labelledby="examples-title"
      className="mt-8 sm:mt-[clamp(28px,calc(12dvh-58px),48px)]"
    >
      <h2 id="examples-title" className="text-lg font-bold">
        从一个例子开始
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        选一个示例，按你的需要调整描述。
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-3 sm:gap-4">
        {examples.map((example) => (
          <button
            key={example.name}
            type="button"
            disabled={disabled}
            aria-label={example.name}
            onClick={() => onChoose(example.prompt)}
            className="group flex min-w-0 overflow-hidden rounded-2xl border border-line bg-background text-left shadow-xs transition hover:border-primary/35 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60 sm:flex-col"
          >
            <Illustration example={example} />
            <span className="flex w-full items-center justify-between gap-1 p-3 sm:p-4">
              <span className="grid gap-1">
                <strong className="text-base">{example.name}</strong>
                <span className="text-[13px] text-muted-foreground">
                  {example.description}
                </span>
              </span>
              <ArrowUpRight
                className="size-[18px] shrink-0 text-muted-foreground group-hover:text-primary"
                aria-hidden
              />
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
