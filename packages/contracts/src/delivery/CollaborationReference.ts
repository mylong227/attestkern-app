/** Selected committed files are copied as data, without granting filesystem write access. */
export interface CollaborationReference {
  repositoryId: string;
  commit: string;
  files: { path: string; content: string }[];
}
