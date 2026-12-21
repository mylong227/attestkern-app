import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Step = {
  readonly id: string;
  readonly timeoutMinutes: number;
  readonly runner?: 'vitest' | undefined;
  readonly config?: string | undefined;
  readonly script?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly requiresBuild?: boolean | undefined;
  readonly requiresDesktopBuild?: boolean | undefined;
  readonly requiresDesktopDependencies?: boolean | undefined;
  readonly formalRelease?: boolean | undefined;
  readonly optInEnv?: string | undefined;
  readonly deferWhenSingleLockPending?: boolean | undefined;
};

type Layer = {
  readonly description: string;
  readonly steps: readonly Step[];
};

export type VerificationCatalog = {
  readonly layers: Readonly<Record<string, Layer>>;
};

/** Reads the one layer catalog, rejects unknown actions, and verifies every referenced local file exists. */
export class VerificationCatalogReader {
  public static readonly layers = ['static', 'fast', 'integration', 'process', 'upgrade', 'soak', 'web', 'desktop-official'] as const;
  public static readonly catalogFile = 'config/verification-layers.json';

  public constructor(private readonly root: string) {}

  public read(): VerificationCatalog {
    const raw = JSON.parse(readFileSync(join(this.root, VerificationCatalogReader.catalogFile), 'utf8')) as {
      schemaVersion?: unknown;
      reader?: unknown;
      layers?: Record<string, unknown>;
    };
    if (raw.schemaVersion !== 1) throw new Error('verification catalog schemaVersion must be 1');
    if (raw.reader !== 'scripts/RunVerificationLayer.ts') throw new Error('verification catalog reader path is not this runner');
    if (raw.layers === undefined) throw new Error('verification catalog has no layers');
    const layers: Record<string, Layer> = {};
    const ids = new Set<string>();
    for (const [name, layerRaw] of Object.entries(raw.layers)) {
      if (!/^[a-z][a-z0-9-]+$/u.test(name) || layerRaw === null || typeof layerRaw !== 'object') throw new Error(`invalid verification layer ${name}`);
      const layer = layerRaw as { description?: unknown; steps?: unknown; [key: string]: unknown };
      if (typeof layer.description !== 'string' || layer.description.length < 10 || !Array.isArray(layer.steps) || layer.steps.length === 0) {
        throw new Error(`invalid verification layer ${name}`);
      }
      const allowed = new Set(['description', 'steps']);
      for (const key of Object.keys(layer)) if (!allowed.has(key)) throw new Error(`verification layer ${name}: unknown property ${key}`);
      const steps = layer.steps.map((stepRaw, index): Step => {
        if (stepRaw === null || typeof stepRaw !== 'object' || Array.isArray(stepRaw)) throw new Error(`${name}[${String(index)}]: step must be an object`);
        const step = stepRaw as Record<string, unknown>;
        if (typeof step['id'] !== 'string' || !/^[a-z][a-z0-9-]+$/u.test(step['id']) || ids.has(step['id'])) throw new Error(`${name}: missing or duplicate step id`);
        ids.add(step['id']);
        const timeout = step['timeoutMinutes'];
        if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0 || timeout > 1560) throw new Error(`${name}/${step['id']}: invalid timeoutMinutes`);
        for (const key of Object.keys(step)) if (!['id', 'timeoutMinutes', 'runner', 'config', 'script', 'env', 'requiresBuild', 'requiresDesktopBuild', 'requiresDesktopDependencies', 'formalRelease', 'optInEnv', 'deferWhenSingleLockPending'].includes(key)) throw new Error(`${name}/${step['id']}: unknown property ${key}`);
        const isTest = step['runner'] !== undefined;
        if (isTest) {
          if (step['runner'] !== 'vitest' || typeof step['config'] !== 'string' || step['script'] !== undefined) throw new Error(`${name}/${step['id']}: invalid Vitest step (needs runner=vitest and config)`);
          if (!/^config\/verification\/[A-Za-z0-9.-]+$/u.test(step['config'])) throw new Error(`${name}/${step['id']}: config must live under config/verification`);
          if (!existsSync(join(this.root, step['config']))) throw new Error(`${name}/${step['id']}: missing Vitest config ${step['config']}`);
        } else {
          if (typeof step['script'] !== 'string' || step['config'] !== undefined || !/^node\s+\S/u.test(step['script'])) throw new Error(`${name}/${step['id']}: invalid script step`);
          const commands = step['script'].split('&&');
          for (const part of commands) {
            const script = /^\s*node\s+(?:--[a-z-]+\s+)*([A-Za-z0-9_./-]+\.(?:ts|mjs))(?:\s+(?:--?[a-z][a-z-]*|[a-z][a-z0-9:-]*|[0-9]+))*\s*$/u.exec(part)?.[1];
            if (script === undefined) throw new Error(`${name}/${step['id']}: unsupported script command`);
            if (!existsSync(join(this.root, script))) throw new Error(`${name}/${step['id']}: missing script ${script}`);
            const positionals = part.trim().split(/\s+/u).slice(2).filter((arg) => /^[a-z][a-z0-9:-]*$/u.test(arg));
            if (positionals.length > 0) {
              const knownBridge = script === 'scripts/desktopTestBridge.mjs' && positionals.length === 1
                && /^(?:build|test|dist:ci)$/u.test(positionals[0] ?? '');
              const knownSoak = script === 'scripts/SoakCycle.ts' && positionals.length === 0;
              if (!knownBridge && !knownSoak) throw new Error(`${name}/${step['id']}: unsupported script argument`);
            }
          }
        }
        if (step['env'] !== undefined) {
          if (step['env'] === null || typeof step['env'] !== 'object' || Array.isArray(step['env'])) throw new Error(`${name}/${step['id']}: env must be an object`);
          for (const [key, value] of Object.entries(step['env'] as Record<string, unknown>)) {
            if (!/^[A-Z][A-Z0-9_]+$/u.test(key) || typeof value !== 'string') throw new Error(`${name}/${step['id']}: invalid env ${key}`);
          }
        }
        for (const key of ['requiresBuild', 'requiresDesktopBuild', 'requiresDesktopDependencies', 'formalRelease', 'deferWhenSingleLockPending'] as const) {
          if (step[key] !== undefined && typeof step[key] !== 'boolean') throw new Error(`${name}/${step['id']}: ${key} must be boolean`);
        }
        if (step['optInEnv'] !== undefined && (typeof step['optInEnv'] !== 'string' || !/^[A-Z][A-Z0-9_]+$/u.test(step['optInEnv']))) throw new Error(`${name}/${step['id']}: invalid optInEnv`);
        return step as unknown as Step;
      });
      layers[name] = { description: layer.description, steps };
    }
    for (const required of VerificationCatalogReader.layers) {
      if (!Object.hasOwn(layers, required)) throw new Error(`verification catalog missing layer ${required}`);
    }
    return { layers };
  }
}
