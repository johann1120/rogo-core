// Actual failed diagnostics must match runner-owned immutable structural evidence.
/* eslint-disable security/detect-non-literal-fs-filename -- Paths are bounded to a server-issued worktree and its git tree. */
import { execFile } from 'node:child_process';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { splitLines } from '@rogo/api-schemas/primitives';
import ts from 'typescript';
import { parse as parseYaml } from 'yaml';
import { getLogger } from '../../../logger.js';
import { observeProcessPromise } from '../../../platform/core/ports/RuntimeOperations.port.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import {
  fsFallback,
  gitFallback,
  noteFsFailure,
  noteGitFailure,
} from '../../../shared/infrastructure/git/git-failure.js';
import type { VerificationEnvironmentEvidence } from '../../core/ports/VerificationRunner.port.js';

const execute = promisify(execFile);
const MAX_FILE_BYTES = 1024 * 1024;
interface Command {
  file: string;
  args: readonly string[];
}
interface Package {
  name?: string;
  type?: string;
  exports?: unknown;
  scripts?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
}
interface SourceInput {
  roots: string[];
  options?: ts.CompilerOptions;
}
interface ImportEdge {
  specifier: string;
  kind: 'import' | 'require' | 'type';
}
interface MissingExports {
  paths: string[];
  edges: Map<string, Set<string>>;
  runtimeEdges: { importer: string; specifier: string; target: string; kind: ImportEdge['kind'] }[];
}
interface Workspace {
  manifest: string;
  directory: string;
  pkg: Package;
}

export interface ProvenVerificationEnvironment {
  reason: string;
  evidence: VerificationEnvironmentEvidence;
}

export class VerificationBaseline {
  private constructor(
    private readonly root: string,
    private readonly baseCommit: string,
    private readonly environment: NodeJS.ProcessEnv,
    private readonly pkg: Package,
    private readonly sameRootManifest: boolean,
    private readonly workspaces: readonly Workspace[],
    private readonly baseFiles: ReadonlySet<string>,
    private readonly gitExecution: GitExecutionClient,
  ) {}

  static async read(
    root: string,
    baseCommit: string | null | undefined,
    environment: NodeJS.ProcessEnv,
    execution: GitExecutionClient = processGitExecution,
  ): Promise<VerificationBaseline | null> {
    if (baseCommit === undefined || baseCommit === null || !/^[a-f0-9]{40,64}$/i.test(baseCommit))
      return null;
    try {
      const tree = await realpath(root);
      const git = (args: string[]) => gitRead(tree, environment, args, execution);
      await git(['cat-file', '-e', `${baseCommit}^{commit}`]);
      const [currentManifest, oldManifest, listing, baseListing] = await Promise.all([
        readWithin(tree, 'package.json'),
        git(['show', `${baseCommit}:package.json`]),
        git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
        git(['ls-tree', '-r', '-z', '--name-only', baseCommit]),
      ]);
      if (currentManifest === null || Buffer.byteLength(oldManifest, 'utf8') > MAX_FILE_BYTES)
        return null;
      const pkg = JSON.parse(currentManifest) as Package;
      const oldPkg = JSON.parse(oldManifest) as Package;
      const currentPatterns = await workspacePatterns(tree, pkg);
      const baseWorkspace = await git(['show', `${baseCommit}:pnpm-workspace.yaml`]).catch(
        gitFallback(null, { op: 'verificationBaseline.baseWorkspace' }),
      );
      if (baseWorkspace !== null && Buffer.byteLength(baseWorkspace, 'utf8') > MAX_FILE_BYTES)
        return null;
      const basePatterns = patternsOf(oldPkg, baseWorkspace);
      const files = listing.split('\0').filter(Boolean);
      const membershipKnown = currentPatterns.every((pattern) => /^!?[\w./*-]+$/.test(pattern));
      if (files.length > 20_000) return null;
      const workspaces: Workspace[] = [];
      if (membershipKnown && JSON.stringify(currentPatterns) === JSON.stringify(basePatterns)) {
        for (const manifest of files.filter(
          (file) =>
            file.endsWith('/package.json') &&
            currentPatterns.some(
              (pattern) => !pattern.startsWith('!') && matches(path.posix.dirname(file), pattern),
            ) &&
            !currentPatterns.some(
              (pattern) =>
                pattern.startsWith('!') && matches(path.posix.dirname(file), pattern.slice(1)),
            ),
        )) {
          const current = await readWithin(tree, manifest);
          const before = await git(['show', `${baseCommit}:${manifest}`]).catch(
            gitFallback(null, { op: 'verificationBaseline.baseManifest' }),
          );
          if (current === null || before === null || current !== before) {
            workspaces.length = 0;
            break;
          }
          workspaces.push({
            manifest,
            directory: path.posix.dirname(manifest),
            pkg: JSON.parse(current) as Package,
          });
        }
      }
      return new VerificationBaseline(
        tree,
        baseCommit,
        environment,
        pkg,
        currentManifest === oldManifest,
        workspaces,
        new Set(baseListing.split('\0').filter(Boolean)),
        execution,
      );
    } catch (error) {
      // A base commit the clone lacks, or a manifest it does not have: no baseline, quietly.
      noteGitFailure(error, { op: 'verificationBaseline.read', extra: { baseCommit } });
      return null;
    }
  }

  missingExecutable(command: Command): ProvenVerificationEnvironment | null {
    // Repository settings are external to the change. A package script edit, a new executable
    // path in this checkout, or missing provenance cannot turn the change's typo into a park.
    if (!this.sameRootManifest || command.file.includes('/') || command.file.includes('\\'))
      return null;
    return {
      reason: `pre-existing verification executable ${command.file} could not spawn (ENOENT), compared with base ${this.baseCommit}`,
      evidence: {
        kind: 'missing_executable',
        baseCommit: this.baseCommit,
        paths: ['package.json'],
      },
    };
  }

  async workspaceFailure(
    command: Command,
    stderr?: string,
  ): Promise<ProvenVerificationEnvironment | null> {
    if (!this.sameRootManifest || this.workspaces.length === 0) return null;
    const resolved = this.execution(command);
    if (resolved === null) return null;
    const input = await this.sourceRoots(resolved);
    if (input === null) return null;
    try {
      const candidates = await this.inspectModules(input.roots, input.options !== undefined);
      if (candidates === null || candidates.paths.length === 0) return null;
      if (
        input.options !== undefined &&
        !(await onlyMissingExportDiagnostics(
          this.root,
          input,
          candidates,
          resolved,
          this.environment,
        ))
      )
        return null;
      const runtimePath =
        input.options === undefined
          ? await missingRuntimeExport(this.root, candidates, stderr)
          : null;
      if (input.options === undefined && runtimePath === null) return null;
      const paths = runtimePath === null ? candidates.paths : [runtimePath];
      return {
        reason: `pre-existing workspace exports are unbuilt: ${paths.join(', ')} (base ${this.baseCommit})`,
        evidence: {
          kind: 'workspace_export',
          baseCommit: this.baseCommit,
          paths,
        },
      };
    } catch (error) {
      noteGitFailure(error, {
        op: 'verificationBaseline.workspaceFailure',
        extra: { baseCommit: this.baseCommit },
      });
      return null;
    }
  }

  private execution(command: Command): Command | null {
    if (!['npm', 'pnpm', 'yarn'].includes(path.basename(command.file))) return command;
    const args = [...command.args];
    const script = args[0] === 'run' ? args[1] : args[0];
    if (script === undefined) return null;
    const value = new Map(Object.entries(this.pkg.scripts ?? {})).get(script);
    if (value === undefined || /[;&|<>`$]/.test(value)) return null;
    const [file, ...scriptArgs] = value.trim().split(/\s+/);
    return file === undefined ? null : { file, args: scriptArgs };
  }

  private async sourceRoots(command: Command): Promise<SourceInput | null> {
    const binary = path.basename(command.file);
    if (['node', 'nodejs', 'tsx', 'ts-node'].includes(binary)) {
      const entry = command.args[0];
      if (entry === undefined || entry.startsWith('-')) return null;
      const resolved = path.resolve(this.root, entry);
      // The checkout itself counts: `node .` runs from its root.
      return isInsideRoot(this.root, resolved, { rootCounts: true })
        ? { roots: [path.relative(this.root, resolved)] }
        : null;
    }
    if (binary !== 'tsc') return null;
    const denied = new Set([
      '--build',
      '-b',
      '--watch',
      '-w',
      '--help',
      '-h',
      '--version',
      '-v',
      '--showConfig',
      '--listFilesOnly',
      '--generateTrace',
    ]);
    if (command.args.some((arg) => denied.has(arg) || arg.startsWith('@'))) return null;
    if (command.args.length > 128 || command.args.some((arg) => arg.length > 4096)) return null;
    const parsed = ts.parseCommandLine([...command.args]);
    if (parsed.errors.length > 0) return null;
    if (parsed.fileNames.length > 0) {
      if (parsed.options.project !== undefined) return null;
      return { roots: parsed.fileNames, options: parsed.options };
    }
    return this.configuredTsRoots(command.args);
  }

  private async configuredTsRoots(args: readonly string[]): Promise<SourceInput | null> {
    const config = await boundedTsConfig(this.root, args);
    if (config === null) return null;
    for (const [file, current] of config.configs) {
      // A config file of the checkout: below its root.
      if (!isInsideRoot(this.root, file, { rootCounts: false })) return null;
      const relative = path.relative(this.root, file);
      const before = await gitRead(
        this.root,
        this.environment,
        ['show', `${this.baseCommit}:${relative}`],
        this.gitExecution,
      ).catch(gitFallback(null, { op: 'verificationBaseline.baseTsConfig' }));
      if (current !== before) return null;
    }
    // Every root inside the checkout, the checkout itself included.
    return config.roots.every((file) => isInsideRoot(this.root, file, { rootCounts: true }))
      ? {
          roots: config.roots.map((file) => path.relative(this.root, file)),
          options: config.options,
        }
      : null;
  }

  private async inspectModules(
    roots: readonly string[],
    types: boolean,
  ): Promise<MissingExports | null> {
    const pending = [...roots];
    const seen = new Set<string>();
    const missing = new Set<string>();
    const edges = new Map<string, Set<string>>();
    const runtimeEdges: MissingExports['runtimeEdges'] = [];
    let bytes = 0;
    while (pending.length > 0) {
      const file = pending.pop();
      if (file === undefined || seen.has(file)) continue;
      if (seen.size > 2000) return null;
      seen.add(file);
      const source = await this.sourceImports(file);
      if (source === null) return null;
      bytes += source.bytes;
      if (bytes > 8 * 1024 * 1024) return null;
      if (
        !(await this.followImports(file, source.imports, types, {
          pending,
          missing,
          edges,
          runtimeEdges,
        }))
      )
        return null;
    }
    return { paths: [...missing].toSorted((a, b) => a.localeCompare(b)), edges, runtimeEdges };
  }

  private async followImports(
    file: string,
    imports: readonly ImportEdge[],
    types: boolean,
    graph: {
      pending: string[];
      missing: Set<string>;
      edges: Map<string, Set<string>>;
      runtimeEdges: MissingExports['runtimeEdges'];
    },
  ): Promise<boolean> {
    for (const edge of imports) {
      const target = await this.moduleTarget(file, edge, types);
      if (target === null) return false;
      if (target.kind === 'follow') graph.pending.push(target.path);
      if (target.kind !== 'missing') continue;
      graph.missing.add(target.path);
      graph.runtimeEdges.push({
        importer: file,
        specifier: edge.specifier,
        target: target.path,
        kind: edge.kind,
      });
      const owned = graph.edges.get(file) ?? new Set<string>();
      owned.add(edge.specifier);
      graph.edges.set(file, owned);
    }
    return true;
  }

  private async sourceImports(
    file: string,
  ): Promise<{ imports: ImportEdge[]; bytes: number } | null> {
    const current = await readWithin(this.root, file);
    const before = await gitRead(
      this.root,
      this.environment,
      ['show', `${this.baseCommit}:${file}`],
      this.gitExecution,
    ).catch(gitFallback(null, { op: 'verificationBaseline.baseSource' }));
    if (current === null || before === null) return null;
    const imports = staticImports(current, file);
    const oldImports = staticImports(before, file);
    if (
      imports === null ||
      oldImports === null ||
      JSON.stringify(imports) !== JSON.stringify(oldImports)
    )
      return null;
    return {
      imports,
      bytes: Buffer.byteLength(current, 'utf8') + Buffer.byteLength(before, 'utf8'),
    };
  }

  private async moduleTarget(
    file: string,
    edge: ImportEdge,
    types: boolean,
  ): Promise<ModuleTarget | null> {
    if (!types && edge.kind === 'type') return { kind: 'ignore' };
    // ESM require may be absent or shadowed; only a CommonJS source's built-in require
    // is a proven runtime loader here. TypeScript diagnostics decide their own edges.
    if (!types && edge.kind === 'require' && !/\.(?:cts|cjs)$/.test(file)) return null;
    if (!edge.specifier.startsWith('.')) return this.workspaceTarget(edge, types);
    const target = await relativeModule(
      this.root,
      path.posix.join(path.posix.dirname(file), edge.specifier),
    );
    return target === null ? null : { kind: 'follow', path: target };
  }

  private async workspaceTarget(edge: ImportEdge, types: boolean): Promise<ModuleTarget | null> {
    const workspace = this.workspaces.find((entry) => ownsImport(entry, edge.specifier));
    const name = workspace?.pkg.name;
    if (workspace === undefined || name === undefined) return { kind: 'ignore' };
    const subpath = edge.specifier === name ? '.' : `.${edge.specifier.slice(name.length)}`;
    const target = exportTarget(
      workspace.pkg.exports,
      subpath,
      types,
      edge.kind === 'require' ? 'require' : 'import',
    );
    if (target?.startsWith('./') !== true) return null;
    const relative = path.posix.normalize(path.posix.join(workspace.directory, target));
    if (!relative.startsWith(`${workspace.directory}/`)) return null;
    if ((await readWithin(this.root, relative)) !== null) return { kind: 'follow', path: relative };
    if (this.baseFiles.has(relative) || !(await absent(this.root, relative))) return null;
    return { kind: 'missing', path: relative };
  }
}

async function gitRead(
  cwd: string,
  env: NodeJS.ProcessEnv,
  args: string[],
  execution: GitExecutionClient,
): Promise<string> {
  const result = await execution.execFile(['-c', 'safe.directory=*', ...args], {
    cwd,
    env,
    timeoutMs: 10_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return result.stdout;
}
async function readWithin(root: string, relative: string): Promise<string | null> {
  try {
    const file = await realpath(path.resolve(root, relative));
    const info = await stat(file);
    if (!file.startsWith(`${root}${path.sep}`) || !info.isFile() || info.size > MAX_FILE_BYTES)
      return null;
    const value = await readFile(file, 'utf8');
    return Buffer.byteLength(value, 'utf8') <= MAX_FILE_BYTES ? value : null;
  } catch (error) {
    noteGitFailure(error, { op: 'verificationBaseline.readWithin', extra: { relative } });
    return null;
  }
}
type ModuleTarget = { kind: 'ignore' } | { kind: 'follow' | 'missing'; path: string };

interface RuntimeModuleFailure {
  target: string;
  importer: string | null;
  kind: 'import' | 'require';
}

// A static graph alone cannot establish which loader ran: a dynamic import may be dormant,
// or a require may occur after an unrelated throw. Accept only one native uncaught loader
// diagnostic from this failed execution, then match its paths to the base-proven graph.
function runtimeModuleFailure(stderr: string | undefined): RuntimeModuleFailure | null {
  if (stderr === undefined || Buffer.byteLength(stderr, 'utf8') > MAX_FILE_BYTES) return null;
  const lines = splitLines(stderr.trimEnd());
  if (!/^node:internal\/modules\/(?:esm\/resolve|cjs\/loader):\d+$/.test(lines[0] ?? ''))
    return null;
  if (!/^Node\.js v\d+\.\d+\.\d+$/.test(lines.at(-1) ?? '')) return null;
  const errors = lines.filter((line) => /^\w*(?:Error|Exception)(?:\s|:|\[)/.test(line));
  if (errors.length !== 1) return null;
  const message = errors[0] ?? '';
  const esm =
    /^Error \[ERR_MODULE_NOT_FOUND\]: Cannot find module '([^'\n]+)' imported from (.+)$/.exec(
      message,
    );
  if (esm !== null) {
    const url = lines.find((line) => line.startsWith('  url: '));
    const value = /^ {2}url: '([^'\n]+)'$/.exec(url ?? '')?.[1];
    if (!lines.includes("  code: 'ERR_MODULE_NOT_FOUND',") || value === undefined) return null;
    try {
      return fileURLToPath(value) === esm[1]
        ? { target: esm[1], importer: esm[2] ?? null, kind: 'import' }
        : null;
    } catch (error) {
      // Not a file URL: no loader failure to match, quietly.
      noteGitFailure(error, {
        op: 'verificationBaseline.loaderUrl',
        expected: [/ERR_INVALID_(?:URL|FILE_URL)/],
      });
      return null;
    }
  }
  const cjs = /^Error: Cannot find module '([^'\n]+)'$/.exec(message);
  if (cjs === null || !lines.includes("  code: 'MODULE_NOT_FOUND',")) return null;
  if (
    !lines.some((line) =>
      /^ {4}at (?:createEsmNotFoundErr|finalizeEsmResolution) \(node:internal\/modules\/cjs\/loader:/.test(
        line,
      ),
    )
  )
    return null;
  return { target: cjs[1] ?? '', importer: null, kind: 'require' };
}

async function missingRuntimeExport(
  root: string,
  missing: MissingExports,
  stderr: string | undefined,
): Promise<string | null> {
  const failure = runtimeModuleFailure(stderr);
  if (failure === null) return null;
  const target = await canonicalMissingTarget(root, failure.target);
  const importer =
    failure.importer === null
      ? null
      : await realpath(failure.importer).catch(
          fsFallback(null, { op: 'verificationEnv.importerRealpath', path: failure.importer }),
        );
  if (target === null || (failure.importer !== null && importer === null)) return null;
  return (
    missing.runtimeEdges.find(
      (edge) =>
        edge.kind === failure.kind &&
        path.resolve(root, edge.target) === target &&
        (failure.kind === 'require' || path.resolve(root, edge.importer) === importer),
    )?.target ?? null
  );
}

// Node reports a logical node_modules path whose final generated directory may not exist.
// Resolve the existing ancestor (including the actual package symlink), rather than guessing
// a workspace from the diagnostic's package name or a node_modules naming convention.
async function canonicalMissingTarget(root: string, target: string): Promise<string | null> {
  if (!path.isAbsolute(target) || !target.startsWith(`${root}${path.sep}`)) return null;
  let ancestor = target;
  const suffix: string[] = [];
  for (let depth = 0; depth < 64 && ancestor.startsWith(`${root}${path.sep}`); depth++) {
    try {
      const resolved = await realpath(ancestor);
      const canonical = path.join(resolved, ...suffix);
      return canonical.startsWith(`${root}${path.sep}`) ? canonical : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        noteFsFailure(error, {
          op: 'verificationEnv.missingTargetRealpath',
          path: ancestor,
          absent: ['ENOENT'],
        });
        return null;
      }
      suffix.unshift(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
    }
  }
  return null;
}

function ownsImport(workspace: Workspace, specifier: string): boolean {
  const name = workspace.pkg.name;
  return name !== undefined && (specifier === name || specifier.startsWith(`${name}/`));
}

type ReadImportEdge = ImportEdge | { kind: 'opaque' } | null;
function literalEdge(
  value: ts.Node | undefined,
  kind: ImportEdge['kind'],
): Exclude<ReadImportEdge, null> {
  return value !== undefined && ts.isStringLiteral(value)
    ? { specifier: value.text, kind }
    : { kind: 'opaque' };
}
function declarationKind(node: ts.ImportDeclaration | ts.ExportDeclaration): ImportEdge['kind'] {
  if (ts.isExportDeclaration(node)) {
    const names = node.exportClause;
    return node.isTypeOnly ||
      (names !== undefined &&
        ts.isNamedExports(names) &&
        names.elements.length > 0 &&
        names.elements.every((item) => item.isTypeOnly))
      ? 'type'
      : 'import';
  }
  const clause = node.importClause;
  const named = clause?.namedBindings;
  return clause?.phaseModifier === ts.SyntaxKind.TypeKeyword ||
    (clause?.name === undefined &&
      named !== undefined &&
      ts.isNamedImports(named) &&
      named.elements.length > 0 &&
      named.elements.every((item) => item.isTypeOnly))
    ? 'type'
    : 'import';
}
function declarationEdge(node: ts.Node): ReadImportEdge {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier === undefined
      ? null
      : literalEdge(node.moduleSpecifier, declarationKind(node));
  if (ts.isImportEqualsDeclaration(node)) {
    const reference = node.moduleReference;
    if (ts.isExternalModuleReference(reference)) {
      const kind = node.isTypeOnly ? 'type' : 'require';
      return literalEdge(reference.expression, kind);
    }
    return { kind: 'opaque' };
  }
  if (ts.isImportTypeNode(node))
    return ts.isLiteralTypeNode(node.argument)
      ? literalEdge(node.argument.literal, 'type')
      : { kind: 'opaque' };
  return null;
}
function loaderKind(expression: ts.Expression): ImportEdge['kind'] | 'opaque' | null {
  if (expression.kind === ts.SyntaxKind.ImportKeyword) return 'import';
  if (ts.isIdentifier(expression) && expression.text === 'require') return 'require';
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression))
    return null;
  if (expression.expression.text === 'require')
    return expression.name.text === 'resolve' ? 'require' : 'opaque';
  return expression.expression.text === 'module' && expression.name.text === 'require'
    ? 'require'
    : null;
}
function callEdge(node: ts.Node): ReadImportEdge {
  if (!ts.isCallExpression(node)) return null;
  const kind = loaderKind(node.expression);
  if (kind === null) return null;
  return kind === 'opaque' || node.arguments.length !== 1
    ? { kind: 'opaque' }
    : literalEdge(node.arguments[0], kind);
}
function directRequireUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isCallExpression(parent) && parent.expression === node) return true;
  if (ts.isExternalModuleReference(parent)) return true;
  if (!ts.isPropertyAccessExpression(parent)) return false;
  return (
    parent.expression === node ||
    (parent.name === node &&
      ts.isIdentifier(parent.expression) &&
      parent.expression.text === 'module')
  );
}
function opaqueModuleUse(node: ts.Node): boolean {
  if (ts.isImportSpecifier(node) && (node.propertyName?.text ?? node.name.text) === 'createRequire')
    return true;
  if (
    ts.isElementAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    ['require', 'module'].includes(node.expression.text)
  )
    return true;
  return ts.isIdentifier(node) && node.text === 'require' && !directRequireUse(node);
}
function staticImports(source: string, file: string): ImportEdge[] | null {
  if (Buffer.byteLength(source, 'utf8') > 1024 * 1024) return null;
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const diagnostics = (parsed as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] })
    .parseDiagnostics;
  if (diagnostics.length > 0) return null;
  const imports = new Map<string, ImportEdge>();
  const result = { opaque: false };
  function visit(node: ts.Node): void {
    const edge = declarationEdge(node) ?? callEdge(node);
    if (edge?.kind === 'opaque' || opaqueModuleUse(node)) result.opaque = true;
    else if (edge !== null) imports.set(`${edge.kind}:${edge.specifier}`, edge);
    ts.forEachChild(node, visit);
  }
  visit(parsed);
  return result.opaque
    ? null
    : [...imports.entries()].toSorted(([a], [b]) => a.localeCompare(b)).map(([, value]) => value);
}

function exportTarget(
  exports: unknown,
  subpath: string,
  types: boolean,
  mode: 'import' | 'require' = 'import',
): string | null {
  if (typeof exports === 'string') return subpath === '.' ? exports : null;
  if (exports === null || typeof exports !== 'object' || Array.isArray(exports)) return null;
  const entries = new Map(Object.entries(exports));
  if ([...entries.keys()].some((key) => key.startsWith('.')))
    return exportTarget(entries.get(subpath), '.', types, mode);
  if (subpath !== '.') return null;
  if (types && entries.has('types')) return exportTarget(entries.get('types'), '.', true, mode);
  // Node's active conditions, in manifest order. A missing import condition must not fall
  // through to an unrelated require/browser target that Node would never select.
  for (const [condition, target] of entries)
    if (['node', mode, 'default'].includes(condition))
      return exportTarget(target, '.', types, mode);
  return null;
}
async function relativeModule(root: string, relative: string): Promise<string | null> {
  const candidates = /\.[cm]?[jt]sx?$/.test(relative)
    ? [relative]
    : [
        relative,
        ...['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '/index.ts', '/index.js'].map(
          (extension) => `${relative}${extension}`,
        ),
      ];
  for (const candidate of candidates)
    if ((await readWithin(root, candidate)) !== null) return candidate;
  return null;
}
async function workspacePatterns(root: string, pkg: Package): Promise<string[]> {
  const relative = 'pnpm-workspace.yaml';
  const declaration = await readWithin(root, relative);
  if (declaration !== null) return patternsOf(pkg, declaration);
  const present = await lstat(path.join(root, relative)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  });
  if (present !== null) throw new Error('workspace declaration is outside bounded readable inputs');
  return patternsOf(pkg, null);
}
function patternsOf(pkg: Package, yaml: string | null): string[] {
  const fromPackage = Array.isArray(pkg.workspaces)
    ? pkg.workspaces
    : (pkg.workspaces?.packages ?? []);
  const parsed: unknown = yaml === null ? null : parseYaml(yaml);
  const fromYaml: unknown =
    parsed !== null && typeof parsed === 'object'
      ? new Map(Object.entries(parsed)).get('packages')
      : null;
  return [
    ...fromPackage,
    ...(Array.isArray(fromYaml)
      ? fromYaml.filter((item): item is string => typeof item === 'string')
      : []),
  ].toSorted((a, b) => a.localeCompare(b));
}
function matches(directory: string, glob: string): boolean {
  if (!/^[\w./*-]+$/.test(glob)) return false;
  const pattern = glob
    .replaceAll('.', String.raw`\.`)
    .replaceAll('**', '\0')
    .replaceAll('*', '[^/]*')
    .replaceAll('\0', '.*');
  // eslint-disable-next-line security/detect-non-literal-regexp -- Only a validated workspace glob, with all regex punctuation escaped above.
  return new RegExp(`^${pattern}/?$`).test(directory);
}

async function absent(root: string, relative: string): Promise<boolean> {
  try {
    await stat(path.join(root, relative));
    return false;
  } catch (error) {
    // Not there is the answer; anything else reads "not absent", as before, and says why.
    return (
      noteFsFailure(error, { op: 'verificationEnv.absent', path: relative, absent: ['ENOENT'] }) ===
      'absent'
    );
  }
}

// Structured diagnostics run off-thread: source count/bytes, heap and wall time are bounded.
// Unknown compiler versions/configuration or any non-proven error keep the command a rejection.
async function onlyMissingExportDiagnostics(
  root: string,
  input: SourceInput,
  missing: MissingExports,
  command: Command,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  if (input.roots.length > 1000 || input.options === undefined) return false;
  if (!(await matchingCompiler(root, command.file, env))) return false;
  try {
    const version = await observeProcessPromise('verification.compiler', () =>
      execute(command.file, ['--version'], {
        cwd: root,
        env,
        timeout: 3000,
        maxBuffer: 1024,
      }),
    );
    if (version.stderr.trim() !== '' || version.stdout.trim() !== `Version ${ts.version}`)
      return false;
  } catch (error) {
    getLogger().warn(
      { command: command.file, err: error },
      'verification.compiler.version_unreadable',
    );
    return false;
  }
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    try {
      const ts = require(workerData.compiler);
      const started = Date.now();
      let count = 0, bytes = 0;
      const token = { isCancellationRequested: () => Date.now() - started > 8000, throwIfCancellationRequested() { if (this.isCancellationRequested()) throw new Error('compiler deadline'); } };
      const host = ts.createCompilerHost(workerData.options);
      const read = host.readFile.bind(host);
      host.readFile = (file) => {
        token.throwIfCancellationRequested();
        if (++count > 2500) throw new Error('compiler file budget');
        const value = read(file);
        bytes += Buffer.byteLength(value ?? '', 'utf8');
        if (bytes > 64 * 1024 * 1024) throw new Error('compiler byte budget');
        return value;
      };
      const program = ts.createProgram({ rootNames: workerData.roots, options: workerData.options, host });
      const diagnostics = [
        ...program.getOptionsDiagnostics(token), ...program.getGlobalDiagnostics(token),
        ...program.getSyntacticDiagnostics(undefined, token), ...program.getSemanticDiagnostics(undefined, token),
      ].filter(d => d.category === ts.DiagnosticCategory.Error);
      if (diagnostics.length === 0 || diagnostics.length > 1000) throw new Error('no bounded error proof');
      const errors = diagnostics.map(d => {
        let specifier = null;
        if (d.file && d.start !== undefined && d.length !== undefined) {
          const end = d.start + d.length;
          function visit(node) {
            if (ts.isStringLiteral(node) && node.getStart(d.file) <= d.start && node.getEnd() >= end) specifier = node.text;
            ts.forEachChild(node, visit);
          }
          visit(d.file);
        }
        return { code: d.code, file: d.file?.fileName ?? null, specifier };
      });
      parentPort.postMessage(errors);
    } catch { parentPort.postMessage(null); }
  `;
  const errors = await boundedWorker<CompilerError[]>(
    source,
    {
      compiler: ts.sys.getExecutingFilePath(),
      roots: input.roots.map((file) => path.resolve(root, file)),
      options: input.options,
    },
    256,
    10_000,
  );
  return (
    errors !== null &&
    errors.length > 0 &&
    errors.every(
      (error) =>
        error.code === 2307 &&
        error.file !== null &&
        error.specifier !== null &&
        missing.edges.get(path.relative(root, error.file))?.has(error.specifier) === true,
    )
  );
}

async function matchingCompiler(
  root: string,
  file: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  try {
    const expectedApi = await realpath(ts.sys.getExecutingFilePath());
    const expectedEntry = await realpath(path.resolve(path.dirname(expectedApi), '../bin/tsc'));
    const locations =
      file.includes('/') || file.includes('\\')
        ? [path.resolve(root, file)]
        : (env['PATH'] ?? '')
            .split(path.delimiter)
            .map((directory) => path.resolve(root, directory, file));
    let binary: string | null = null;
    for (const location of locations) {
      const info = await stat(location).catch(
        fsFallback(null, { op: 'verificationEnv.compilerCandidate', path: location }),
      );
      if (info?.isFile() && (info.mode & 0o111) !== 0) {
        binary = await realpath(location);
        break;
      }
    }
    if (binary === null) return false;
    if (binary === expectedEntry) return true;
    if (path.basename(path.dirname(binary)) !== '.bin') return false;
    const api = await realpath(
      path.resolve(path.dirname(binary), '../typescript/lib/typescript.js'),
    );
    // eslint-disable-next-line security/detect-possible-timing-attacks -- Public compiler path identity, not secret material.
    if (api !== expectedApi) return false;
    // Accept only the official pnpm shim this API booted with (or the direct official entry).
    // Different installs/wrappers/versions fail closed until their compiler can be proven equal.
    const own = path.join(process.cwd(), 'node_modules/.bin/tsc');
    const normalize = (source: string) => source.replace(/^# cmd-shim-target=.*$/m, '');
    const [actual, trusted] = await Promise.all([readCompilerShim(binary), readCompilerShim(own)]);
    if (actual === null || trusted === null) return false;
    return normalize(actual) === normalize(trusted);
  } catch (error) {
    getLogger().warn({ command: file, err: error }, 'verification.compiler.identity_unproven');
    return false;
  }
}

async function readCompilerShim(file: string): Promise<string | null> {
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
  const source = await readFile(file, 'utf8');
  return Buffer.byteLength(source, 'utf8') <= MAX_FILE_BYTES ? source : null;
}

async function boundedTsConfig(
  root: string,
  args: readonly string[],
): Promise<{ roots: string[]; options: ts.CompilerOptions; configs: [string, string][] } | null> {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const fs = require('node:fs'), path = require('node:path');
    try {
      const ts = require(workerData.compiler);
      const parsed = ts.parseCommandLine(workerData.args);
      if (parsed.errors.length) throw new Error('unsupported command');
      const inside = file => { const real = fs.realpathSync(file); if (real !== workerData.root && !real.startsWith(workerData.root + path.sep)) throw new Error('external config'); return real; };
      let file = parsed.options.project === undefined ? ts.findConfigFile(workerData.root, ts.sys.fileExists) : path.resolve(workerData.root, parsed.options.project);
      if (file && fs.statSync(file).isDirectory()) file = path.join(file, 'tsconfig.json');
      if (!file) throw new Error('missing config');
      inside(file);
      const configs = new Map(); let reads = 0, bytes = 0;
      const config = ts.getParsedCommandLineOfConfigFile(file, parsed.options, {
        ...ts.sys,
        readFile: file => {
          if (++reads > 256) throw new Error('config read budget');
          inside(file);
          const value = ts.sys.readFile(file);
          if (value !== undefined) {
            bytes += Buffer.byteLength(value, 'utf8');
            if (bytes > 1024 * 1024) throw new Error('config byte budget');
            configs.set(file, value);
          }
          return value;
        },
        readDirectory: (directory, ...rest) => {
          if (++reads > 256) throw new Error('config directory budget');
          inside(directory);
          const found = ts.sys.readDirectory(directory, ...rest);
          if (found.length > 1000) throw new Error('source budget');
          return found;
        },
        onUnRecoverableConfigFileDiagnostic: () => { throw new Error('config diagnostic'); },
      });
      if (!config || config.errors.length || config.projectReferences?.length || config.fileNames.length > 1000) throw new Error('unsupported configuration');
      parentPort.postMessage({ roots: config.fileNames, options: config.options, configs: [...configs] });
    } catch { parentPort.postMessage(null); }
  `;
  return boundedWorker<ParsedTsConfig>(
    source,
    {
      root,
      args,
      compiler: ts.sys.getExecutingFilePath(),
    },
    128,
    5000,
  );
}

interface CompilerError {
  code: number;
  file: string | null;
  specifier: string | null;
}
interface ParsedTsConfig {
  roots: string[];
  options: ts.CompilerOptions;
  configs: [string, string][];
}
function boundedWorker<T>(
  source: string,
  workerData: Record<string, unknown>,
  heapMb: number,
  timeoutMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    const worker = new Worker(source, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: heapMb },
      workerData,
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      resolve(null);
    }, timeoutMs);
    const finish = (value: T | null) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(value);
    };
    worker.once('message', finish);
    worker.once('error', () => {
      finish(null);
    });
    worker.once('exit', () => {
      finish(null);
    });
  });
}
