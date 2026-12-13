/** A user-authorized project check. AI-generated plans cannot change commands. */
export interface DeliveryCheck {
  readonly name: string;
  readonly command: string;
  readonly timeoutMs: number;
}
