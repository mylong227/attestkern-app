export interface DeliveryFinding {
  readonly id: string;
  readonly revision: string;
  readonly severity: 'P0' | 'P1' | 'P2' | 'P3';
  readonly path: string;
  readonly line: number;
  readonly message: string;
  readonly evidence: string;
  status: 'open' | 'fixed' | 'dismissed' | 'accepted';
  resolution?: string;
}
