export interface CollaborationPullRequest {
  id: string;
  orderId: string;
  rootOrderId: string;
  publications: { orderId: string; snapshot: string; head: string; time: string }[];
  repositoryId: string;
  snapshot: string;
  head: string;
  publishedHead?: string;
  branch: string;
  base: string;
  baseCommit: string;
  preview?: { repository: string; diff: string; body: string; checks: { name: string; command: string; status: string }[]; sensitive: string[] };
  number?: number;
  url?: string;
  status: 'preview' | 'publishing' | 'unknown' | 'draft' | 'open' | 'closed' | 'merged' | 'failed';
  checks: 'unknown' | 'pending' | 'passed' | 'failed';
  review: 'unknown' | 'pending' | 'approved' | 'changes_requested';
  error?: string;
  syncedAt?: string;
}
