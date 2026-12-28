import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

function isCaptureEnabledCheck(condition: ts.Expression, source: ts.SourceFile) {
  return ts.isBinaryExpression(condition)
    && condition.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken
    && condition.left.getText(source) === "process.env.PLAYWRIGHT_CAPTURE_SCREENSHOTS"
    && ts.isStringLiteral(condition.right)
    && condition.right.text === "false";
}

function isGuardedScreenshot(node: ts.CallExpression, source: ts.SourceFile) {
  let guarded = false;
  for (let child: ts.Node = node; child.parent; child = child.parent) {
    const parent = child.parent;
    if (!ts.isIfStatement(parent) || child !== parent.thenStatement) continue;
    const condition = parent.expression;
    if (isCaptureEnabledCheck(condition, source)) guarded = true;
  }
  return guarded;
}

function checkSelectionBoundary(
  node: ts.CallExpression,
  source: ts.SourceFile,
  file: string,
  violations: string[],
) {
  if (ts.isIdentifier(node.expression) && ["test", "expect"].includes(node.expression.text)) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isIfStatement(parent) && parent.expression.getText(source).includes("PLAYWRIGHT_CAPTURE_SCREENSHOTS")) {
        violations.push(`${file}: capture selection must not guard ${node.expression.text} calls`);
      }
    }
  }
  if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "screenshot") {
    if (!isGuardedScreenshot(node, source)) {
      violations.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
    }
  }
}

test("tagged review suites cannot bypass screenshot selection with direct captures", () => {
  const violations: string[] = [];
  const root = "apps/web/e2e";
  const specs = readdirSync(root).filter(name => name.endsWith(".spec.ts"));
  // Shared helpers can capture on behalf of tagged suites without carrying a tag themselves.
  const helpers = readdirSync(`${root}/helpers`, { recursive: true })
    .filter(name => name.endsWith(".ts"))
    .map(name => `helpers/${name}`);
  for (const file of [...specs, ...helpers]) {
    const sourceText = readFileSync(`${root}/${file}`, "utf8");
    if (!file.startsWith("helpers/") && !/@visual|@storybook-visual/.test(sourceText)) continue;
    const diagnostics = ts.transpileModule(sourceText, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } }).diagnostics ?? [];
    assert.equal(diagnostics.filter(diagnostic => diagnostic.category === ts.DiagnosticCategory.Error).length, 0, `${file} must remain valid TypeScript`);
    const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) checkSelectionBoundary(node, source, file, violations);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(violations, [], "Review captures must be guarded while assertions remain outside the guard.");
});
