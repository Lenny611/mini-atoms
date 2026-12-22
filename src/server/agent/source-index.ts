import ts from "typescript";

const MAX_SIGNATURES = 1500;
const omitted = "（部分接口未收录，子任务请按需读取源码）";

// Declaration emit removes implementations and unreachable local declarations.
// It can still copy initializers and infer literal types from "as const" data.
function signature(statement: ts.Statement, file: ts.SourceFile) {
  if (ts.isExportDeclaration(statement) || ts.isImportDeclaration(statement))
    return statement.getText(file);
  let cursor = statement.getStart(file);
  let text = "";
  function visit(node: ts.Node) {
    if (
      ts.isLiteralTypeNode(node) &&
      !ts.isTypeAliasDeclaration(statement) &&
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isUnionTypeNode(node.parent)
    ) {
      const literal = node.literal;
      const type = ts.isStringLiteralLike(literal)
        ? "string"
        : ts.isNumericLiteral(literal)
          ? "number"
          : undefined;
      if (type) {
        text += file.text.slice(cursor, node.getStart(file)) + type;
        cursor = node.end;
        return;
      }
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isEnumMember(node) ||
        ts.isPropertyDeclaration(node)) &&
      node.initializer
    ) {
      text += file.text.slice(
        cursor,
        (ts.isEnumMember(node) ? node.name : (node.type ?? node.name)).end,
      );
      cursor = node.initializer.end;
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(statement);
  return text + file.text.slice(cursor, statement.end);
}

function summarize(path: string, source: string) {
  if (path.endsWith(".css")) return "";
  const { outputText } = ts.transpileDeclaration(source, {
    // Declaration filenames are otherwise skipped entirely by the emitter.
    fileName: path.endsWith(".tsx") ? "module.tsx" : "module.ts",
    compilerOptions: {
      jsx: ts.JsxEmit.Preserve,
      moduleDetection: ts.ModuleDetectionKind.Force,
      removeComments: true,
    },
  });
  const file = ts.createSourceFile(
    "index.d.ts",
    outputText,
    ts.ScriptTarget.Latest,
    true,
  );
  let result = "";
  let incomplete = false;
  for (const statement of file.statements) {
    const line = signature(statement, file);
    if (line === "export {};") continue;
    if (result.length + line.length + 1 + omitted.length > MAX_SIGNATURES) {
      incomplete = true;
      continue;
    }
    result += line + "\n";
  }
  return incomplete ? result + omitted : result.trimEnd();
}

// Callers supply only business files from readSources. Keep every path for
// create/modify checks even when no signature fits the per-file allowance.
export function sourceIndex(
  sources: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(sources).map(([path, source]) => [
      path,
      summarize(path, source),
    ]),
  );
}
