/** Validation failure at the collaboration boundary; carries only field names, never values/secrets. */
export class CollaborationCommandValidationError extends Error {
  public constructor(public readonly path: string, public readonly issue: string) {
    super(`Invalid collaboration command at ${path}: ${issue}`);
    this.name = 'CollaborationCommandValidationError';
  }
}
