/**
 * W11 发布供应链的行为判据（纯内存 + 临时文件；不调用 PowerShell/真实证书）：
 * - SPDX-like SBOM 从 lockfile 生成包与依赖关系，缺失许可证写 NOASSERTION；
 * - 制品摘要逐文件 SHA-256 绑定，缺失/重复路径 fail-closed；
 * - 签名门禁不可绕过：缺签名事实、unsigned、untrusted（自签名链）、无时间戳、
 *   发布者不符、路径不匹配、来源信息缺失都失败且不输出 evidence；
 * - 全部满足时输出可追溯证据（含 SBOM 摘要、来源信息与签名事实）。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { ArtifactDigestManifest } from '../desktop/scripts/lib/ArtifactDigestManifest.mts';
import { SbomDocument } from '../desktop/scripts/lib/SbomDocument.mts';
import type { SignatureFacts } from '../desktop/scripts/lib/SignatureInspector.mts';
import { SupplyChainReleaseGate } from '../desktop/scripts/lib/SupplyChainReleaseGate.mts';
import { rmRfSync } from './helpers/RmRfSync.ts';

const LOCK = JSON.stringify({
  name: 'attestkern-app',
  version: '1.2.3',
  lockfileVersion: 3,
  packages: {
    '': {
      name: 'attestkern-app',
      version: '1.2.3',
      license: 'Apache-2.0',
      dependencies: { alpha: '^1.0.0' },
    },
    'node_modules/alpha': {
      version: '1.0.1',
      license: 'MIT',
      dependencies: { beta: '^2.0.0' },
    },
    'node_modules/beta': { version: '2.0.0' },
    'node_modules/alpha/node_modules/beta': { version: '2.1.0', license: 'ISC' },
  },
});

/** 生成一个“有效且带时间戳”的签名事实；测试可按需覆盖字段。 */
function factsOf(path: string, overrides: Partial<SignatureFacts> = {}): SignatureFacts {
  return {
    path,
    status: 'Valid',
    statusMessage: 'Signature verified.',
    signatureType: 'Authenticode',
    subject: 'CN=AttestKernel Release, O=AttestKernel',
    issuer: 'CN=Trusted CA',
    thumbprint: 'AABBCC',
    timestamped: true,
    notAfter: '2027-12-31T00:00:00Z',
    ...overrides,
  };
}

/** 建临时制品目录，并在回调后清理。 */
function withArtifacts(run: (dir: string, files: readonly string[]) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-w11-supply-'));
  try {
    const files = [join(dir, 'installer.exe'), join(dir, 'app.asar')];
    writeFileSync(files[0]!, 'installer-bytes');
    writeFileSync(files[1]!, 'asar-bytes');
    run(dir, files);
  } finally {
    rmRfSync(dir);
  }
}

const PROVENANCE = {
  builder: 'ci/windows-2025',
  sourceCommit: 'abc123def456',
  channel: 'stable',
  compatibleVersion: '>=1.2.0 <2.0.0',
};

const GENERATED_AT = '2026-12-18T00:00:00.000Z';

test('W11 发布：SBOM 从 lockfile 生成包、依赖关系与缺失许可证占位', () => {
  const sbom = SbomDocument.fromLockfile(LOCK, { createdAt: GENERATED_AT });
  const data = sbom.toJSON();
  assert.equal(data.spdxVersion, 'SPDX-2.3');
  assert.equal(data.dataLicense, 'CC0-1.0');
  assert.equal(data.SPDXID, 'SPDXRef-DOCUMENT');
  assert.equal(data.name, 'attestkern-app@1.2.3');
  assert.equal(data.creationInfo.created, GENERATED_AT);
  assert.equal(sbom.packageCount, 4);
  assert.equal(data.packages.length, 4);
  const root = data.packages.find((entry) => entry.name === 'attestkern-app');
  assert.ok(root !== undefined);
  assert.equal(root.SPDXID, 'SPDXRef-Package-root');
  assert.equal(root.licenseDeclared, 'Apache-2.0');
  const beta = data.packages.find((entry) => entry.name === 'beta' && entry.versionInfo === '2.0.0');
  assert.ok(beta !== undefined);
  // 缺少 license 字段时不猜许可证。
  assert.equal(beta.licenseDeclared, 'NOASSERTION');
  const nestedBeta = data.packages.find(
    (entry) => entry.name === 'beta' && entry.versionInfo === '2.1.0',
  );
  assert.ok(nestedBeta !== undefined);
  assert.equal(nestedBeta.licenseDeclared, 'ISC');
  // 每个包 ID 唯一；关系引用都指向已存在的 ID。
  const ids = new Set(data.packages.map((entry) => entry.SPDXID));
  assert.equal(ids.size, data.packages.length);
  for (const relationship of data.relationships) {
    assert.ok(ids.has(relationship.spdxElementId) || relationship.spdxElementId === 'SPDXRef-DOCUMENT', relationship.spdxElementId);
    assert.ok(ids.has(relationship.relatedSpdxElement), relationship.relatedSpdxElement);
  }
  assert.ok(
    data.relationships.some(
      (entry) =>
        entry.spdxElementId === 'SPDXRef-DOCUMENT' &&
        entry.relationshipType === 'DESCRIBES' &&
        entry.relatedSpdxElement === 'SPDXRef-Package-root',
    ),
  );
  // root -> alpha；alpha -> 自己的嵌套 beta 2.1.0（最近作用域优先）。
  assert.ok(
    data.relationships.some(
      (entry) =>
        entry.spdxElementId === 'SPDXRef-Package-root' &&
        entry.relatedSpdxElement === 'SPDXRef-Package-0',
    ),
  );
  assert.ok(
    data.relationships.some(
      (entry) =>
        entry.spdxElementId === 'SPDXRef-Package-0' &&
        entry.relatedSpdxElement === nestedBeta.SPDXID,
    ),
  );
  assert.equal(sbom.findPackage('alpha')?.versionInfo, '1.0.1');
  const parsed = JSON.parse(sbom.toJsonText()) as { packages: unknown[] };
  assert.equal(parsed.packages.length, 4);
});

test('W11 发布：SBOM 拒绝坏 JSON 与缺少 packages 的旧/异形锁文件', () => {
  assert.throws(() => SbomDocument.fromLockfile('{'), /not valid JSON/u);
  assert.throws(() => SbomDocument.fromLockfile('[]'), /root must be an object/u);
  assert.throws(() => SbomDocument.fromLockfile('{"name":"x"}'), /packages object/u);
  assert.throws(() => SbomDocument.fromLockfile('{"packages":[]}'), /packages object/u);
});

test('W11 发布：制品摘要清单逐文件 SHA-256，缺文件/重复路径/空清单失败', () => {
  withArtifacts((dir, files) => {
    const manifest = ArtifactDigestManifest.fromFiles([...files], { generatedAt: GENERATED_AT });
    const data = manifest.toJSON();
    assert.equal(data.schema, 'attestkern.artifact-digests/v1');
    assert.equal(data.generatedAt, GENERATED_AT);
    assert.equal(data.artifacts.length, 2);
    const installer = manifest.entryFor(files[0]!);
    assert.ok(installer !== undefined);
    assert.equal(installer.file, 'installer.exe');
    assert.equal(installer.bytes, 'installer-bytes'.length);
    assert.equal(installer.algorithm, 'sha256');
    assert.equal(
      installer.digest,
      createHash('sha256').update('installer-bytes').digest('hex'),
    );
    assert.equal(manifest.entryFor(files[1]!)?.file, 'app.asar');
    assert.throws(() => ArtifactDigestManifest.fromFiles([]), /at least one artifact/u);
    assert.throws(
      () => ArtifactDigestManifest.fromFiles([files[0]!, files[0]!]),
      /Duplicate artifact path/u,
    );
    assert.throws(
      () => ArtifactDigestManifest.fromFiles([join(dir, 'absent.exe')]),
      /Cannot hash missing/u,
    );
  });
});

test('W11 发布：签名硬门禁拒绝缺签名/unsigned/untrusted/无时间戳/发布者不符/路径不符', () => {
  withArtifacts((_dir, files) => {
    const sbom = SbomDocument.fromLockfile(LOCK, { createdAt: GENERATED_AT });
    const validFacts = (path: string, overrides: Partial<SignatureFacts> = {}): SignatureFacts =>
      factsOf(path, overrides);
    const base = {
      artifacts: [
        { path: files[0]!, facts: validFacts(files[0]!) },
        { path: files[1]!, facts: validFacts(files[1]!) },
      ],
      publisher: 'AttestKernel',
      sbom,
      provenance: PROVENANCE,
      generatedAt: GENERATED_AT,
    };
    // 基准：全部满足才通过。
    const pass = SupplyChainReleaseGate.evaluate(base);
    assert.equal(pass.ok, true, pass.problems.join('; '));
    assert.equal(pass.problems.length, 0);
    assert.ok(pass.evidence !== undefined);

    // 缺少任一制品的签名事实。
    const missingFacts = SupplyChainReleaseGate.evaluate({
      ...base,
      artifacts: [
        { path: files[0]!, facts: validFacts(files[0]!) },
        { path: files[1]!, facts: undefined },
      ],
    });
    assert.equal(missingFacts.ok, false);
    assert.equal(missingFacts.evidence, undefined);
    assert.ok(missingFacts.problems.some((problem) => problem.includes('missing signature facts')));

    // unsigned。
    const unsigned = SupplyChainReleaseGate.evaluate({
      ...base,
      artifacts: base.artifacts.map((artifact) => ({
        ...artifact,
        facts: validFacts(artifact.path, {
          status: 'NotSigned',
          statusMessage: 'unsigned',
          subject: null,
          thumbprint: null,
          timestamped: false,
        }),
      })),
    });
    assert.equal(unsigned.ok, false);
    assert.equal(unsigned.evidence, undefined);
    assert.equal(unsigned.problems.length >= 2, true);

    // 自签名/证书链不受信（facts 有签名者但 status=UnknownError）。
    const untrusted = SupplyChainReleaseGate.evaluate({
      ...base,
      artifacts: base.artifacts.map((artifact) => ({
        ...artifact,
        facts: validFacts(artifact.path, { status: 'UnknownError' }),
      })),
    });
    assert.equal(untrusted.ok, false);
    assert.equal(untrusted.evidence, undefined);
    assert.ok(untrusted.problems.some((problem) => problem.includes('证书链不受信')));

    // 无 RFC3161 时间戳。
    const noTimestamp = SupplyChainReleaseGate.evaluate({
      ...base,
      artifacts: base.artifacts.map((artifact) => ({
        ...artifact,
        facts: validFacts(artifact.path, { timestamped: false }),
      })),
    });
    assert.equal(noTimestamp.ok, false);
    assert.equal(noTimestamp.evidence, undefined);
    assert.ok(noTimestamp.problems.some((problem) => problem.includes('时间戳')));

    // 发布者不符。
    const wrongPublisher = SupplyChainReleaseGate.evaluate({ ...base, publisher: 'Other Corp' });
    assert.equal(wrongPublisher.ok, false);
    assert.equal(wrongPublisher.evidence, undefined);
    assert.ok(wrongPublisher.problems.some((problem) => problem.includes('发布者不符')));

    // 空发布者不可作为“不比对”绕过。
    const emptyPublisher = SupplyChainReleaseGate.evaluate({ ...base, publisher: '   ' });
    assert.equal(emptyPublisher.ok, false);
    assert.equal(emptyPublisher.evidence, undefined);

    // 签名事实路径与制品不一致（防止拿别人的签名事实顶替）。
    const wrongPath = SupplyChainReleaseGate.evaluate({
      ...base,
      artifacts: [
        { path: files[0]!, facts: validFacts(files[1]!) },
        { path: files[1]!, facts: validFacts(files[1]!) },
      ],
    });
    assert.equal(wrongPath.ok, false);
    assert.ok(wrongPath.problems.some((problem) => problem.includes('path mismatch')));

    // 来源信息缺失（空字段）fail-closed。
    const missingProvenance = SupplyChainReleaseGate.evaluate({
      ...base,
      provenance: { ...PROVENANCE, sourceCommit: '' },
    });
    assert.equal(missingProvenance.ok, false);
    assert.ok(missingProvenance.problems.some((problem) => problem.includes('sourceCommit')));

    // 空制品列表不产出证据。
    const empty = SupplyChainReleaseGate.evaluate({ ...base, artifacts: [] });
    assert.equal(empty.ok, false);
    assert.equal(empty.evidence, undefined);

    // 失败结果不能序列化成“通过证据”。
    assert.throws(
      () => SupplyChainReleaseGate.serializeEvidence(missingFacts),
      /Supply-chain gate failed/u,
    );
  });
});

test('W11 发布：通过后证据绑定摘要、SBOM 摘要、来源信息与硬门禁标记', () => {
  withArtifacts((_dir, files) => {
    const sbom = SbomDocument.fromLockfile(LOCK, { createdAt: GENERATED_AT });
    const result = SupplyChainReleaseGate.evaluate({
      artifacts: [
        { path: files[0]!, facts: factsOf(files[0]!) },
        { path: files[1]!, facts: factsOf(files[1]!) },
      ],
      publisher: 'AttestKernel',
      sbom,
      provenance: PROVENANCE,
      generatedAt: GENERATED_AT,
    });
    assert.equal(result.ok, true, result.problems.join('; '));
    const evidence = result.evidence;
    assert.ok(evidence !== undefined);
    assert.equal(evidence.schema, 'attestkern.release-supply-chain/v1');
    assert.equal(evidence.generatedAt, GENERATED_AT);
    assert.deepEqual(evidence.provenance, PROVENANCE);
    assert.equal(evidence.gate.required, true);
    assert.equal(evidence.gate.signatureKind, 'valid');
    assert.equal(evidence.gate.publisher, 'AttestKernel');
    assert.equal(evidence.gate.timestampRequired, true);
    assert.equal(evidence.artifacts.length, 2);
    const first = evidence.artifacts[0]!;
    assert.equal(first.sha256, createHash('sha256').update('installer-bytes').digest('hex'));
    assert.equal(first.bytes, 'installer-bytes'.length);
    assert.equal(first.signature.kind, 'valid');
    assert.equal(first.signature.status, 'Valid');
    assert.equal(first.signature.timestamped, true);
    assert.equal(first.signature.subject, 'CN=AttestKernel Release, O=AttestKernel');
    assert.equal(first.signature.thumbprint, 'AABBCC');
    // SBOM 完整嵌入，且摘要与嵌入文档的规范序列化一致。
    assert.equal(evidence.sbom.digestAlgorithm, 'sha256');
    const sbomText = `${JSON.stringify(evidence.sbom.document, null, 2)}\n`;
    assert.equal(
      evidence.sbom.digest,
      createHash('sha256').update(sbomText, 'utf8').digest('hex'),
    );
    assert.equal(evidence.sbom.document.packages.length, 4);
    // 序列化证据可往返解析，且不再包含门禁之外的 mutable 状态。
    const text = SupplyChainReleaseGate.serializeEvidence(result);
    const roundtrip = JSON.parse(text) as { schema: string; gate: { required: boolean } };
    assert.equal(roundtrip.schema, 'attestkern.release-supply-chain/v1');
    assert.equal(roundtrip.gate.required, true);
  });
});

test('W11 发布：制品缺失时签名事实再“有效”也不通过', () => {
  withArtifacts((_dir, files) => {
    const sbom = SbomDocument.fromLockfile(LOCK, { createdAt: GENERATED_AT });
    const missingPath = `${files[0]!}.gone`;
    const result = SupplyChainReleaseGate.evaluate({
      artifacts: [
        { path: files[0]!, facts: factsOf(files[0]!) },
        { path: missingPath, facts: factsOf(missingPath) },
      ],
      publisher: 'AttestKernel',
      sbom,
      provenance: PROVENANCE,
    });
    assert.equal(result.ok, false);
    assert.equal(result.evidence, undefined);
    assert.ok(result.problems.some((problem) => problem.includes('Cannot hash missing')));
  });
});
