import ts from "typescript";

/** Names that the code uses and does not declare, and the two forms that load more code. */
export function askedOfTheProgram(text) {
  const source = ts.createSourceFile("index.js", text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
  const host = { ...ts.createCompilerHost({}), getSourceFile: (name) => (name === source.fileName ? source : undefined), fileExists: (name) => name === source.fileName };
  const checker = ts.createProgram([source.fileName], { allowJs: true, noLib: true, noResolve: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }, host).getTypeChecker();
  const asked = new Set();
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || node.kind === ts.SyntaxKind.ImportKeyword) asked.add("import");
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) asked.add("import.meta");
    if (ts.isIdentifier(node) && !isOnlyAName(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      if (!symbol?.declarations?.length) asked.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...asked].sort();
}

/** The name of a property or a label, which asks for nothing. */
function isOnlyAName(node) {
  const { parent } = node;
  return (ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) || ts.isMethodDeclaration(parent) || ts.isExportSpecifier(parent) ||
    ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent);
}
