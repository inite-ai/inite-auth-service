import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';

/**
 * Two graphs read from the source text, without loading the application:
 * which file imports which (for the direction rule on `src/common`), and
 * which Nest module imports which (for cycles).
 */
export const SRC = path.resolve(__dirname, '../..');

/** The folders `src/common` may import from. Every other folder of `src` is a feature. */
export const BELOW_FEATURES = ['common', 'prisma', 'types'];

const isTestFile = (file: string): boolean =>
  /(^|\/)__tests__\//.test(file) || /\.(spec|test-fixture)\.ts$/.test(file);

/** Every `.ts` file under `dir`, as a path relative to `src`, tests left out. */
export function sourceFiles(dir = SRC): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) out.push(path.relative(SRC, full));
    }
  };
  walk(dir);
  return out.filter((f) => !isTestFile(f)).sort();
}

/** The relative module specifiers a source text imports, re-exports or requires. */
export function relativeImports(text: string): string[] {
  return ts
    .preProcessFile(text, true, true)
    .importedFiles.map((f) => f.fileName)
    .filter((name) => name.startsWith('.'));
}

/** The top folder of `src` a relative import lands in ('' for a file directly in `src`). */
export function importedFolder(fromFile: string, specifier: string): string {
  const target = path.normalize(path.join(path.dirname(fromFile), specifier));
  const parts = target.split(path.sep);
  return parts.length > 1 ? parts[0]! : '';
}

/**
 * `src/common` importing a feature, as `<file> -> <feature folder>/<rest>`.
 * `read` is replaceable so the rule can be shown to fail on a made-up tree.
 */
export function commonToFeatureImports(
  files: string[] = sourceFiles(),
  read: (file: string) => string = (f) => fs.readFileSync(path.join(SRC, f), 'utf8'),
): string[] {
  const out: string[] = [];
  for (const file of files.filter((f) => f.startsWith('common/'))) {
    for (const specifier of relativeImports(read(file))) {
      const folder = importedFolder(file, specifier);
      if (BELOW_FEATURES.includes(folder)) continue;
      const target = path.normalize(path.join(path.dirname(file), specifier));
      out.push(`${file} -> ${target.split(path.sep).join('/')}`);
    }
  }
  return [...new Set(out)].sort();
}

export interface ModuleEdge {
  from: string;
  to: string;
  /** Written as `forwardRef(() => X)`: Nest is told the two may load in either order. */
  forwardRef: boolean;
}

/** The class a member of an `imports: [...]` array names; undefined for anything else. */
function importedModule(node: ts.Expression): { name: string; forwardRef: boolean } | undefined {
  if (ts.isIdentifier(node)) return { name: node.text, forwardRef: false };
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  // forwardRef(() => XModule)
  if (ts.isIdentifier(callee) && callee.text === 'forwardRef') {
    const fn = node.arguments[0];
    if (fn && ts.isArrowFunction(fn) && ts.isIdentifier(fn.body)) {
      return { name: fn.body.text, forwardRef: true };
    }
    return undefined;
  }
  // XModule.forRoot(...), XModule.registerAsync(...)
  if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)) {
    return { name: callee.expression.text, forwardRef: false };
  }
  return undefined;
}

/** The argument of a class's `@Module({...})`; undefined when it is not a module. */
function moduleOptions(node: ts.ClassDeclaration): ts.Expression | null | undefined {
  for (const decorator of ts.getDecorators(node) ?? []) {
    const call = decorator.expression;
    if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue;
    if (call.expression.text === 'Module') return call.arguments[0] ?? null;
  }
  return undefined;
}

/** The members of `imports: [...]` in a `@Module` argument. */
function importsOf(options: ts.Expression | null): ts.Expression[] {
  if (!options || !ts.isObjectLiteralExpression(options)) return [];
  return options.properties.flatMap((property) =>
    ts.isPropertyAssignment(property) &&
    property.name.getText() === 'imports' &&
    ts.isArrayLiteralExpression(property.initializer)
      ? [...property.initializer.elements]
      : [],
  );
}

/** The `imports` of every `@Module({...})` class in one source text. */
export function moduleEdgesOf(text: string): { modules: string[]; edges: ModuleEdge[] } {
  const source = ts.createSourceFile('m.ts', text, ts.ScriptTarget.ES2022, true);
  const modules: string[] = [];
  const edges: ModuleEdge[] = [];
  const visit = (node: ts.Node) => {
    const options = ts.isClassDeclaration(node) && node.name ? moduleOptions(node) : undefined;
    if (options !== undefined) {
      const from = (node as ts.ClassDeclaration).name!.text;
      modules.push(from);
      for (const element of importsOf(options)) {
        const imported = importedModule(element);
        if (imported) edges.push({ from, to: imported.name, forwardRef: imported.forwardRef });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { modules, edges };
}

/** The module graph of the application: its own modules and the edges between them. */
export function moduleGraph(files: string[] = sourceFiles()): {
  modules: string[];
  edges: ModuleEdge[];
} {
  const modules: string[] = [];
  const edges: ModuleEdge[] = [];
  for (const file of files.filter((f) => f.endsWith('.module.ts'))) {
    const found = moduleEdgesOf(fs.readFileSync(path.join(SRC, file), 'utf8'));
    modules.push(...found.modules);
    edges.push(...found.edges);
  }
  // An edge to a framework module (ConfigModule, PassportModule) cannot close a cycle here.
  const own = new Set(modules);
  return { modules: modules.sort(), edges: edges.filter((e) => own.has(e.to)) };
}

/**
 * Every elementary cycle, each written once, starting from its first name in
 * alphabetical order: `AModule -> BModule -> AModule`.
 */
export function cyclesOf(edges: Pick<ModuleEdge, 'from' | 'to'>[]): string[] {
  const next = new Map<string, string[]>();
  for (const { from, to } of edges) next.set(from, [...(next.get(from) ?? []), to]);
  const found = new Set<string>();
  const walk = (start: string, at: string, trail: string[]) => {
    for (const to of next.get(at) ?? []) {
      if (to === start) found.add([...trail, start].join(' -> '));
      // Only through later names: a cycle is reported from its smallest member alone.
      else if (to > start && !trail.includes(to)) walk(start, to, [...trail, to]);
    }
  };
  for (const start of [...next.keys()].sort()) walk(start, start, [start]);
  return [...found].sort();
}
