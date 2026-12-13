export interface CollaborationPrice {
  model: string;
  input: number;
  output: number;
  version: number;
  source: string;
  effectiveAt: string;
  currency: string;
  capability: 'bounded' | 'unknown';
}
