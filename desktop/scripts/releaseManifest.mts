/**
 * 发布产物清单（2026-10-25）：把安装包/解包目录/版本/commit 绑定成一份可校验 JSON。
 *
 * 不伪造代码签名：签名事实由 `SignatureInspector` 从操作系统取（2026-11-29 起），
 * 完整性用 SHA256 + `.sha256` 清单表达。取不到就写 `signed: null`（未知），
 * 不写 `false` 冒充「确认未签名」。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignatureInspector, type SignatureFacts } from './lib/signatureInspector.mts';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const release = join(root, 'release');
/**
 * 产品名单一真源 = electron-builder.yml 的 `productName`（NSIS 产物名由它决定，2026-11-20
 * 配置化集中：manifest 的 product 与安装包文件名不再各自硬编码）。
 * @returns 产品名（解析失败回落 AttestKernel）
 */
function productNameOf(): string {
  try {
    const m = /^productName:\s*['"]?([^'"\r\n]+?)['"]?\s*$/m.exec(
      readFileSync(join(root, 'electron-builder.yml'), 'utf8'),
    );
    return m?.[1]?.trim() ?? 'AttestKernel';
  } catch {
    return 'AttestKernel';
  }
}
// 安装包文件名随版本走（electron-builder NSIS 缺省产物名 `${productName} Setup ${version}.exe`，
// 2026-11-19 盘点轮修：此前写死 0.2.0，版本推进后 manifest 对不上实际产物名）。
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const productName = productNameOf();
const installerName = `${productName} Setup ${pkg.version}.exe`;
const setup = join(release, installerName);
const unpacked = join(release, 'win-unpacked');

/**
 * 递归统计文件数与字节数。
 * @param dir 目录。
 * @returns 统计。
 */
function walk(dir: string): { files: number; bytes: number } {
  const out = { files: 0, bytes: 0 };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = walk(full);
      out.files += child.files;
      out.bytes += child.bytes;
    } else {
      out.files += 1;
      out.bytes += statSync(full).size;
    }
  }
  return out;
}

/**
 * 读取 git HEAD（不 spawn git；受限环境可用）。
 * @returns commit/ref；读取失败为 null。
 */
function gitHead(): { commit: string | null; ref: string | null } | null {
  try {
    const dotGit = join(root, '..', '.git');
    const head = readFileSync(join(dotGit, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return { commit: head, ref: null };
    const ref = head.slice(5);
    const refFile = join(dotGit, ref);
    const commit = existsSync(refFile) ? readFileSync(refFile, 'utf8').trim() : null;
    return { commit, ref };
  } catch {
    return null;
  }
}

if (!existsSync(setup) || !existsSync(unpacked)) {
  process.stderr.write('✗ 缺少安装包或 win-unpacked；先 build/pack/installer\n');
  process.exit(2);
}
const unpackedStats = walk(unpacked);
const hash = createHash('sha256').update(readFileSync(setup)).digest('hex');

/**
 * 取安装包的真实签名事实。
 * @param file 安装包绝对路径。
 * @returns `signed=true` 表示**有签名者**（自签名/链不受信也算签了——链状态看 `signature.status`）；
 *          `null` 表示取不到（平台不支持/采样失败）。
 */
function describeSignature(file: string): { signed: boolean | null; signature: SignatureFacts | null } {
  if (!SignatureInspector.isSupported()) return { signed: null, signature: null };
  try {
    const facts = SignatureInspector.inspect([file], [tmpdir(), join(root, '..', '.tmp')])[0];
    if (facts === undefined) return { signed: null, signature: null };
    return { signed: facts.subject !== null, signature: facts };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`⚠ 签名采样失败，清单记 signed=null：${message}\n`);
    return { signed: null, signature: null };
  }
}

const signatureFacts = describeSignature(setup);
const shaFile = `${setup}.sha256`;
const declared = existsSync(shaFile) ? (readFileSync(shaFile, 'utf8').trim().split(/\s+/u)[0] ?? null) : null;
// 三态：没有旁车清单时是「未知」而不是「不匹配」——不能把缺失说成不一致。
const shaMatches = declared === null ? null : declared.toLowerCase() === hash;
const manifest = {
  product: productName,
  version: pkg.version,
  builtAt: new Date().toISOString(),
  git: gitHead(),
  installer: {
    file: installerName,
    bytes: statSync(setup).size,
    sha256: hash,
    sha256ManifestMatches: shaMatches,
    ...signatureFacts,
    rollbackDir: 'AttestKernel.previous',
  },
  unpacked: {
    bytes: unpackedStats.bytes,
    files: unpackedStats.files,
    locales: ['en-US', 'zh-CN'],
  },
};
const out = join(release, 'RELEASE_MANIFEST.json');
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
const signedLabel =
  signatureFacts.signed === true
    ? `true（发布者=${signatureFacts.signature?.subject ?? '未知'}，链=${signatureFacts.signature?.status ?? '-'}）`
    : signatureFacts.signed === false
      ? 'false（未签名，SmartScreen 会拦首次运行）'
      : 'null（未能采样）';
process.stdout.write(
  `✅ 发布清单：${out}\n` +
    `   version=${pkg.version} installer=${(manifest.installer.bytes / 1024 / 1024).toFixed(1)} MB ` +
    `sha256=${hash.slice(0, 12)}… signed=${signedLabel}\n`,
);
