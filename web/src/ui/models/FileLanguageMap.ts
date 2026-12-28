// 文件扩展名 → 语言 id 的唯一映射：语法高亮（Highlight.langOf）与预览分类（FileKindClassifier）共用。
// 纯静态逻辑、零 React 依赖，避免两处扩展名表各自演化。

/** 文件扩展名 → 语言 id。 */
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.js': 'js', '.jsx': 'jsx', '.mjs': 'js', '.cjs': 'js', '.ts': 'ts', '.tsx': 'tsx',
  '.json': 'json', '.jsonc': 'json', '.md': 'md', '.markdown': 'md',
  '.mmd': 'mermaid', '.svg': 'svg',
  '.css': 'css', '.scss': 'css', '.html': 'html', '.htm': 'html',
  '.sh': 'sh', '.bash': 'sh', '.py': 'py', '.yaml': 'yaml', '.yml': 'yaml',
  '.rs': 'rs', '.go': 'go', '.sql': 'sql', '.java': 'java',
};

/**
 * 从文件路径 / 文件名提取语言 id；未知回退空串（纯文本）。
 * 只取最后一段；路径中的 `#`、`?` 等文件名字符原样参与判定（文件路径不是 URL，不做查询串剥离）。
 * @param nameOrPath 文件名或路径
 * @returns 语言 id 或空串
 */
export function languageOfPath(nameOrPath: string): string {
  const base = nameOrPath.toLowerCase();
  const name = base.slice(base.lastIndexOf('/') + 1).slice(base.lastIndexOf('\\') + 1);
  for (const [extension, language] of Object.entries(LANGUAGE_BY_EXTENSION)) {
    if (name.endsWith(extension)) return language;
  }
  return '';
}
