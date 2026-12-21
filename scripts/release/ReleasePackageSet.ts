import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ReleaseMetadataCodec, type PackageManifest, type ReleaseMetadata } from './ReleaseMetadata.ts';

export interface ReleaseCheck {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly pending: readonly string[];
}

/** Owns release metadata, its package manifests, and the one-off lock regeneration requirement. */
export class ReleasePackageSet {
  public static readonly metadataFile = 'config/release/release-metadata.json';
  public static readonly schemaFile = 'config/release/release-metadata.schema.json';
  public static readonly packages = [
    ['root', 'package.json'],
    ['web', 'web/package.json'],
    ['desktop', 'desktop/package.json'],
    ['contracts', 'packages/contracts/package.json'],
  ] as const;

  public constructor(private readonly root: string) {}

  public metadata(): ReleaseMetadata {
    return ReleaseMetadataCodec.parse(this.read(ReleasePackageSet.metadataFile), ReleasePackageSet.metadataFile);
  }

  public writeMetadata(metadata: ReleaseMetadata): void {
    ReleaseMetadataCodec.validate(metadata, ReleasePackageSet.metadataFile);
    this.atomic(ReleasePackageSet.metadataFile, ReleaseMetadataCodec.serialize(metadata));
  }

  public check(): ReleaseCheck {
    const errors: string[] = [];
    const pending: string[] = [];
    let metadata: ReleaseMetadata;
    try {
      metadata = this.metadata();
    } catch (error) {
      return { ok: false, errors: [this.message(error)], pending };
    }
    this.checkSchema(errors);
    this.checkVersions(metadata, errors);
    this.checkMigration(metadata, errors);
    this.checkRuntime(metadata, errors);
    this.checkLock(metadata, errors, pending);
    return { ok: errors.length === 0, errors, pending };
  }

  /** Only the version field and contract version change; sibling scripts and manifests' formatting stay untouched. */
  public sync(version: string): void {
    const metadata = this.metadata();
    const next: ReleaseMetadata = {
      ...metadata,
      version,
      contracts: { ...metadata.contracts, version },
    };
    ReleaseMetadataCodec.validate(next, ReleasePackageSet.metadataFile);
    for (const [, relative] of ReleasePackageSet.packages) {
      if (this.manifest(relative).version === version) continue;
      this.atomic(relative, this.replaceJsonValue(this.read(relative), 'version', version));
    }
    const lock = JSON.parse(this.read('package-lock.json')) as { version?: unknown; packages?: Record<string, { version?: unknown }> };
    if (lock.version !== version || lock.packages?.['']?.version !== version) {
      throw new Error('package-lock.json synchronized fields are not updated by the manifest writer; run npm install --package-lock-only --ignore-scripts');
    }
    if (lock.packages?.['packages/contracts']?.version !== version && Array.isArray(this.manifest('package.json').workspaces)) {
      throw new Error('contracts workspace version in lock requires npm install --package-lock-only --ignore-scripts');
    }
    this.writeMetadata(next);
  }

  private checkSchema(errors: string[]): void {
    try {
      const schema = JSON.parse(this.read(ReleasePackageSet.schemaFile)) as {
        required?: unknown; properties?: Record<string, { properties?: Record<string, { enum?: unknown }> }>;
      };
      for (const key of ['$schema', 'schemaVersion', 'version', 'kernel', 'contracts', 'migration', 'update', 'runtime']) {
        if (!Array.isArray(schema.required) || !schema.required.includes(key)) errors.push(`release schema missing required field ${key}`);
      }
      const channels = schema.properties?.['update']?.properties?.['channel']?.enum;
      if (!Array.isArray(channels) || !['latest', 'beta', 'alpha'].every((value) => channels.includes(value))) {
        errors.push('release schema must declare all update.channel values');
      }
    } catch (error) {
      errors.push(this.message(error));
    }
  }

  private checkVersions(metadata: ReleaseMetadata, errors: string[]): void {
    for (const [label, relative] of ReleasePackageSet.packages) {
      try {
        if (this.manifest(relative).version !== metadata.version) errors.push(`${label} version differs from release metadata ${metadata.version}: ${relative}`);
      } catch (error) {
        errors.push(`${relative}: ${this.message(error)}`);
      }
    }
    try {
      const root = JSON.parse(this.read('package.json')) as PackageManifest;
      if (root.version !== metadata.version) errors.push('root version differs from release metadata');
      if (root.packageManager !== metadata.runtime.packageManager) errors.push('root packageManager differs from release metadata');
      if (root.engines?.['node'] !== metadata.runtime.enginesNode) errors.push('root engines.node differs from release metadata');
      for (const [label, relative] of [['root', 'package.json'], ['desktop', 'desktop/package.json']] as const) {
        if (this.manifest(relative).engines?.['node'] !== metadata.runtime.enginesNode) errors.push(`${label} engines.node differs from runtime floor`);
      }
      if (this.manifest('packages/contracts/package.json').dependencies !== undefined) {
        errors.push('contracts must not declare application dependencies');
      }
      if (root.dependencies?.['@attestkern/kernel'] !== metadata.kernel.dependency) errors.push('root kernel dependency drifted');
      if (this.manifest('package.json').dependencies?.['@attestkern/app-contracts'] !== metadata.contracts.dependency) errors.push('root contracts dependency must be the local file link');
      for (const relative of ['web/package.json', 'desktop/package.json']) {
        const contracts = this.manifest(relative).dependencies?.['@attestkern/app-contracts'];
        if (contracts !== undefined && contracts !== '*' && contracts !== metadata.contracts.dependency && contracts !== metadata.version) errors.push(`${relative} contracts dependency is not a workspace link`);
        if (contracts === undefined && relative === 'web/package.json') errors.push('web must consume the shared contracts workspace link');
      }
      for (const relative of ['package.json', 'web/package.json', 'desktop/package.json', 'packages/contracts/package.json']) {
        if (this.manifest(relative).private !== true) errors.push(`${relative} must stay private`);
      }
      if (this.read('.node-version').trim() !== metadata.runtime.node) errors.push('.node-version differs from runtime.node');
      if (!existsSync(join(this.root, metadata.kernel.dependency.slice('file:'.length)))) errors.push('vendored kernel tarball named by metadata is absent');
    } catch (error) {
      errors.push(this.message(error));
    }
  }

  private checkMigration(metadata: ReleaseMetadata, errors: string[]): void {
    const versions: number[] = [];
    for (const name of readdirSync(join(this.root, 'src/apps/server/storage/migrations'))) {
      const match = /^(\d+)_[A-Za-z0-9_-]+\.sql$/u.exec(name);
      if (match !== null) versions.push(Number(match[1]));
    }
    versions.sort((a, b) => a - b);
    const contiguous = versions.length > 0 && versions.every((value, index) => value === index + 1);
    const actualLatest = versions.at(-1) ?? 0;
    if (!contiguous) errors.push(`SQL migration numbering must run 1..N (found ${versions.join(', ') || 'none'})`);
    if (actualLatest !== metadata.migration.latestSchemaVersion) errors.push(`migration.latestSchemaVersion ${metadata.migration.latestSchemaVersion} differs from SQL latest ${actualLatest}`);
    try {
      const desktop = JSON.parse(this.read('desktop/desktop.config.json')) as { update?: { channel?: unknown; allowDowngrade?: unknown } };
      if (desktop.update?.channel !== metadata.update.channel) errors.push('desktop update.channel differs from release metadata');
      if (desktop.update?.allowDowngrade !== false) errors.push('desktop update.allowDowngrade must remain false for forward-only releases');
    } catch (error) {
      errors.push(this.message(error));
    }
  }

  private checkRuntime(metadata: ReleaseMetadata, errors: string[]): void {
    this.checkWorkflowNode(errors, metadata.runtime.node);
    const range = /^>=\s*(\d+)\.(\d+)\.(\d+)$/u.exec(metadata.runtime.enginesNode);
    const node = metadata.runtime.node.split('.').map(Number);
    if (range === null || Number(range[1]) !== node[0] || Number(range[2]) !== node[1] || Number(range[3]) !== node[2]) {
      errors.push('runtime.node must be the exact supported Node floor in runtime.enginesNode');
    }
    if (!metadata.runtime.packageManager.startsWith('npm@')) errors.push('packageManager must use npm');
  }

  private checkWorkflowNode(errors: string[], nodeVersion: string): void {
    const dir = join(this.root, '.github/workflows');
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.yml') && !name.endsWith('.yaml')) continue;
      const body = readFileSync(join(dir, name), 'utf8');
      for (const match of body.matchAll(/node-version:\s*['"]?([^'"\s]+)['"]?/gu)) {
        if (match[1] !== nodeVersion) errors.push(`.github/workflows/${name}: node-version ${match[1] ?? ''} differs from ${nodeVersion}`);
      }
    }
  }

  private checkLock(metadata: ReleaseMetadata, errors: string[], pending: string[]): void {
    try {
      const lock = JSON.parse(this.read('package-lock.json')) as {
        name?: string; version?: string; lockfileVersion?: number; packages?: Record<string, { version?: string; link?: boolean; workspaces?: string[]; dependencies?: Record<string, string> }>;
      };
      if (lock.lockfileVersion !== 3) errors.push('root package-lock.json must use lockfileVersion 3');
      if (lock.name !== '@attestkern/app' || lock.version !== metadata.version) errors.push('root lock header version/name differs from release metadata');
      const root = lock.packages?.[''] ?? {};
      if (root.version !== metadata.version) errors.push('root lock package entry version differs from release metadata');
      if (lock.packages?.['packages/contracts']?.version !== metadata.version) pending.push('root lock workspace version: npm install --package-lock-only --ignore-scripts');
      const workspaces = this.manifest('package.json').workspaces;
      const single = Array.isArray(workspaces) && workspaces.includes('desktop');
      if (!single) {
        pending.push('desktop workspace is still separate: root workspaces must include desktop and package-lock.json must replace desktop/package-lock.json');
      } else {
        if (!Array.isArray(workspaces) || !workspaces.includes('web')) errors.push('root workspaces must include web, packages/contracts, and desktop');
        if (lock.packages?.['desktop']?.version !== metadata.version) errors.push('root lock lacks a matching desktop workspace entry; regenerate with npm install --package-lock-only --ignore-scripts');
        if (lock.packages?.['node_modules/@attestkern/app-desktop']?.link !== true) errors.push('root lock is missing the hoisted desktop workspace link');
        if (existsSync(join(this.root, 'desktop/package-lock.json'))) errors.push('desktop/package-lock.json is a second lock; remove only after valid single-lock npm ci');
        if (root.workspaces === undefined || !root.workspaces.includes('desktop')) errors.push('root lock workspaces must include desktop');
      }
    } catch (error) {
      errors.push(this.message(error));
    }
  }

  private manifest(relative: string): PackageManifest {
    return JSON.parse(this.read(relative)) as PackageManifest;
  }

  private read(relative: string): string {
    return readFileSync(join(this.root, relative), 'utf8');
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private replaceJsonValue(text: string, key: string, value: string, occurrence = 0): string {
    const pattern = new RegExp(`"${key}"\\s*:\\s*"[^"]*"`, 'gu');
    let seen = 0;
    let found = false;
    const output = text.replace(pattern, (matched) => {
      if (seen++ !== occurrence) return matched;
      found = true;
      return matched.replace(/:\s*"[^"]*"$/u, `: ${JSON.stringify(value)}`);
    });
    if (!found) throw new Error(`manifest field ${key} (occurrence ${String(occurrence)}) not found`);
    return output;
  }

  private atomic(relative: string, content: string): void {
    const target = join(this.root, relative);
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${String(process.pid)}.tmp`;
    try {
      writeFileSync(temporary, content, 'utf8');
      renameSync(temporary, target);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
}
