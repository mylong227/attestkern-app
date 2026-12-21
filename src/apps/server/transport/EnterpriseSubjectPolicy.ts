import { ENV } from '@attestkern/app-contracts';

/** Subject allow-list shared by HTTP and WebSocket admission; empty means any verified subject. */
export class EnterpriseSubjectPolicy {
  public static allowed(sub: string): boolean {
    const raw = (process.env[ENV.enterpriseSubjects] ?? '').trim();
    if (raw === '') return true;
    return raw.split(',').map((item) => item.trim()).filter((item) => item !== '').includes(sub);
  }
}
