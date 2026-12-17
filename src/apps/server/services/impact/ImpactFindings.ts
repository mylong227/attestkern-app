import { IMPACT_CATEGORY, IMPACT_FINDING_CODE, RISK_LEVEL } from '@attestkern/app-contracts';
import type { ImpactCategory, ImpactFinding, RiskLevel } from '@attestkern/app-contracts';
import { ImpactClassifier } from './ImpactClassifier.ts';
import { ImpactStableHash } from './ImpactStableHash.ts';

/** 变更文件输入（analyzer 产出的最小条目）。 */
export interface ImpactFindingInput {
  readonly path: string;
  readonly change: string;
  readonly category: ImpactCategory;
}

/** 由确定性规则表生成发现项（高风险契约/RPC/敏感/大改动），不依赖调用方判断。 */
export class ImpactFindings {
  public static of(
    files: readonly ImpactFindingInput[],
    largeThreshold: number,
    changedPaths: readonly string[] = files.map((file) => file.path),
  ): ImpactFinding[] {
    const findings: ImpactFinding[] = [];
    const add = (code: ImpactFinding['code'], category: ImpactCategory, paths: string[], count?: number): void => {
      if (paths.length === 0) return;
      findings.push({
        id: 'finding_' + ImpactStableHash.of(code + '|' + paths.slice().sort().join('|')),
        code,
        category,
        riskLevel: RISK_LEVEL.high,
        paths: [...new Set(paths)].slice(0, 20),
        ...(count === undefined ? {} : { count }),
      });
    };
    add(
      IMPACT_FINDING_CODE.contractChange,
      IMPACT_CATEGORY.contract,
      changedPaths.filter((path) => ImpactClassifier.isContractCore(path)),
    );
    add(
      IMPACT_FINDING_CODE.publicRpcChange,
      IMPACT_CATEGORY.api,
      changedPaths.filter((path) => ImpactClassifier.isPublicRpcSurface(path)),
    );
    add(
      IMPACT_FINDING_CODE.sensitivePath,
      IMPACT_CATEGORY.other,
      changedPaths.filter((path) => ImpactClassifier.isSensitive(path)),
    );
    if (files.length >= largeThreshold) {
      add(
        IMPACT_FINDING_CODE.largeChange,
        IMPACT_CATEGORY.other,
        files.slice(0, 20).map((file) => file.path),
        files.length,
      );
      const large = findings.at(-1);
      if (large !== undefined) findings[findings.length - 1] = { ...large, riskLevel: RISK_LEVEL.medium };
    }
    return findings;
  }

  /** 风险等级汇总：high 单调最高，其次生产代码/配置/大改动为 medium，其余 low。 */
  public static riskOf(
    files: readonly ImpactFindingInput[],
    findings: readonly ImpactFinding[],
    productionCategories: readonly ImpactCategory[],
  ): RiskLevel {
    if (findings.some((finding) => finding.riskLevel === RISK_LEVEL.high)) return RISK_LEVEL.high;
    const hasMedium = findings.some((finding) => finding.riskLevel === RISK_LEVEL.medium) ||
      files.some((file) => productionCategories.includes(file.category) || file.category === IMPACT_CATEGORY.config) ||
      files.some((file) => file.path.startsWith('src/apps'))
      || files.some((file) => file.category === IMPACT_CATEGORY.api)
      || this.spansApplicationRoots(files);
    return hasMedium ? RISK_LEVEL.medium : RISK_LEVEL.low;
  }

  /** 变更是否跨 ≥2 个应用目录（风险汇总的中等兜底规则）。 */
  private static spansApplicationRoots(files: readonly ImpactFindingInput[]): boolean {
    const roots = new Set<string>();
    for (const file of files) {
      const root = this.applicationRoot(file.path);
      if (root !== undefined) roots.add(root);
    }
    return roots.size >= 2;
  }

  private static applicationRoot(input: string): string | undefined {
    const path = input.replaceAll('\\', '/').replace(/^\.\//u, '');
    if (path.startsWith('src/apps/')) {
      const app = path.split('/')[2];
      return app === undefined || app === '' ? undefined : 'src/apps/' + app;
    }
    for (const root of ['src', 'web', 'desktop', 'packages', 'docs', 'tests', 'scripts']) {
      if (path === root || path.startsWith(root + '/')) return root;
    }
    return undefined;
  }
}
