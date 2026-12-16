import { IMPACT_CATEGORY, IMPACT_FILE_CHANGE } from '@attestkern/app-contracts';
import type { ImpactCategory, ImpactFileChange } from '@attestkern/app-contracts';

/**
 * 路径 → 影响分类与敏感路径判定的**单源规则**（纯函数，无 I/O）。
 *
 * 先具体后兜底：契约 → API → 桌面 → Web → 服务端 → 测试 → 文档 → 配置 → 其它。
 * 敏感路径额外判定（.env*、credential/secret/private key 等），只返回布尔，不读内容。
 */
export class ImpactClassifier {
  private static readonly CONTRACT_FILES: readonly string[] = [
    'packages/contracts/src/RpcMethods.ts',
    'packages/contracts/src/RpcParams.ts',
    'packages/contracts/src/RpcParamsOf.ts',
    'packages/contracts/src/ConfigEnums.ts',
    'packages/contracts/src/Vocabulary.ts',
    'packages/contracts/src/Statuses.ts',
    'packages/contracts/src/NotifyEvents.ts',
    'packages/contracts/src/Protocol.ts',
    'packages/contracts/src/EnvKeys.ts',
    'packages/contracts/src/rpc-manifest.json',
  ];

  private static readonly API_PREFIXES: readonly string[] = [
    'src/apps/server/modules/',
    'src/apps/server/transport/',
    'src/apps/server/core/ServerModule.ts',
  ];

  private static readonly CONFIG_NAMES: ReadonlySet<string> = new Set([
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'tsconfig.json',
    'tsconfig.tests.json',
    'vite.config.ts',
    'vitest.config.ts',
    'packages/contracts/src/config/app.json',
  ]);

  private static readonly SENSITIVE =
    /(?:^|\/)(?:\.env(?:\.|$)|credentials?(?:\.|\/|$)|secrets?(?:\.|\/|$)|private[_-]?key(?:\.|\/|$)|[^/]+\.(?:pem|key|p12|pfx))|(?:credential|secret|private[_-]?key)[^/]*(?:\.|\/|$)/iu;

  private static normalize(path: string): string {
    return path.replaceAll('\\', '/').replace(/^\.\//u, '');
  }

  /** 把 `git diff --name-status` 的状态字母映射为变更类型。 */
  public static changeOf(status: string): ImpactFileChange {
    const letter = status.trim().charAt(0).toUpperCase();
    if (letter === 'A') return IMPACT_FILE_CHANGE.added;
    if (letter === 'D') return IMPACT_FILE_CHANGE.deleted;
    if (letter === 'R') return IMPACT_FILE_CHANGE.renamed;
    return IMPACT_FILE_CHANGE.modified;
  }

  /** 判定路径所属功能域分类。 */
  public static categoryOf(input: string): ImpactCategory {
    const path = this.normalize(input);
    if (path.startsWith('packages/contracts/')) return IMPACT_CATEGORY.contract;
    if (this.API_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix))) return IMPACT_CATEGORY.api;
    if (path.startsWith('desktop/')) return IMPACT_CATEGORY.desktop;
    if ((path.startsWith('web/src/') || path.startsWith('web/')) && !path.startsWith('web/test/')) return IMPACT_CATEGORY.web;
    if (path.startsWith('src/')) return IMPACT_CATEGORY.server;
    if (this.isTestPath(path)) return IMPACT_CATEGORY.test;
    if (path.startsWith('docs/') || path.toLowerCase().endsWith('.md')) return IMPACT_CATEGORY.docs;
    if (this.isConfigPath(path)) return IMPACT_CATEGORY.config;
    return IMPACT_CATEGORY.other;
  }

  /** 判据文件/目录（测试分类优先于兜底）。 */
  public static isTestPath(input: string): boolean {
    const path = this.normalize(input);
    return path.startsWith('tests/') || path.startsWith('web/test/') || /(?:^|\/)[^/]+\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(path);
  }

  /** 配置/依赖清单/构建配置。 */
  public static isConfigPath(input: string): boolean {
    const path = this.normalize(input);
    return this.CONFIG_NAMES.has(path) || path.endsWith('/package.json');
  }

  /** 敏感路径（只判定、不读文件）。 */
  public static isSensitive(input: string): boolean {
    return this.SENSITIVE.test(this.normalize(input));
  }

  /** 是否命中契约高风险文件清单（共享契约面单点）。 */
  public static isContractCore(input: string): boolean {
    const path = this.normalize(input);
    return this.CONTRACT_FILES.includes(path) || (path.startsWith('packages/contracts/src/') && !path.endsWith('/index.ts') && path.endsWith('.ts'));
  }

  /** 是否命中服务端 RPC/传输面。 */
  public static isPublicRpcSurface(input: string): boolean {
    const path = this.normalize(input);
    return this.API_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix));
  }
}
