/** 对某个发现项的豁免记录（追加式，不改写原报告）。 */
export interface ImpactDismissal {
  readonly reportId: string;
  readonly reportHash: string;
  readonly findingId: string;
  readonly reason: string;
  readonly actorId: string;
  readonly createdAt: string;
}
