/**
 * git 子命令名的**单一声明**（2026-12-15 硬编码清理第三批）。
 *
 * 为什么必须集中：这些名字是 git 的 CLI 契约，而调用点散在 24 个文件、82 处
 * （`['rev-parse', '--verify', ref]` 这种数组字面量的第一个元素）。写错不报错：
 * 子进程退出非零，调用方拿到空串或抛错，表现为「分支解析失败」「工作树归属判定误报」
 * 这类需要看日志才定位得到的缺陷；`rev-parse` 在 13 个文件里各写一遍，改用法时也无从统一。
 *
 * 为什么放这里而不是 contracts：git 只是**后端**的外部依赖，前端与桌面壳不调用；
 * 放进共享包会让契约面背上一个不属于它的工具链细节。
 *
 * 命名：`GIT.<camelCase>`，值是 git 的原始子命令（含连字符）。
 */
export const GIT = {
  /** 解析引用/路径（最常用：`--verify`、`--show-toplevel`、`--is-inside-work-tree`）。 */
  revParse: 'rev-parse',
  /** 求两个提交的公共祖先。 */
  mergeBase: 'merge-base',
  /** 差异（工作树 / 提交之间 / 补丁生成）。 */
  diff: 'diff',
  /** 状态（`--porcelain` 读取变更集）。 */
  status: 'status',
  /** 加入索引。 */
  add: 'add',
  /** 提交。 */
  commit: 'commit',
  /** 工作树（隔离执行目录的创建/移除）。 */
  worktree: 'worktree',
  /** 列出索引文件（子模块检测用 `--stage`）。 */
  lsFiles: 'ls-files',
  /** 读/写符号引用（当前分支）。 */
  symbolicRef: 'symbolic-ref',
  /** 低层树操作（构造候选快照）。 */
  readTree: 'read-tree',
  writeTree: 'write-tree',
  updateRef: 'update-ref',
  /** 取对象内容（`cat-file`/`show`）。 */
  catFile: 'cat-file',
  show: 'show',
  /** 远程与传输。 */
  remote: 'remote',
  push: 'push',
  fetch: 'fetch',
  /** 分支与切换。 */
  branch: 'branch',
  checkout: 'checkout',
  /** 补丁应用与历史遍历。 */
  apply: 'apply',
  revList: 'rev-list',
  /** 底层对象写入（哈希与 blob）。 */
  hashObject: 'hash-object',
  /** 工作区清理与暂存。 */
  reset: 'reset',
  restore: 'restore',
  clean: 'clean',
  stash: 'stash',
  /** 标签与检索。 */
  tag: 'tag',
  grep: 'grep',
  /** 仓库初始化/克隆。 */
  init: 'init',
  clone: 'clone',
} as const;

// 取值集合由 `GIT` 的 `as const` 自带；当前没有第二处需要「子命令名当类型」的场景
// （调用点直接传 `GIT.revParse` 这类常量、字面量类型随之收窄），故不再单独声明别名。
