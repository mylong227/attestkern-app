/**
 * 签名判定（门禁的「判决」部分，2026-11-29）：把 Authenticode 事实翻成三态结论。
 *
 * 为什么单独抽出来：`verifySignature.mts` 是带副作用的 CLI（读产物、起 PowerShell、写 stdout），
 * 判决逻辑混在里面就只能靠人工验证。这里是无副作用的纯函数——判据可以直接覆盖
 * 「Valid / 自签名但链不受信 / 未签名」三条分支，以及时间戳与发布者两条附加要求。
 *
 * 三态口径：
 *   · `valid`     —— Status=Valid（签名有效且证书链受信）；
 *   · `untrusted` —— Status=UnknownError 但**确实有签名者**：自签名/测试证书、或机器缺中间 CA。
 *                    这类产物不是「没签名」，只是别的机器不认这张证书；
 *   · `unsigned`  —— 没有签名者（Status=NotSigned / None）。
 *
 * 只有 `valid` 能过发布门禁；`untrusted` 在报告模式里明确区分出来，避免把「测试证书签过」
 * 说成「没签」、也避免把它当成「签好了」。
 */
import type { SignatureFacts } from './SignatureInspector.mts';

/** 判定结论的类别。 */
export type SignatureKind = 'valid' | 'untrusted' | 'unsigned';

/** 判定所需的期望（发布要求）。 */
export interface SignatureExpectation {
  /** 是否要求签名（发布门禁）。 */
  readonly requireSigned: boolean;
  /** 期望发布者（子串比对；null = 不比对）。 */
  readonly publisher: string | null;
}

/** 单个文件的判定结果。 */
export interface SignatureVerdict {
  /** 类别。 */
  readonly kind: SignatureKind;
  /** 是否通过（无问题项）。 */
  readonly ok: boolean;
  /** 问题项（人可读；空数组 = 通过）。 */
  readonly problems: readonly string[];
}

/**
 * 签名判定器（纯静态类：输入事实 + 期望，输出结论）。
 */
export class SignatureVerdictPolicy {
  /** 判定里用于「有签名者但链不受信」的 Status 值。 */
  private static readonly UNTRUSTED_STATUS = 'UnknownError';

  private constructor() {}

  /**
   * 判定单个文件。
   * @param facts 签名事实。
   * @param expectation 发布期望。
   * @returns 判定结果。
   */
  public static judge(facts: SignatureFacts, expectation: SignatureExpectation): SignatureVerdict {
    const kind = SignatureVerdictPolicy.classify(facts);
    const problems: string[] = [];
    if (kind === 'unsigned') {
      problems.push(`未签名（Status=${facts.status}）`);
      return Object.freeze({ kind, ok: false, problems: Object.freeze(problems) });
    }
    if (kind === 'untrusted') {
      problems.push(
        `已签名但证书链不受信（发布者=${facts.subject ?? '未知'}）：自签名/测试证书，` +
          `只有装了受信根的机器才判 Valid`,
      );
    }
    if (expectation.requireSigned && !facts.timestamped) {
      problems.push('缺少 RFC3161 时间戳：证书到期后签名直接失效');
    }
    const publisher = expectation.publisher;
    if (publisher !== null && !SignatureVerdictPolicy.matchesPublisher(facts.subject, publisher)) {
      problems.push(`发布者不符：期望含「${publisher}」，实际「${facts.subject ?? '(无)'}」`);
    }
    return Object.freeze({ kind, ok: problems.length === 0, problems: Object.freeze(problems) });
  }

  /**
   * 归类：Valid → valid；有签名者的 UnknownError → untrusted；其余 → unsigned。
   * @param facts 签名事实。
   * @returns 类别。
   */
  public static classify(facts: SignatureFacts): SignatureKind {
    if (facts.status === 'Valid') return 'valid';
    if (facts.status === SignatureVerdictPolicy.UNTRUSTED_STATUS && facts.subject !== null) {
      return 'untrusted';
    }
    return 'unsigned';
  }

  /**
   * 发布者比对：证书 Subject 是完整 DN（`CN=X, O=Y, C=Z`），期望值按子串（忽略大小写）比对。
   * @param subject 证书 Subject。
   * @param expected 期望发布者。
   * @returns 是否匹配。
   */
  public static matchesPublisher(subject: string | null, expected: string): boolean {
    if (subject === null) return false;
    return subject.toLowerCase().includes(expected.toLowerCase());
  }
}
