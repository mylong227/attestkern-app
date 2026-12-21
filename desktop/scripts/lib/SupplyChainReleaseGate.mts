/**
 * W11 发布供应链门禁：SBOM + 制品摘要 + 既有 Authenticode 判定 + 来源信息。
 *
 * 硬约束：
 * - 签名是发布硬门禁：逐制品调用既有 `SignatureVerdictPolicy.judge`，并固定
 *   `requireSigned: true` 且要求匹配发布者；没有绕过选项；
 * - 任何制品缺少签名事实、签名为 untrusted/unsigned、未带时间戳、发布者不符、
 *   文件不可哈希或事实路径与制品不一致，整体失败且不产出“通过”证据；
 * - 失败时只返回结构化的 problems，不返回可被误当作发布凭据的 evidence。
 */
import { createHash } from 'node:crypto';
import { ArtifactDigestManifest } from './ArtifactDigestManifest.mts';
import type { SignatureFacts } from './SignatureInspector.mts';
import {
  SignatureVerdictPolicy,
  type SignatureKind,
} from './SignatureVerdict.mts';
import type { SbomDocument, SbomDocumentData } from './SbomDocument.mts';

/** 来源证明字段（构建与通道元数据；缺失时门禁失败，不伪造默认值）。 */
export interface SupplyChainProvenanceInput {
  readonly builder: string;
  readonly sourceCommit: string;
  readonly channel: string;
  readonly compatibleVersion: string;
}

/** 单制品输入。 */
export interface SupplyChainArtifactInput {
  /** 制品绝对/工作路径（与签名事实的 path 必须逐字一致）。 */
  readonly path: string;
  /** 由既有 SignatureInspector 取得的真实签名事实；缺失即失败。 */
  readonly facts: SignatureFacts | undefined;
}

/** 门禁输入。 */
export interface SupplyChainGateInput {
  readonly artifacts: readonly SupplyChainArtifactInput[];
  /** 发布者期望（必须非空；与既有签名判定的 publisher 参数同义）。 */
  readonly publisher: string;
  /** 已生成的 SBOM。 */
  readonly sbom: SbomDocument;
  /** 构建/通道/兼容版本来源信息。 */
  readonly provenance: SupplyChainProvenanceInput;
  /** 生成时间（ISO）；缺省当前时间。 */
  readonly generatedAt?: string | undefined;
}

/** 单个制品的发布证据。 */
export interface SupplyChainArtifactEvidence {
  readonly file: string;
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly signature: {
    readonly kind: SignatureKind;
    readonly status: string;
    readonly subject: string | null;
    readonly issuer: string | null;
    readonly thumbprint: string | null;
    readonly timestamped: boolean;
    readonly notAfter: string | null;
  };
}

/** 通过门禁后生成的完整证据包。 */
export interface SupplyChainEvidence {
  readonly schema: 'attestkern.release-supply-chain/v1';
  readonly generatedAt: string;
  readonly provenance: {
    readonly builder: string;
    readonly sourceCommit: string;
    readonly channel: string;
    readonly compatibleVersion: string;
  };
  readonly artifacts: readonly SupplyChainArtifactEvidence[];
  readonly sbom: { readonly digestAlgorithm: 'sha256'; readonly digest: string; readonly document: SbomDocumentData };
  readonly gate: {
    readonly required: true;
    readonly publisher: string;
    readonly signatureKind: 'valid';
    readonly timestampRequired: true;
  };
}

/** 门禁结果：失败时 problems 非空且无 evidence。 */
export interface SupplyChainGateResult {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly evidence?: SupplyChainEvidence | undefined;
}

/** 发布供应链门禁（静态纯逻辑 + 文件哈希）。 */
export class SupplyChainReleaseGate {
  private constructor() {}

  /**
   * 评估发布证据。签名要求不可配置关闭（硬门禁）。
   * @param input 制品/签名事实/发布者/SBOM/来源信息。
   * @returns 通过时的证据包，或失败时的 problems。
   */
  public static evaluate(input: SupplyChainGateInput): SupplyChainGateResult {
    const problems: string[] = [];
    const publisher = typeof input.publisher === 'string' ? input.publisher.trim() : '';
    if (publisher === '') problems.push('publisher is required for the signing gate');
    if (input.artifacts.length === 0) problems.push('at least one artifact is required');
    const provenance = input.provenance;
    for (const field of ['builder', 'sourceCommit', 'channel', 'compatibleVersion'] as const) {
      if (typeof provenance[field] !== 'string' || provenance[field].trim() === '') {
        problems.push(`provenance.${field} is required`);
      }
    }
    const generatedAt = input.generatedAt ?? new Date().toISOString();
    let digestManifest: ArtifactDigestManifest | undefined;
    try {
      digestManifest = ArtifactDigestManifest.fromFiles(
        input.artifacts.map((artifact) => artifact.path),
        { generatedAt },
      );
    } catch (error) {
      problems.push(error instanceof Error ? error.message : 'cannot hash release artifacts');
    }
    const artifactEvidence: SupplyChainArtifactEvidence[] = [];
    for (const artifact of input.artifacts) {
      const digest = digestManifest?.entryFor(artifact.path);
      if (digest === undefined) continue;
      const facts = artifact.facts;
      if (facts === undefined) {
        problems.push(`missing signature facts: ${artifact.path}`);
        continue;
      }
      if (facts.path !== artifact.path) {
        problems.push(`signature facts path mismatch: ${facts.path} != ${artifact.path}`);
        continue;
      }
      // 硬门禁：requireSigned 恒为 true，不允许调用方关闭。
      const verdict = SignatureVerdictPolicy.judge(facts, {
        requireSigned: true,
        publisher: publisher === '' ? null : publisher,
      });
      if (verdict.kind !== 'valid' || !verdict.ok) {
        for (const problem of verdict.problems) {
          problems.push(`${artifact.path}: ${problem}`);
        }
        if (verdict.problems.length === 0) {
          problems.push(`${artifact.path}: signature is not valid`);
        }
        continue;
      }
      artifactEvidence.push({
        file: digest.file,
        path: digest.path,
        bytes: digest.bytes,
        sha256: digest.digest,
        signature: {
          kind: verdict.kind,
          status: facts.status,
          subject: facts.subject,
          issuer: facts.issuer,
          thumbprint: facts.thumbprint,
          timestamped: facts.timestamped,
          notAfter: facts.notAfter,
        },
      });
    }
    if (problems.length > 0) {
      return Object.freeze({ ok: false, problems: Object.freeze(problems) });
    }
    const sbomData = input.sbom.toJSON();
    const sbomText = `${JSON.stringify(sbomData, null, 2)}\n`;
    const sbomDigest = createHash('sha256').update(sbomText, 'utf8').digest('hex');
    const evidence: SupplyChainEvidence = {
      schema: 'attestkern.release-supply-chain/v1',
      generatedAt,
      provenance: {
        builder: provenance.builder.trim(),
        sourceCommit: provenance.sourceCommit.trim(),
        channel: provenance.channel.trim(),
        compatibleVersion: provenance.compatibleVersion.trim(),
      },
      artifacts: artifactEvidence,
      sbom: {
        digestAlgorithm: 'sha256',
        digest: sbomDigest,
        document: sbomData,
      },
      gate: {
        required: true,
        publisher,
        signatureKind: 'valid',
        timestampRequired: true,
      },
    };
    return Object.freeze({
      ok: true,
      problems: Object.freeze([]),
      evidence: Object.freeze(evidence),
    });
  }

  /**
   * 输出证据 JSON 文本；门禁未通过时抛错（禁止写出看似通过的证据）。
   * @param result evaluate 的结果。
   * @returns JSON 字符串（尾随换行）。
   */
  public static serializeEvidence(result: SupplyChainGateResult): string {
    if (!result.ok || result.evidence === undefined) {
      throw new Error(
        `Supply-chain gate failed; refusing to emit evidence: ${result.problems.join('; ')}`,
      );
    }
    return `${JSON.stringify(result.evidence, null, 2)}\n`;
  }
}
