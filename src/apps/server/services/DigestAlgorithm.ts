/**
 * 摘要算法与编码的**单一声明**（2026-12-15 硬编码清理第三批）。
 *
 * 为什么集中：`createHash('sha256')` / `.digest('hex')` 在 16 个文件里出现 60 次
 * （审计链、AAT、webhook 验签、许可签名、导出包、静态 ETag…）。这些不是随便挑的参数——
 * 审计链的哈希算法写进报告（`integrity.algorithm`）并被离线复核器读回比对，
 * 摘要编码决定链头字符串形态。改一处漏一处的后果是「报告自证不一致」或「验签永远失败」，
 * 而两处都写同一个拼写错误时反而会一起错，只在跨版本/跨语言时暴露。
 *
 * 范围：只收**摘要算法**与**摘要编码**这两个项目自有决定。
 * `Buffer` 的 `'utf8'`、`JSON.stringify` 的 `'object'` 这类是标准库自身的词表，
 * 把它们也抽成常量只会增加一层间接（读代码还要跳转），不在此列。
 */

/** 摘要算法（`crypto.createHash` / `createHmac` 的第一个实参）。 */
export const DIGEST_ALGORITHM = {
  /** 审计链 / AAT / 许可签名 / 导出包完整性（默认，且写进报告）。 */
  sha256: 'sha256',
  /** 静态资源 ETag（只是缓存键，不需要抗碰撞）。 */
  sha1: 'sha1',
} as const;

// 取值集合由 `DIGEST_ALGORITHM` 的 `as const` 自带；调用点直接传常量、字面量类型随之收窄，
// 不需要额外的别名（需要「算法名当参数」时再补）。

/** 摘要输出编码（`.digest(...)` 的实参）。 */
export const DIGEST_ENCODING = {
  /** 十六进制串（长度固定、可读、可正则校验 `^[0-9a-f]{64}$`）。 */
  hex: 'hex',
  /** Base64（紧凑；用于签名 / 令牌段）。 */
  base64: 'base64',
  /** Base64url（URL 安全；用于 cookie 与查询串）。 */
  base64url: 'base64url',
} as const;

// 同上：编码取值集合由 `DIGEST_ENCODING` 的 `as const` 自带。
