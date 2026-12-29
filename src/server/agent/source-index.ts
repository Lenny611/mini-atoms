import ts from "typescript";
import { parse } from "@vue/compiler-sfc";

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

function bounded(lines: Iterable<string>, incomplete = false) {
  let result = "";
  for (const line of lines) {
    if (line === "export {};") continue;
    if (result.length + line.length + 1 + omitted.length > MAX_SIGNATURES) {
      incomplete = true;
      continue;
    }
    result += line + "\n";
  }
  return incomplete ? result + omitted : result.trimEnd();
}

// Parse only the supplied SFC. Compiling macros could resolve imported types
// outside the candidate, and emitting setup() would include private state.
function vueIndex(path: string, source: string) {
  const { descriptor, errors } = parse(source, {
    filename: path,
    sourceMap: false,
  });
  const setup = descriptor.scriptSetup;
  if (
    errors.length ||
    descriptor.script ||
    !setup ||
    setup.lang !== "ts" ||
    setup.src
  )
    return omitted;
  const script = setup.content;
  if (
    ts.transpileModule(script, {
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ESNext },
    }).diagnostics?.length
  )
    return omitted;
  const file = ts.createSourceFile(
    "setup.ts",
    script,
    ts.ScriptTarget.Latest,
    true,
  );
  const print = ts.createPrinter({ removeComments: true });
  const render = (node: ts.Node) =>
    print.printNode(ts.EmitHint.Unspecified, node, file);
  const contracts: string[] = [];
  const imports: string[] = [];
  const types = new Map<string, ts.Statement>();
  const referenced = new Set<string>();
  let incomplete = false;
  function collectTypes(node: ts.Node) {
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
      referenced.add(node.typeName.text);
    if (
      ts.isExpressionWithTypeArguments(node) &&
      ts.isIdentifier(node.expression)
    )
      referenced.add(node.expression.text);
    ts.forEachChild(node, collectTypes);
  }
  function macro(node: ts.Expression | undefined) {
    if (
      !node ||
      !ts.isCallExpression(node) ||
      !ts.isIdentifier(node.expression)
    )
      return;
    const name = node.expression.text;
    if (name === "withDefaults") return macro(node.arguments[0]);
    if (
      name === "defineModel" ||
      name === "defineExpose" ||
      name === "defineSlots"
    )
      incomplete = true;
    if (name !== "defineProps" && name !== "defineEmits") return;
    if (node.typeArguments?.length === 1 && !node.arguments.length) {
      const type = node.typeArguments[0];
      contracts.push(`${name}<${render(type)}>()`);
      collectTypes(type);
      return;
    }
    // Runtime declarations can include validators and default values. Keep
    // literal keys only, never the body of an expression.
    const arg = node.arguments[0];
    const keys =
      arg && ts.isObjectLiteralExpression(arg)
        ? arg.properties.map((p) => p.name)
        : arg && ts.isArrayLiteralExpression(arg)
          ? arg.elements
          : [];
    const names = keys.flatMap((key) =>
      key &&
      (ts.isStringLiteral(key) ||
        (ts.isObjectLiteralExpression(arg) && ts.isIdentifier(key)))
        ? [key.text]
        : [],
    );
    if (names.length) contracts.push(`${name} keys: ${JSON.stringify(names)}`);
    incomplete = true;
  }
  for (const stmt of file.statements) {
    if (ts.isImportDeclaration(stmt)) imports.push(render(stmt));
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt))
      types.set(stmt.name.text, stmt);
    if (ts.isExpressionStatement(stmt)) macro(stmt.expression);
    if (ts.isVariableStatement(stmt))
      for (const decl of stmt.declarationList.declarations)
        macro(decl.initializer);
  }
  for (const name of referenced) {
    const declaration = types.get(name);
    if (!declaration) {
      // External types may require reading another business file.
      incomplete = true;
      continue;
    }
    contracts.push(render(declaration));
    collectTypes(declaration);
  }
  return bounded([...contracts, ...imports], incomplete || !contracts.length);
}

function summarize(path: string, source: string) {
  if (path.endsWith(".css")) return "";
  if (path.endsWith(".vue")) {
    try {
      return vueIndex(path, source);
    } catch {
      return omitted;
    }
  }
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
  return bounded(
    file.statements.map((statement) => signature(statement, file)),
  );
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
