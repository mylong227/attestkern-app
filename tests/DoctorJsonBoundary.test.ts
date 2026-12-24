import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { DoctorRunner } from '../src/apps/cli/DoctorRunner.ts';

const FIXED = '文件不是合法 JSON 对象（数组或标量无效）';

async function isolatedDoctor(
  run: (paths: {
    readonly workspace: string;
    readonly configPath: string;
    readonly manifestPath: string;
  }) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-doctor-json-'));
  const previousHome = process.env['ATTESTKERN_HOME'];
  process.env['ATTESTKERN_HOME'] = join(root, 'home');
  mkdirSync(join(root, 'home', 'plugins'), { recursive: true });
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  try {
    await run({
      workspace,
      configPath: join(workspace, 'attestkern.json'),
      manifestPath: join(workspace, 'attestkern.permissions.json'),
    });
  } finally {
    if (previousHome === undefined) delete process.env['ATTESTKERN_HOME'];
    else process.env['ATTESTKERN_HOME'] = previousHome;
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test('doctor reports one fixed reason for malformed or non-object config and permissions manifests without echoing content', async () => {
  await isolatedDoctor(async ({ workspace, configPath, manifestPath }) => {
    const marker = 'doctor-json-secret-marker';
    const malformed = [
      `plain-json-${marker}`,
      `{"sandbox":"policy","secret":"${marker}"`,
      `{"sandbox":"policy"} ${marker}`,
      `{"sandbox":"${marker}\\q"}`,
      `\ufeff{"sandbox":"policy","secret":"${marker}"}`,
      '',
      '   \n\t',
      'null',
      '[]',
      `["${marker}"]`,
      '7',
      'true',
      `"${marker}"`,
    ];
    for (const raw of malformed) {
      writeFileSync(configPath, raw, 'utf8');
      writeFileSync(manifestPath, raw, 'utf8');
      const report = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath });
      assert.deepEqual(report.config, { exists: true, valid: false, error: FIXED }, raw);
      assert.equal(report.permissionsManifestReadable, false, raw);
      assert.equal(report.issues.includes(`配置文件 JSON 非法: ${configPath} (${FIXED})`), true, raw);
      assert.equal(report.issues.includes(`权限清单 JSON 非法: ${manifestPath} (${FIXED})`), true, raw);
      assert.equal(report.issues.filter((line) => line.startsWith('配置文件 JSON 非法:')).length, 1, raw);
      assert.equal(report.issues.filter((line) => line.startsWith('权限清单 JSON 非法:')).length, 1, raw);
      assert.equal(report.issues.some((line) => line.includes(marker)), false, raw);
      // 只看 JSON 相关诊断：其他环境提示（如 Windows RestrictedToken）不属于解析器泄漏。
      const jsonIssues = report.issues
        .filter((line) => line.startsWith('配置文件 JSON 非法:') || line.startsWith('权限清单 JSON 非法:'))
        .join('\n');
      assert.equal(/Unexpected|position|column|token|escape|SyntaxError/iu.test(jsonIssues), false, raw);
      assert.equal(readFileSync(configPath, 'utf8'), raw, 'doctor does not rewrite the rejected config');
      assert.equal(readFileSync(manifestPath, 'utf8'), raw, 'doctor does not rewrite the rejected manifest');
      if (raw === `plain-json-${marker}`) {
        const originalWrite = process.stdout.write;
        let printed = '';
        process.stdout.write = ((chunk: string | Uint8Array): boolean => {
          printed += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
          return true;
        }) as typeof process.stdout.write;
        try {
          DoctorRunner.printDoctor(report);
        } finally {
          process.stdout.write = originalWrite;
        }
        assert.ok(printed.includes(FIXED));
        assert.equal(printed.includes(marker), false);
        assert.equal(/Unexpected|SyntaxError|at position \d|Bad escaped|is not valid JSON/iu.test(printed), false);
      }
    }
  });
});

test('doctor accepts valid JSON objects, preserves mock probe reporting, and treats an absent manifest as readable', async () => {
  await isolatedDoctor(async ({ workspace, configPath, manifestPath }) => {
    const configRaw = JSON.stringify({
      modelAdapter: 'mock',
      sandbox: 'policy',
      nested: { enabled: true, values: [1, null, 'keep'] },
    });
    const manifestRaw = JSON.stringify({
      rules: [{ action: 'allow', tool: 'fs.read', note: 'keep explicit shape unchecked by doctor JSON gate' }],
    });
    writeFileSync(configPath, configRaw, 'utf8');
    writeFileSync(manifestPath, manifestRaw, 'utf8');
    const valid = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath, probeModel: true });
    assert.deepEqual(valid.config, { exists: true, valid: true });
    assert.equal(valid.permissionsManifestReadable, true);
    assert.equal(valid.issues.some((line) => line.startsWith('配置文件 JSON 非法:')), false);
    assert.equal(valid.issues.some((line) => line.startsWith('权限清单 JSON 非法:')), false);
    assert.equal(valid.modelProbe?.attempted, false);
    assert.equal(valid.modelProbe?.ok, undefined);
    assert.equal(readFileSync(configPath, 'utf8'), configRaw);
    assert.equal(readFileSync(manifestPath, 'utf8'), manifestRaw);

    rmSync(manifestPath);
    const absentManifest = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath });
    assert.deepEqual(absentManifest.config, { exists: true, valid: true });
    assert.equal(absentManifest.permissionsManifestReadable, true);
    assert.equal(absentManifest.issues.some((line) => line.startsWith('权限清单 JSON 非法:')), false);

    const missingConfig = join(workspace, 'missing-config.json');
    const missing = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath: missingConfig });
    assert.deepEqual(missing.config, { exists: false, valid: false });
    assert.equal(missing.permissionsManifestReadable, true);
    assert.equal(missing.issues.some((line) => line.startsWith('未找到 attestkern.json 配置文件')), true);
  });
});

test('doctor model probe uses the fixed decode reason and file read failures keep their original diagnostic', async () => {
  await isolatedDoctor(async ({ workspace, configPath }) => {
    const marker = 'doctor-probe-secret-marker';
    writeFileSync(configPath, `{"modelAdapter":"mock","secret":"${marker}"`, 'utf8');
    const probe = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath, probeModel: true });
    assert.deepEqual(probe.config, { exists: true, valid: false, error: FIXED });
    assert.equal(probe.modelProbe?.attempted, true);
    assert.equal(probe.modelProbe?.ok, false);
    assert.equal(probe.modelProbe?.detail, `探测失败：${FIXED}`);
    assert.equal(probe.issues.some((line) => line.includes(marker)), false);
    assert.equal(/Unexpected|SyntaxError|at position \d|Bad escaped|is not valid JSON/iu.test(JSON.stringify(probe)), false);

    rmSync(configPath);
    mkdirSync(configPath);
    const ioFailure = await DoctorRunner.runDoctor({ workspaceRoot: workspace, configPath });
    assert.equal(ioFailure.config.exists, true);
    assert.equal(ioFailure.config.valid, false);
    assert.ok(ioFailure.config.error !== undefined);
    assert.notEqual(ioFailure.config.error, FIXED);
    assert.equal(
      ioFailure.issues.includes(`配置文件 JSON 非法: ${configPath} (${ioFailure.config.error})`),
      true,
      'I/O failures keep their original reason instead of being reported as JSON syntax errors',
    );
  });
});
