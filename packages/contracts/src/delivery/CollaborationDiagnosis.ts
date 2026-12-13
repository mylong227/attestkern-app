export interface CollaborationDiagnosis {
  fingerprint: string;
  time: string;
  category: 'code' | 'check' | 'environment' | 'permission' | 'service' | 'requirement' | 'unknown';
  hypothesis: string;
  observation: string;
  files: string[];
  verification: string;
}
