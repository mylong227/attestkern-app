// 应用侧限制的 **env 轴**（2026-11-20 批次五 5.1）：内核 `limits` 段的类型是 vendored
// 固定形状（RuntimeLimitsConfig 七段），应用私有上限（附件/SSE 回放/预览/搜索/审计）
// 进不去——按内核既有「配置 > env > 出厂值」三通道里的 **env 通道**开轴
// （命名沿用 `ATTESTKERN_*` 约定；模块装载期快照一次，与内核 env 读取口径一致）。
// 进 `limits` 结构化段留内核 R 轮扩形状时再做（fail-closed 校验器在内核）。

/**
 * 读一个字节/条数型 env 旋钮。
 * @param name env 变量名（`ATTESTKERN_*`）
 * @param fallback 出厂默认值
 * @returns 非负整数；缺省/非法值回落出厂值
 */
function envLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** attach.read 单文件上限（出厂 20MB）。 */
export const ATTACH_FILE_MAX_BYTES = envLimit('ATTESTKERN_ATTACH_FILE_MAX_BYTES', 20 * 1024 * 1024);
/** attach.read 单次总字节上限（出厂 32MB）。 */
export const ATTACH_TOTAL_MAX_BYTES = envLimit('ATTESTKERN_ATTACH_TOTAL_MAX_BYTES', 32 * 1024 * 1024);
/** SSE 断线重放缓冲上限（出厂 8MB）。 */
export const SSE_HISTORY_MAX_BYTES = envLimit('ATTESTKERN_SSE_HISTORY_MAX_BYTES', 8 * 1024 * 1024);
/** 预览源响应上限（出厂 64MB）。 */
export const PREVIEW_SOURCE_MAX_BYTES = envLimit('ATTESTKERN_PREVIEW_SOURCE_MAX_BYTES', 64 * 1024 * 1024);
/** 工作区搜索访问条目上限（出厂 6000）。 */
export const SEARCH_MAX_VISITED = envLimit('ATTESTKERN_SEARCH_MAX_VISITED', 6000);
/** 工作区内容搜索命中上限（出厂 20；R36 内容搜索组）。 */
export const SEARCH_CONTENT_MAX_HITS = envLimit('ATTESTKERN_SEARCH_CONTENT_MAX_HITS', 20);
/** 工作区内容搜索单文件读取上限（出厂 2MB，超限跳过——与内核 grep 同值）。 */
export const SEARCH_CONTENT_MAX_FILE_BYTES = envLimit('ATTESTKERN_SEARCH_CONTENT_MAX_FILE_BYTES', 2 * 1024 * 1024);
/** 工作区内容搜索单文件命中上限（出厂 5，避免单文件刷屏）。 */
export const SEARCH_CONTENT_MAX_MATCHES_PER_FILE = envLimit('ATTESTKERN_SEARCH_CONTENT_MAX_MATCHES_PER_FILE', 5);
/** 审计源单文件上限（出厂 64MB）。 */
export const AUDIT_SOURCE_MAX_BYTES = envLimit('ATTESTKERN_AUDIT_SOURCE_MAX_BYTES', 64 * 1024 * 1024);
/** 审计目录展开文件数上限（出厂 2000）。 */
export const AUDIT_SOURCE_MAX_FILES = envLimit('ATTESTKERN_AUDIT_SOURCE_MAX_FILES', 2000);
/** 审计读取尾部窗口（出厂 64MB）。 */
export const AUDIT_READ_MAX_BYTES = envLimit('ATTESTKERN_AUDIT_READ_MAX_BYTES', 64 * 1024 * 1024);
