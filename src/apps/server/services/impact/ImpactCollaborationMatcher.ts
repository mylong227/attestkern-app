import { IMPACT_AFFECTED_MATCH, IMPACT_AFFECTED_SOURCE, IMPACT_CATEGORY, IMPACT_FINDING_CODE, RISK_LEVEL } from '@attestkern/app-contracts';
import type { ImpactAffected, ImpactCollaborationView, ImpactFinding } from '@attestkern/app-contracts';
import { ImpactContractPaths } from './ImpactContractPaths.ts';
import { ImpactPathOverlap } from './ImpactPathOverlap.ts';
import { ImpactStableHash } from './ImpactStableHash.ts';

interface CollaborationMatch {
  readonly affected: ImpactAffected[];
  readonly repositoryIds: string[];
  readonly taskIds: string[];
  readonly orderIds: string[];
  readonly missingRepository: boolean;
}

/** 跨仓库协作依赖：当前仓库对应协作仓库 → 命中任务 → 沿依赖边向下游传播（只读）。 */
export class ImpactCollaborationMatcher {
  public static match(
    view: ImpactCollaborationView | undefined,
    repoRoot: string,
    changedPaths: readonly string[],
  ): CollaborationMatch {
    const empty: CollaborationMatch = { affected: [], repositoryIds: [], taskIds: [], orderIds: [], missingRepository: false };
    if (view === undefined) return empty;
    const normalizedRoot = ImpactPathOverlap.normalize(repoRoot).toLowerCase();
    const matchedRepositories = view.repositories.filter((repo) => ImpactPathOverlap.normalize(repo.path).toLowerCase() === normalizedRoot);
    if (matchedRepositories.length === 0) {
      return { ...empty, missingRepository: view.repositories.length > 0 };
    }
    const matchedIds = new Set(matchedRepositories.map((repo) => repo.id));
    const repositoryName = new Map(view.repositories.map((repo) => [repo.id, repo.name]));
    const affected: ImpactAffected[] = [];
    const repositoryIds = new Set<string>();
    const taskIds = new Set<string>();
    const orderIds = new Set<string>();
    for (const order of view.orders) {
      const hit = new Set<string>();
      const pathsByTask = new Map<string, string[]>();
      for (const task of order.tasks) {
        if (!matchedIds.has(task.repositoryId)) continue;
        if (task.contract.trim() === '') continue;
        if (!ImpactPathOverlap.overlaps(changedPaths, ImpactContractPaths.extract(task.contract))) continue;
        hit.add(task.id);
        pathsByTask.set(task.id, changedPaths.slice(0, 20));
      }
      if (hit.size === 0) continue;
      for (let changed = true; changed;) {
        changed = false;
        for (const task of order.tasks) {
          if (hit.has(task.id)) continue;
          if (!task.dependencies.some((edge) => hit.has(edge.taskId))) continue;
          hit.add(task.id);
          changed = true;
        }
      }
      for (const task of order.tasks) {
        if (!hit.has(task.id)) continue;
        const upstreamEdge = task.dependencies.find((edge) => hit.has(edge.taskId));
        const direct = pathsByTask.has(task.id);
        const row: ImpactAffected = {
          source: IMPACT_AFFECTED_SOURCE.collaboration,
          orderId: order.id,
          taskId: task.id,
          repositoryId: task.repositoryId,
          status: task.status as ImpactAffected['status'],
          match: direct ? IMPACT_AFFECTED_MATCH.changedFile : IMPACT_AFFECTED_MATCH.upstreamDependency,
          ...(repositoryName.has(task.repositoryId) ? { repositoryName: repositoryName.get(task.repositoryId)! } : {}),
          ...(upstreamEdge === undefined ? {} : { dependencyKind: upstreamEdge.kind as 'commit' | 'contract' | 'order' }),
          paths: pathsByTask.get(task.id) ?? changedPaths.slice(0, 20),
        };
        affected.push(row);
        repositoryIds.add(task.repositoryId);
        taskIds.add(task.id);
        orderIds.add(order.id);
      }
    }
    return {
      affected,
      repositoryIds: [...repositoryIds],
      taskIds: [...taskIds],
      orderIds: [...orderIds],
      missingRepository: false,
    };
  }

  public static finding(result: CollaborationMatch): ImpactFinding | undefined {
    if (result.affected.length === 0) return undefined;
    const seed = [...result.orderIds, ...result.taskIds].join('|');
    return {
      id: 'finding_' + ImpactStableHash.of(seed),
      code: IMPACT_FINDING_CODE.crossRepoDependency,
      category: IMPACT_CATEGORY.contract,
      riskLevel: RISK_LEVEL.high,
      paths: [...new Set(result.affected.flatMap((item) => item.paths ?? []))].slice(0, 20),
      repositoryIds: [...result.repositoryIds],
      taskIds: [...result.taskIds],
      orderIds: [...result.orderIds],
      count: result.affected.length,
    };
  }
}
