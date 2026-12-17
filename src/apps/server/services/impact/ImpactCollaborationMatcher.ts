import { IMPACT_AFFECTED_MATCH, IMPACT_AFFECTED_SOURCE, IMPACT_CATEGORY, IMPACT_FINDING_CODE, RISK_LEVEL } from '@attestkern/app-contracts';
import type { ImpactAffected, ImpactCollaborationTask, ImpactCollaborationView, ImpactFinding } from '@attestkern/app-contracts';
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
    const activeRepositories = view.repositories.filter((repo) => repo.active);
    const matchedRepositories = activeRepositories.filter((repo) => ImpactPathOverlap.same(repo.path, repoRoot));
    if (matchedRepositories.length === 0) {
      const registered = view.repositories.some((repo) => ImpactPathOverlap.same(repo.path, repoRoot));
      return { ...empty, missingRepository: !registered && view.repositories.length > 0 };
    }
    const activeIds = new Set(activeRepositories.map((repo) => repo.id));
    const matchedIds = new Set(matchedRepositories.map((repo) => repo.id));
    const repositoryName = new Map(view.repositories.map((repo) => [repo.id, repo.name]));
    const affected: ImpactAffected[] = [];
    const repositoryIds = new Set<string>();
    const taskIds = new Set<string>();
    const orderIds = new Set<string>();
    for (const order of view.orders) {
      const tasks = order.tasks.filter((task) => activeIds.has(task.repositoryId));
      const pathsByTask = this.affectedPaths(tasks, matchedIds, changedPaths);
      for (const task of tasks) {
        const paths = pathsByTask.get(task.id);
        if (paths === undefined) continue;
        const upstreamEdge = task.dependencies.find((edge) => pathsByTask.has(edge.taskId));
        const row: ImpactAffected = {
          source: IMPACT_AFFECTED_SOURCE.collaboration,
          orderId: order.id,
          taskId: task.id,
          repositoryId: task.repositoryId,
          status: task.status,
          match: upstreamEdge === undefined ? IMPACT_AFFECTED_MATCH.changedFile : IMPACT_AFFECTED_MATCH.upstreamDependency,
          ...(repositoryName.has(task.repositoryId) ? { repositoryName: repositoryName.get(task.repositoryId)! } : {}),
          ...(upstreamEdge === undefined ? {} : { dependencyKind: upstreamEdge.kind }),
          paths,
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

  /** 先收齐所有启用的上游路径，再计算下游。订单中的任务排列不要求与依赖顺序一致。 */
  private static affectedPaths(
    tasks: readonly ImpactCollaborationTask[],
    matchedIds: ReadonlySet<string>,
    changedPaths: readonly string[],
  ): Map<string, string[]> {
    const pending = new Map(tasks.map((task) => [task.id, task]));
    const paths = new Map<string, string[]>();
    while (pending.size > 0) {
      const ready = [...pending.values()].filter((task) => task.dependencies.every((edge) => !pending.has(edge.taskId)));
      if (ready.length === 0) break;
      for (const task of ready) {
        pending.delete(task.id);
        const direct = matchedIds.has(task.repositoryId) && task.contract.trim() !== ''
          ? ImpactPathOverlap.matching(changedPaths, ImpactContractPaths.extract(task.contract))
          : [];
        const inherited = task.dependencies.flatMap((edge) => paths.get(edge.taskId) ?? []);
        const matched = [...new Set([...direct, ...inherited])];
        if (matched.length > 0) paths.set(task.id, matched.slice(0, 20));
      }
    }
    return paths;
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
