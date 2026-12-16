/** 路径前缀/精确匹配（规范化分隔符与大小写）。 */
export class ImpactPathOverlap {
  public static normalize(path: string): string {
    return path.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  }

  /** 比较两个路径在当前平台是否指向同一位置。 */
  public static same(left: string, right: string): boolean {
    const a = this.normalize(left);
    const b = this.normalize(right);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  public static overlaps(paths: readonly string[], targets: readonly string[]): boolean {
    return paths.some((path) => targets.some((target) => {
      const left = this.normalize(path);
      const right = this.normalize(target);
      if (left === '' || right === '' || right.length < 2) return false;
      return left === right || left.startsWith(right + '/') || right.startsWith(left + '/');
    }));
  }
}
