/** Release metadata input/output shapes and structural validation (disk I/O stays in the CLI). */
export interface PackageManifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly private?: unknown;
  readonly packageManager?: unknown;
  readonly workspaces?: unknown;
  readonly engines?: Record<string, unknown>;
  readonly dependencies?: Record<string, unknown>;
}

export interface ReleaseMetadata {
  readonly $schema: string;
  readonly schemaVersion: 1;
  readonly version: string;
  readonly kernel: { readonly package: '@attestkern/kernel'; readonly version: string; readonly dependency: string };
  readonly contracts: { readonly package: '@attestkern/app-contracts'; readonly version: string; readonly dependency: string };
  readonly migration: { readonly minimumSupportedSchemaVersion: number; readonly latestSchemaVersion: number };
  readonly update: { readonly channel: 'latest' | 'beta' | 'alpha' };
  readonly runtime: { readonly node: '22.18.0'; readonly enginesNode: '>=22.18.0'; readonly packageManager: string };
}

/** Strict release metadata parser: unknown fields and future schema versions fail instead of silently ignored. */
export class ReleaseMetadataCodec {
  public static parse(text: string, source: string): ReleaseMetadata {
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`${source}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
    }
    return ReleaseMetadataCodec.validate(raw, source);
  }

  public static validate(raw: unknown, source: string): ReleaseMetadata {
    const root = this.record(raw, source, ['$schema', 'schemaVersion', 'version', 'kernel', 'contracts', 'migration', 'update', 'runtime']);
    if (root['schemaVersion'] !== 1) throw new Error(`${source}: only schemaVersion 1 is supported`);
    if (typeof root['$schema'] !== 'string' || root['$schema'] === '') throw new Error(`${source}: $schema must be a non-empty string`);
    const version = this.semver(root['version'], `${source}.version`);
    const kernel = this.record(root['kernel'], `${source}.kernel`, ['package', 'version', 'dependency']);
    const contracts = this.record(root['contracts'], `${source}.contracts`, ['package', 'version', 'dependency']);
    const migration = this.record(root['migration'], `${source}.migration`, ['minimumSupportedSchemaVersion', 'latestSchemaVersion']);
    const update = this.record(root['update'], `${source}.update`, ['channel']);
    const runtime = this.record(root['runtime'], `${source}.runtime`, ['node', 'enginesNode', 'packageManager']);
    const minimum = migration['minimumSupportedSchemaVersion'];
    const latest = migration['latestSchemaVersion'];
    if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(latest) || Number(minimum) < 1 || Number(latest) < Number(minimum)) {
      throw new Error(`${source}: migration range must be positive, non-empty, and ascending`);
    }
    if (kernel['package'] !== '@attestkern/kernel') throw new Error(`${source}: kernel.package must be @attestkern/kernel`);
    if (contracts['package'] !== '@attestkern/app-contracts') throw new Error(`${source}: contracts.package must be @attestkern/app-contracts`);
    if (contracts['version'] !== version) throw new Error(`${source}: contracts.version must equal version`);
    const kernelVersion = this.semver(kernel['version'], `${source}.kernel.version`);
    const dependency = kernel['dependency'];
    if (typeof dependency !== 'string' || dependency !== `file:vendor/attestkern-kernel-${kernelVersion}.tgz`) {
      throw new Error(`${source}: kernel.dependency must name the vendored tarball for kernel.version`);
    }
    if (contracts['dependency'] !== 'file:packages/contracts') throw new Error(`${source}: contracts.dependency must be file:packages/contracts`);
    const channel = update['channel'];
    if (channel !== 'latest' && channel !== 'beta' && channel !== 'alpha') throw new Error(`${source}: unknown update channel ${String(channel)}`);
    const node = runtime['node'];
    const manager = runtime['packageManager'];
    if (typeof node !== 'string' || !/^\d+\.\d+\.\d+$/u.test(node)) throw new Error(`${source}: runtime.node must be an exact version`);
    if (runtime['enginesNode'] !== '>=22.18.0') throw new Error(`${source}: runtime.enginesNode must be the supported Node floor`);
    if (typeof manager !== 'string' || !/^npm@\d+\.\d+\.\d+$/u.test(manager)) throw new Error(`${source}: runtime.packageManager must pin npm`);
    return root as unknown as ReleaseMetadata;
  }

  public static serialize(metadata: ReleaseMetadata): string {
    return `${JSON.stringify(metadata, null, 2)}\n`;
  }

  private static semver(value: unknown, source: string): string {
    if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(value)) {
      throw new Error(`${source} must be a semantic version`);
    }
    return value;
  }

  private static record(raw: unknown, source: string, fields: readonly string[]): Record<string, unknown> {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${source} must be an object`);
    const value = raw as Record<string, unknown>;
    for (const key of Object.keys(value)) if (!fields.includes(key)) throw new Error(`${source}: unknown field ${key}`);
    for (const key of fields) if (!Object.hasOwn(value, key)) throw new Error(`${source}: missing field ${key}`);
    return value;
  }
}
