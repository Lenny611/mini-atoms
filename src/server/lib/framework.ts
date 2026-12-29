// Only these platform-owned values can select a template or a compiler.
const commonReadOnly = ["package.json", "src/storage.ts", "src/base.css"];
const reactFiles = ["ts", "tsx", "css"] as const;

export const FRAMEWORKS = {
  react: {
    name: "React",
    template: "templates/react",
    main: "src/main.tsx",
    app: "src/App.tsx",
    readOnly: [...commonReadOnly, "src/main.tsx"],
    writable: {
      components: reactFiles,
      hooks: reactFiles,
      utils: reactFiles,
    },
    styles: "src/styles.css",
    dependencies: [
      "react",
      "react-dom",
      "react-dom/client",
      "lucide-react",
      "recharts",
    ],
    typecheck: "tsc",
  },
  vue3: {
    name: "Vue 3",
    template: "templates/vue",
    main: "src/main.ts",
    app: "src/App.vue",
    readOnly: [...commonReadOnly, "src/main.ts"],
    writable: {
      components: ["vue"],
      composables: ["ts"],
      utils: ["ts"],
    },
    styles: "src/styles.css",
    dependencies: ["vue"],
    typecheck: "vue-tsc",
  },
} as const;

export type Framework = keyof typeof FRAMEWORKS;
export type FrameworkConfig = (typeof FRAMEWORKS)[Framework];

export function isFramework(value: string): value is Framework {
  return Object.hasOwn(FRAMEWORKS, value);
}

export function frameworkConfig(value: string) {
  return isFramework(value) ? FRAMEWORKS[value] : undefined;
}

export function requireFramework(value: string): FrameworkConfig {
  const config = frameworkConfig(value);
  if (!config) throw new Error("项目框架配置无效。");
  return config;
}

// Only explicit technology directives count. A tutorial about Vue can be built in React.
// Edits default to the stored framework, even when there is no directive.
export function detectFramework(
  prompt: string,
  fallback: Framework = "react",
): Framework | "conflict" | "unsupported" {
  const selected = new Set<Framework>();
  const text = prompt.toLowerCase();
  const names =
    /(?<![a-z0-9_])(vue(?:\.js)?|react(?:\.js)?)(?:\s*v?([0-9]+)(?:\.\d+)*)?(?![a-z0-9_])/g;
  let previousEnd = -1;
  for (const match of text.matchAll(names)) {
    const before = text
      .slice(Math.max(0, match.index - 40), match.index)
      .trimEnd();
    const end = match.index + match[0].length;
    const after = text.slice(end, end + 40).trimStart();
    // Editing text that names a framework does not change the project stack.
    if (
      /(?:标题|文案|文字|名称|标签|内容|名字)\s*(?:改成|改为|换成|换为|设为|设置为)\s*$/u.test(
        before,
      )
    )
      continue;
    const linked =
      previousEnd >= 0 &&
      /^(?:和|及|与|、|\+|and)$/u.test(
        text.slice(previousEnd, match.index).trim(),
      );
    if (
      /(?:不|不要|无需|别|禁止|避免|不用|不想|不能|不能再|不需要|不允许|do not|don't)\s*(?:使用|用|采用|基于|改用|换用|改成|改为|换成|换为|切换到|切换至|迁移到|迁移至|换到|转为|转成|转到|use)?$/u.test(
        before,
      )
    )
      continue;
    if (
      !linked &&
      !/(?:用|基于|改成|改为|换成|换为|切换到|切换至|迁移到|迁移至|换到|转为|转成|转到|框架|技术栈|\b(?:switch|migrate) to|\buse|\busing|\bwith)\s*[:：]?$/u.test(
        before,
      ) &&
      !/^(?:开发|实现|编写|构建|做|作为框架)/u.test(after)
    )
      continue;
    const vue = match[1].startsWith("vue");
    if (match[2] && match[2] !== (vue ? "3" : "19")) return "unsupported";
    selected.add(vue ? "vue3" : "react");
    previousEnd = end;
  }
  if (selected.size > 1) return "conflict";
  return selected.values().next().value ?? fallback;
}
