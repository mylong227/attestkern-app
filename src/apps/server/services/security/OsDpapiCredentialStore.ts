import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError } from '../../runtime/AppError.ts';
import type { OsCredentialStore } from './OsCredentialStore.ts';
import { DpapiCredentialCodec } from './DpapiCredentialCodec.ts';

interface Codec {
  protect(plaintext: string): Promise<string>;
  unprotect(ciphertext: string): Promise<string>;
}

interface SealedDocument {
  readonly version: 1;
  readonly entries: Readonly<Record<string, string>>;
}

/**
 * Windows DPAPI credential store. Only user-bound ciphertext is durable.
 * There is no plaintext cache: clearMemory is a no-op, and every operation
 * reads the encrypted document afresh. Mutations are serialized in-process.
 */
export class OsDpapiCredentialStore implements OsCredentialStore {
  private static readonly NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
  private queue: Promise<void> = Promise.resolve();

  public constructor(
    private readonly file: string,
    private readonly codec: Codec = new DpapiCredentialCodec(),
  ) {
    if (!DpapiCredentialCodec.available() && codec instanceof DpapiCredentialCodec) {
      throw AppError.unavailable('Windows DPAPI credential store is unavailable on this platform');
    }
  }

  /** Whether the user-scoped Windows DPAPI backend is available on this host. */
  public static isAvailable(): boolean {
    return DpapiCredentialCodec.available();
  }

  public async get(name: string): Promise<string | undefined> {
    OsDpapiCredentialStore.validateName(name);
    const sealed = await this.read();
    const ciphertext = sealed.get(name);
    if (ciphertext === undefined) return undefined;
    try {
      return await this.codec.unprotect(ciphertext);
    } catch {
      throw AppError.unavailable('Stored credential could not be decrypted for this Windows user');
    }
  }

  public async set(name: string, value: string): Promise<void> {
    OsDpapiCredentialStore.validateName(name);
    if (value.length === 0 || value.includes('\0')) throw AppError.validation('Invalid credential value');
    let ciphertext: string;
    try {
      ciphertext = await this.codec.protect(value);
    } catch {
      throw AppError.unavailable('Credential could not be protected with Windows DPAPI');
    }
    await this.mutate((entries) => { entries.set(name, ciphertext); });
  }

  public async delete(name: string): Promise<boolean> {
    OsDpapiCredentialStore.validateName(name);
    let removed = false;
    await this.mutate((entries) => { removed = entries.delete(name); });
    return removed;
  }

  public async list(): Promise<readonly string[]> {
    return [...(await this.read()).keys()].sort();
  }

  public clearMemory(): void {
    // No plaintext or ciphertext is retained in this process between calls.
  }

  public async close(): Promise<void> {
    await this.queue;
  }

  /** Validate the name before it can become an object key or file field. */
  public static validateName(name: string): void {
    if (typeof name !== 'string' || !OsDpapiCredentialStore.NAME.test(name)) {
      throw AppError.validation('Invalid credential name');
    }
  }

  private async read(): Promise<ReadonlyMap<string, string>> {
    if (!existsSync(this.file)) return new Map();
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
    } catch {
      throw AppError.unavailable('Credential store document is unreadable');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw AppError.unavailable('Credential store document is invalid');
    }
    const document = parsed as Record<string, unknown>;
    const rawEntries = document['entries'];
    if (document['version'] !== 1 || rawEntries === null || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) {
      throw AppError.unavailable('Credential store document is invalid');
    }
    const entries = new Map<string, string>();
    for (const [name, value] of Object.entries(rawEntries as Record<string, unknown>)) {
      OsDpapiCredentialStore.validateName(name);
      if (typeof value !== 'string' || !/^[a-fA-F0-9]+$/u.test(value) || value.length % 2 !== 0) {
        throw AppError.unavailable('Credential store document is invalid');
      }
      entries.set(name, value);
    }
    return entries;
  }

  private mutate(change: (entries: Map<string, string>) => void): Promise<void> {
    const operation = this.queue.then(async () => {
      const entries = new Map(await this.read());
      change(entries);
      mkdirSync(dirname(this.file), { recursive: true });
      const document: SealedDocument = { version: 1, entries: Object.fromEntries(entries) };
      const temporary = `${this.file}.${String(process.pid)}.${randomBytes(8).toString('hex')}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify(document)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        renameSync(temporary, this.file);
      } catch {
        rmSync(temporary, { force: true });
        throw AppError.unavailable('Credential store could not be saved');
      }
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }
}
