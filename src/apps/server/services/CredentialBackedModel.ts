import { randomBytes } from 'node:crypto';
import type { ModelOutput, ModelPort, ModelRequest } from '../../../host/kernel/contracts.ts';
import type { SecretProvider } from './security/SecretProvider.ts';
import { AppError } from '../runtime/AppError.ts';
import { ProviderProbe } from './ProviderProbe.ts';

/**
 * A real model adapter whose credential stays in SecretProvider between calls.
 * Each generate/stream resolves a short-lived handle; only that call's adapter
 * sees the plaintext. Configuration persists non-sensitive references.
 */
export class CredentialBackedModel implements ModelPort {
  public static readonly referencePrefix = 'modelcred.';
  private static readonly referencePattern = /^modelcred\.(?:provider|top)\.[a-f0-9]{24}$/u;
  public readonly name: string;

  public constructor(
    private readonly provider: SecretProvider,
    private readonly reference: string,
    private readonly adapter: string,
    private readonly baseUrl: string,
    model: string,
  ) {
    CredentialBackedModel.assertReference(reference);
    if (adapter.length === 0 || baseUrl.length === 0 || model.length === 0) {
      throw AppError.validation('Credential-backed model configuration is invalid');
    }
    this.name = model;
  }

  public static isReference(value: unknown): value is string {
    return typeof value === 'string' && CredentialBackedModel.referencePattern.test(value);
  }

  /** Allocate an opaque non-sensitive reference. */
  public static newReference(scope: 'provider' | 'top'): string {
    return `${CredentialBackedModel.referencePrefix}${scope}.${randomBytes(12).toString('hex')}`;
  }

  private static assertReference(reference: string): void {
    if (!CredentialBackedModel.isReference(reference)) {
      throw AppError.validation('Invalid model credential reference');
    }
  }

  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const handle = await this.provider.issueHandle(this.reference);
    try {
      return await handle.use((secret) =>
        ProviderProbe.buildModelForAdapter(this.adapter, this.baseUrl, secret, this.name).generate(request));
    } finally {
      handle.dispose();
    }
  }

  public async stream(request: ModelRequest, callbacks: Parameters<NonNullable<ModelPort['stream']>>[1]): Promise<ModelOutput> {
    const handle = await this.provider.issueHandle(this.reference);
    try {
      return await handle.use(async (secret) => {
        const adapter = ProviderProbe.buildModelForAdapter(this.adapter, this.baseUrl, secret, this.name);
        if (adapter.stream !== undefined) return adapter.stream(request, callbacks);
        const output = await adapter.generate(request);
        if (output.text !== undefined && output.text.length > 0) callbacks.onText(output.text);
        return output;
      });
    } finally {
      handle.dispose();
    }
  }
}
