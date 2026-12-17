/** 路径前缀/精确匹配（规范化分隔符，按当前平台大小写语义比较）。 */
export class ImpactPathOverlap {
  public static normalize(path: string): string {
    return path.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  }

  /** 当前平台下的比较键（Windows 不区分大小写，其余平台保留大小写）。 */
  public static key(path: string): string {
    const normalized = this.normalize(path);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }

  /** 比较两个路径在当前平台是否指向同一位置。 */
  public static same(left: string, right: string): boolean {
    return this.key(left) === this.key(right);
  }

  private static matches(path: string, target: string): boolean {
    const left = this.key(path);
    const right = this.key(target);
    if (left === '' || right === '' || right.length < 2) return false;
    return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
  }

  public static overlaps(paths: readonly string[], targets: readonly string[]): boolean {
    return paths.some((path) => targets.some((target) => this.matches(path, target)));
  }

  /** 返回实际命中目标的原始路径（保持顺序并去重）。 */
  public static matching(paths: readonly string[], targets: readonly string[]): string[] {
    const matched: string[] = [];
    for (const path of paths) {
      if (targets.some((target) => this.matches(path, target)) && !matched.includes(path)) {
        matched.push(path);
      }
    }
    return matched;
  }
}
