import { ORDER_STATUS } from '@attestkern/app-contracts';
import { createHash } from 'node:crypto';
import type { CollaborationOrder } from '../../../../types/delivery/CollaborationOrder.ts';
import { DIGEST_ALGORITHM, DIGEST_ENCODING } from '../DigestAlgorithm.ts';
import { AppError } from '../../runtime/AppError.ts';
import { CollaborationCommandValidator } from '../../../../../packages/contracts/src/collaboration/CollaborationCommandValidator.ts';
import { CollaborationCommandValidationError } from '../../../../../packages/contracts/src/collaboration/CollaborationCommandValidationError.ts';

/** Validation at the new protocol and durable-state boundaries. */
export class CollaborationInput {
  private constructor() {}
  /** Strict discriminated-union validation for the legacy aggregate method. */
  public static command(value: unknown): Record<string, unknown> {
    try { return CollaborationCommandValidator.legacy(value) as unknown as Record<string, unknown>; }
    catch (error) {
      if (error instanceof CollaborationCommandValidationError) throw AppError.validation(error.message);
      throw error;
    }
  }
  /** Strict discriminated-union validation for a scoped collaboration method. */
  public static scoped(method: string, value: unknown): Record<string, unknown> {
    try { return CollaborationCommandValidator.scoped(method, value) as unknown as Record<string, unknown>; }
    catch (error) {
      if (error instanceof CollaborationCommandValidationError) throw AppError.validation(error.message);
      throw error;
    }
  }
  public static record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw AppError.validation('Expected an object');
    return value as Record<string, unknown>;
  }
  /**
   * Parse untrusted JSON text and require a top-level object. Syntax failures are
   * bounded validation errors: raw parser output and the supplied payload stay out
   * of callers, logs and protocol responses.
   */
  public static jsonObject(raw: string, label: string): Record<string, unknown> {
    const parsed = this.parseJson(raw);
    if (!parsed.ok) throw AppError.validation('Invalid ' + label);
    return this.record(parsed.value);
  }
  /**
   * Decode an upstream JSON value without propagating parser text. The caller
   * decides whether the value has the expected shape. The response may belong
   * to an upstream mutation, so the failure effect remains conservatively possible.
   */
  public static jsonValue(raw: string, label: string): unknown {
    const parsed = this.parseJson(raw);
    if (!parsed.ok) throw AppError.internal('Invalid ' + label);
    return parsed.value;
  }
  /**
   * Model outputs are untrusted text. Syntax failures become a fixed
   * effect-free hand-off error; the raw output never reaches the caller.
   */
  public static modelJson(raw: string): unknown {
    const parsed = this.parseJson(raw);
    if (!parsed.ok) throw AppError.internal('Invalid model JSON; hand off for analysis', 'none');
    return parsed.value;
  }
  private static parseJson(raw: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return { ok: false };
    }
    return { ok: true, value: parsed };
  }
  public static text(value: unknown, label: string, max = 16000): string {
    if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw AppError.validation('Invalid ' + label);
    return value.trim();
  }
  public static strings(value: unknown, label: string, max = 50): string[] {
    if (!Array.isArray(value) || value.length > max) throw AppError.validation('Invalid ' + label);
    return value.map((item) => this.text(item, label, 4000));
  }
  public static integer(value: unknown, label: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) throw AppError.validation('Invalid ' + label);
    return value;
  }
  public static hash(value: unknown): string { return createHash(DIGEST_ALGORITHM.sha256).update(JSON.stringify(value)).digest(DIGEST_ENCODING.hex); }
  public static snapshot(order: CollaborationOrder): string { return this.hash([order.id, order.goal, order.acceptance, order.tasks.map((item) => [item.id, this.hash([item.repositoryId, item.prompt, item.acceptance, item.dependencies]), item.contract]), order.references, order.baseCandidates, order.repositories.map((item) => [item.id, item.target, item.checks]), order.jointChecks, order.candidates.map((item) => [item.repositoryId, item.commit])]); }
  public static mutable(status: string): void { if (status === ORDER_STATUS.accepted || status === ORDER_STATUS.archived) throw AppError.conflict('Accepted or archived delivery is immutable'); }
}
