/** The functions and statements of a source file: the denominators of source-coverage.ts (#606). */
import ts from "typescript";

/** `at` and `bare` are for statements: where a counter goes, and whether it needs braces (`if (x) y();`). */
export interface Site { symbol: string; line: number; start: number; end: number; at: number; bare: boolean }
/** The functions with a body and the statements of one source file. */
export function sourceSites(file: string, text: string): { functions: Site[]; statements: Site[]; lineStarts: readonly number[] } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lineOf = (at: number) => sf.getLineAndCharacterOfPosition(at).line + 1;
  const functions: Site[] = [], statements: Site[] = [];
  // Named as the repository graph names them: a const holds its function at the line of the const.
  const label = (n: ts.FunctionLikeDeclaration): { name: string; at: ts.Node } => {
    if (n.name && (ts.isIdentifier(n.name) || ts.isPrivateIdentifier(n.name))) return { name: n.name.text.replace(/^#/, ""), at: n };
    if (ts.isConstructorDeclaration(n)) return { name: "constructor", at: n };
    let p: ts.Node = n.parent;
    while (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) p = p.parent;
    if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && ts.isIdentifier(p.name)) return { name: p.name.text, at: p };
    return { name: "anonymous", at: n };
  };
  const visit = (n: ts.Node) => {
    if (ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) return;
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) return;
    if (ts.isFunctionLike(n) && "body" in n && n.body) {
      const { name, at } = label(n as ts.FunctionLikeDeclaration);
      const line = lineOf(at.getStart(sf));
      functions.push({ symbol: `${file}#${name}:${line}`, line, start: (n.body as ts.Node).getStart(sf), end: (n.body as ts.Node).getEnd(), at: (n.body as ts.Node).getStart(sf), bare: false });
    }
    const declares = ts.isFunctionDeclaration(n) || ts.isImportDeclaration(n) || ts.isExportDeclaration(n) || ts.isImportEqualsDeclaration(n);
    // A directive such as "use client" is not executable code.
    const directive = ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression);
    if (ts.isStatement(n) && !ts.isBlock(n) && !declares && !directive && n.kind !== ts.SyntaxKind.EmptyStatement) {
      // `continue label` needs the label directly on its loop, so the loop is counted in front of the label.
      let outer: ts.Node = n;
      while (ts.isLabeledStatement(outer.parent)) outer = outer.parent;
      const p = outer.parent, bare = !(ts.isSourceFile(p) || ts.isBlock(p) || ts.isModuleBlock(p) || ts.isCaseOrDefaultClause(p));
      statements.push({ symbol: "", line: lineOf(n.getStart(sf)), start: n.getStart(sf), end: n.getEnd(), at: outer.getStart(sf), bare });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { functions, statements, lineStarts: sf.getLineStarts() };
}
