import type { PullRequestCheckStatus, PullRequestReviewStatus, PullRequestStatus } from '../Statuses.ts';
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
  status: PullRequestStatus;
  checks: PullRequestCheckStatus;
  review: PullRequestReviewStatus;
  error?: string;
  syncedAt?: string;
}
