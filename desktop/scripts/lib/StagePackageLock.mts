import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface StagedManifest {
  workspaces?: unknown;
  devDependencies?: unknown;
  scripts?: unknown;
  allowScripts?: unknown;
  [key: string]: unknown;
}

interface StagedLock {
  packages?: Record<string, { workspaces?: unknown; devDependencies?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** Builds a production-only staged manifest and lock from the root single-lock workspace tree. */
export class StagePackageLock {
  private readonly stageDir: string;

  public constructor(stageDir: string) {
    this.stageDir = stageDir;
  }

  /** Remove workspace/development declarations and hoisted client links before `npm ci --omit=dev`. */
  public write(): void {
    const manifestFile = join(this.stageDir, 'package.json');
    const lockFile = join(this.stageDir, 'package-lock.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as StagedManifest;
    delete manifest.workspaces;
    delete manifest.devDependencies;
    delete manifest.scripts;
    delete manifest.allowScripts;
    const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as StagedLock;
    const packages = lock.packages;
    if (packages === undefined) throw new Error('staged lock has no packages map');
    const root = packages[''];
    if (root === undefined) throw new Error('staged lock has no root entry');
    delete root.workspaces;
    delete root.devDependencies;
    for (const key of ['desktop', 'web', 'node_modules/@attestkern/app-desktop', 'node_modules/@attestkern/app-web']) {
      delete packages[key];
    }
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  }
}
