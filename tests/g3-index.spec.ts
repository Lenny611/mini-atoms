import { expect, test } from "@playwright/test";
import { sourceIndex } from "../src/server/agent/source-index";

test("G3 索引保留组件契约、重导出和业务路径，排除函数体及非公开实现", () => {
  const index = sourceIndex({
    "src/App.tsx": `import type {Planet} from "./utils/types";
   interface Props { current: Planet; onNext: (name: string) => void }
   type Local = {hidden: string};
   // SECRET
   export default function App({ current, onNext }: Props) {
      return <button onClick={()=>onNext("SECRET")}>{current.name}</button>
   }
   export const Title = ({name}:{name:string}) => <h1>{name}</h1>;
   export { planets } from "./utils/planets";`,
    "src/styles.css": "body { color: red }",
    "src/utils/private.ts": "const hidden = 'SECRET';",
  });
  const app = index["src/App.tsx"];
  expect(app).toContain("interface Props");
  expect(app).toContain("current: Planet");
  expect(app).toContain("onNext: (name: string) => void");
  expect(app).toContain("export default function App");
  expect(app).toContain("Title:");
  expect(app).toContain('export { planets } from "./utils/planets"');
  expect(app).not.toMatch(/SECRET|onClick|Local|<h1>/);
  expect(index["src/styles.css"]).toBe("");
  expect(index["src/utils/private.ts"]).toBe("");
});

test("G3 不发送数据正文、常量初始值及超长声明，保留后续完整签名", () => {
  const path = "src/utils/planets.ts";
  const summary = sourceIndex({
    [path]: `
 export const planets = [{ name: "${"SECRET".repeat(5000)}" }] as const;
 export const description = "SECRET";
 export type Huge = {${Array.from({ length: 500 }, (_, i) => "key" + i + ": number;").join("")}};
 export function next(index:number): number {return index + 1}
 `,
  })[path];
  expect(summary.length).toBeLessThanOrEqual(1500);
  expect(summary).toContain("planets");
  expect(summary).not.toMatch(/SECRET|key10|return index/);
  expect(summary).toContain("未收录");
  expect(summary).toContain("function next(index: number): number");
});

test("G3 声明文件保留接口必填字面量和路径", () => {
  const path = "src/utils/types.d.ts";
  const value = sourceIndex({
    [path]: 'export interface Action { kind: "next"; index: number }',
  })[path];
  expect(value).toContain('kind: "next"');
});
