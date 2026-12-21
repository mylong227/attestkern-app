import { existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { API, DiagnosticCategory } from 'typescript/unstable/sync';
import { SyntaxKind, type Node } from 'typescript/unstable/ast';

export interface ImportEdge {
  readonly source: string;
  readonly specifier: string;
  readonly kind: 'import' | 'export' | 'dynamic-import' | 'require' | 'import-equals' | 'import-type';
  readonly line: number;
}

export interface GraphViolation {
  readonly rule: string;
  readonly source: string;
  readonly specifier: string;
  readonly reason: string;
}

export interface ModuleGraphReport {
  readonly ok: boolean;
  readonly files: readonly string[];
  readonly edges: readonly ImportEdge[];
  readonly violations: readonly GraphViolation[];
  readonly parserErrors: readonly string[];
  readonly moduleEdges: readonly { readonly from: string; readonly to: string }[];
}

interface NodeView extends Node {
  readonly moduleSpecifier?: Node | undefined;
  readonly moduleReference?: Node | undefined;
  readonly expression?: Node | undefined;
  readonly arguments?: readonly Node[] | undefined;
  readonly argument?: Node | undefined;
  readonly literal?: Node | undefined;
}

const CONFIGS = ['tsconfig.json', 'web/tsconfig.json', 'tsconfig.contracts.json', 'desktop/tsconfig.json'];
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const MODULE_NAME = /^src\/apps\/server\/modules\/([^/]+)\.ts$/u;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.tmp', '.attestkern', 'release']);

/** AST-backed import graph for production modules; classification is pure and violations are explicit. */
export class ModuleGraphAnalyzer {
  private readonly violations: GraphViolation[] = [];
  private readonly edges: ImportEdge[] = [];
  private readonly files: string[] = [];
  private expectedCache: readonly string[] | null = null;
  private expectedLookup: ReadonlySet<string> | null = null;

  public constructor(private readonly root: string) {}

  public static posix(path: string): string {
    return path.split(sep).join('/');
  }

  public static layerOf(source: string): string {
    if (source.startsWith('packages/contracts/src/')) return 'contracts';
    if (source.startsWith('web/src/')) return 'web';
    if (source.startsWith('desktop/src/')) return 'desktop';
    if (source.startsWith('src/host/kernel/')) return 'kernel-adapter';
    const module = MODULE_NAME.exec(source);
    if (module !== null && module[1] !== 'index') return 'server-module';
    if (source.startsWith('src/apps/server/')) return 'server';
    if (source.startsWith('src/apps/')) return 'host-other';
    return 'src';
  }

  public static isDomainModule(source: string): boolean {
    const match = MODULE_NAME.exec(source);
    return match !== null && match[1] !== 'index' && match[1] !== 'RpcParams';
  }

  /** Source coverage comes from the tsconfig graph, not from text/regex parsing. */
  public inspect(): ModuleGraphReport {
    const configs = CONFIGS.map((name) => join(this.root, name)).filter(existsSync);
    const expected = this.expectedSourceList();
    const expectedSet = this.expectedSources();
    if (configs.length === 0) {
      return { ok: false, files: [], edges: [], violations: [], parserErrors: ['no TypeScript project configs found'], moduleEdges: [] };
    }
    const api = new API({ cwd: this.root });
    try {
      const snapshot = api.updateSnapshot({ openProjects: configs });
      const parserErrors: string[] = [];
      const seen = new Set<string>();
      for (const project of snapshot.getProjects()) {
        const program = project.program;
        for (const diagnostic of [...program.getConfigFileParsingDiagnostics(), ...program.getSyntacticDiagnostics()]) {
          if (diagnostic.category !== DiagnosticCategory.Error) continue;
          parserErrors.push(`${diagnostic.fileName ?? project.configFileName}:${String(diagnostic.pos)} ${diagnostic.text}`);
        }
        for (const fileName of program.getSourceFileNames()) {
          if (fileName.includes('/node_modules/') || fileName.includes('\\node_modules\\')) continue;
          const source = this.sourcePath(fileName);
          if (source === null || seen.has(source) || !expectedSet.has(source)) continue;
          const file = program.getSourceFile(fileName);
          if (file === undefined) {
            parserErrors.push(`compiler program did not return ${source}`);
            continue;
          }
          seen.add(source);
          this.files.push(source);
          const edges = this.readEdges(source, file);
          this.edges.push(...edges);
          for (const edge of edges) this.checkEdge(edge);
        }
      }
      for (const source of expected) {
        if (!seen.has(source)) {
          parserErrors.push(`source missing from configured compiler projects: ${source}`);
        }
      }
      const sortedEdges = [...this.edges].sort((a, b) => a.source.localeCompare(b.source) || a.line - b.line || a.specifier.localeCompare(b.specifier));
      const violations = [...this.violations].sort((a, b) => a.source.localeCompare(b.source) || a.rule.localeCompare(b.rule) || a.specifier.localeCompare(b.specifier));
      return {
        ok: parserErrors.length === 0 && violations.length === 0 && this.files.length > 0,
        files: [...this.files].sort(),
        edges: sortedEdges,
        violations,
        parserErrors: [...new Set(parserErrors)].sort(),
        moduleEdges: this.findModuleCycles(sortedEdges),
      };
    } catch (error) {
      return {
        ok: false, files: [], edges: [], violations: [], moduleEdges: [],
        parserErrors: [`TypeScript AST inspection failed: ${error instanceof Error ? error.message : String(error)}`],
      };
    } finally {
      api.close();
    }
  }

  private expectedSourceList(): readonly string[] {
    if (this.expectedCache !== null) return this.expectedCache;
    const result: string[] = [];
    const walk = (directory: string): void => {
      if (!existsSync(directory)) return;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) walk(join(directory, entry.name));
        } else if (!entry.name.endsWith('.d.ts') && SOURCE_EXTENSIONS.includes(extname(entry.name))) {
          result.push(ModuleGraphAnalyzer.posix(relative(this.root, join(directory, entry.name))));
        }
      }
    };
    for (const directory of ['src', 'web/src', 'desktop/src', 'packages/contracts/src']) walk(join(this.root, directory));
    this.expectedCache = result.sort();
    return this.expectedCache;
  }

  private sourcePath(fileName: string): string | null {
    const source = ModuleGraphAnalyzer.posix(relative(this.root, resolve(fileName)));
    if (source.startsWith('..') || source.includes('/node_modules/')) return null;
    if (!(source.startsWith('src/') || source.startsWith('web/src/') || source.startsWith('desktop/src/') || source.startsWith('packages/contracts/src/'))) return null;
    if (source.endsWith('.d.ts') || !SOURCE_EXTENSIONS.includes(extname(source))) return null;
    return source;
  }

  private readEdges(source: string, file: Node): ImportEdge[] {
    const edges: ImportEdge[] = [];
    const visit = (node: Node): void => {
      const view = node as unknown as NodeView;
      const push = (specifier: string | null, kind: ImportEdge['kind']): void => {
        if (specifier === null) return;
        edges.push({ source, specifier, kind, line: this.lineOf(file, node) });
      };
      if (node.kind === SyntaxKind.ImportDeclaration) push(this.stringText(view.moduleSpecifier), 'import');
      else if (node.kind === SyntaxKind.ExportDeclaration) push(this.stringText(view.moduleSpecifier), 'export');
      else if (node.kind === SyntaxKind.ImportEqualsDeclaration) push(this.stringText(view.moduleReference && (view.moduleReference as unknown as NodeView).expression), 'import-equals');
      else if (node.kind === SyntaxKind.ImportType) push(this.literalText(view.argument), 'import-type');
      else if (node.kind === SyntaxKind.CallExpression) {
        const isImport = view.expression?.kind === SyntaxKind.ImportKeyword;
        const isRequire = view.expression?.kind === SyntaxKind.Identifier && this.text(view.expression) === 'require';
        if (isImport || isRequire) push(this.stringText(view.arguments?.[0]), isImport ? 'dynamic-import' : 'require');
      }
      node.forEachChild(visit);
    };
    visit(file);
    return edges;
  }

  private stringText(node: Node | undefined): string | null {
    if (node === undefined || node.kind !== SyntaxKind.StringLiteral) return null;
    return this.text(node);
  }

  private literalText(node: Node | undefined): string | null {
    if (node === undefined) return null;
    if (node.kind === SyntaxKind.StringLiteral) return this.text(node);
    const literal = (node as NodeView).literal;
    return literal === undefined ? null : this.literalText(literal);
  }

  private text(node: Node): string | null {
    const raw = (node as Node & { readonly text?: unknown }).text;
    return typeof raw === 'string' ? raw : null;
  }

  private lineOf(file: Node, node: Node): number {
    void file;
    const sourceFile = node.getSourceFile();
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  }

  private checkEdge(edge: ImportEdge): void {
    const { source, specifier } = edge;
    const sourceLayer = ModuleGraphAnalyzer.layerOf(source);
    const target = this.resolveTarget(edge);
    const targetLayer = target === null ? null : ModuleGraphAnalyzer.layerOf(target);
    const deny = (rule: string, reason: string): void => {
      this.violations.push({ rule, source, specifier, reason });
    };
    if (edge.kind === 'require') deny('no-commonjs-require', 'Production source uses ESM imports; require() bypasses static dependency policy');
    if ((edge.kind === 'dynamic-import' || edge.kind === 'import-type') && target === null && specifier.startsWith('.')) {
      deny('non-literal-or-unresolved-relative-import', 'Relative dynamic/type import is not a resolvable string literal');
    }
    if (target !== null) {
      if (targetLayer === null) deny('target-out-of-graph', `Imported relative path is not a production source file: ${target}`);
      if (sourceLayer === 'server' && /^(?:web|desktop)\//u.test(target)) deny('server-cannot-import-clients', 'Server code cannot import web or desktop implementations');
      if ((sourceLayer === 'server' || sourceLayer === 'server-module') && /^src\/apps\/(?:cli|embed|daemon|enterprise)\//u.test(target)) deny('server-cannot-import-outer-app', 'Server/core/module cannot import a CLI, embedding, daemon, or enterprise composition root');
      if (sourceLayer === 'host-other' && /^(?:web|desktop)\//u.test(target)) deny('host-cannot-import-clients', 'Application composition code cannot import web or desktop implementations');
      if (sourceLayer === 'contracts' && targetLayer !== 'contracts') deny('contracts-must-stay-leaf', 'Contracts can only depend on other contract source');
      if (sourceLayer === 'web' && targetLayer !== 'web' && targetLayer !== 'contracts') deny('web-layer-boundary', 'Web may only import web source or generated contracts');
      if (sourceLayer === 'desktop' && targetLayer !== 'desktop' && targetLayer !== 'contracts') deny('desktop-layer-boundary', 'Desktop may only import desktop shell source or generated contracts');
      if (sourceLayer === 'kernel-adapter' && /^(?:src\/apps\/|web\/|desktop\/)/u.test(target)) deny('kernel-adapter-boundary', 'Kernel adapter cannot import application/client code');
      if (ModuleGraphAnalyzer.isDomainModule(source) && ModuleGraphAnalyzer.isDomainModule(target) && source !== target) {
        deny('module-private-dependency', 'Modules must not import another module implementation; use contracts or a declared shared port');
      }
      if (sourceLayer === 'server-module' && /^src\/apps\/server\/modules\/index\.ts$/u.test(target) && source !== 'src/apps/server/modules/index.ts') {
        deny('module-cannot-import-composition-registry', 'Only the application composition root may import modules/index.ts');
      }
      return;
    }
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('file:')) return;
    if (/^node:/u.test(specifier)) {
      if (sourceLayer === 'contracts' || sourceLayer === 'web') deny('browser-pure-module', 'Contracts/web production source must remain free of Node built-ins');
      return;
    }
    if (specifier === '@attestkern/kernel' || specifier.startsWith('@attestkern/kernel/')) {
      if (sourceLayer !== 'kernel-adapter') deny('kernel-single-import-point', 'Only src/host/kernel may import @attestkern/kernel directly');
      return;
    }
    if (specifier === '@attestkern/app-contracts' || specifier.startsWith('@attestkern/app-contracts/')) {
      if (sourceLayer === 'desktop' || sourceLayer === 'web' || sourceLayer === 'server' || sourceLayer === 'server-module' || sourceLayer === 'host-other' || sourceLayer === 'src') return;
      deny('contracts-must-stay-leaf', 'Contracts cannot import the shared contract package recursively');
      return;
    }
    if (specifier === '@attestkern/app-web' || specifier === '@attestkern/app-desktop' || specifier === '@attestkern/app' || specifier.startsWith('@attestkern/app/')) {
      deny('application-package-boundary', 'Production source cannot import another application package; share contracts instead');
      return;
    }
    if (sourceLayer === 'contracts') deny('contracts-must-stay-leaf', `Contracts cannot import external package ${specifier}`);
  }

  private resolveTarget(edge: ImportEdge): string | null {
    if (!edge.specifier.startsWith('.')) return null;
    const base = resolve(this.root, dirname(edge.source), edge.specifier);
    for (const candidate of [base, ...SOURCE_EXTENSIONS.map((extension) => base + extension), ...SOURCE_EXTENSIONS.map((extension) => join(base, `index${extension}`))]) {
      if (!existsSync(candidate)) continue;
      try {
        if (!statSync(candidate).isFile()) continue;
      } catch {
        continue;
      }
      const path = ModuleGraphAnalyzer.posix(relative(this.root, candidate));
      if (!path.startsWith('..') && this.expectedSources().has(path)) return path;
    }
    return null;
  }

  private expectedSources(): ReadonlySet<string> {
    this.expectedLookup ??= new Set(this.expectedSourceList());
    return this.expectedLookup;
  }

  private findModuleCycles(edges: readonly ImportEdge[]): readonly { readonly from: string; readonly to: string }[] {
    const links = new Map<string, Set<string>>();
    for (const edge of edges) {
      if (!ModuleGraphAnalyzer.isDomainModule(edge.source) || !edge.specifier.startsWith('.')) continue;
      const target = this.resolveTarget(edge);
      if (target === null || !ModuleGraphAnalyzer.isDomainModule(target)) continue;
      const adjacent = links.get(edge.source) ?? new Set<string>();
      adjacent.add(target);
      links.set(edge.source, adjacent);
    }
    // A direct module→module edge is already a violation; expose its cyclic edges for attribution.
    const cyclic: { from: string; to: string }[] = [];
    for (const [from, targets] of links) {
      for (const to of targets) {
        if (this.reaches(to, from, links, new Set())) cyclic.push({ from, to });
      }
    }
    return cyclic.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  }

  private reaches(from: string, target: string, links: ReadonlyMap<string, ReadonlySet<string>>, seen: Set<string>): boolean {
    if (seen.has(from)) return false;
    seen.add(from);
    for (const next of links.get(from) ?? []) if (next === target || this.reaches(next, target, links, seen)) return true;
    return false;
  }
}
