// 真实 Mermaid 集成判据：直接使用生产 MermaidBundleLoader 渲染五种已登记图型（Node 环境，DOM-less v13）。
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { UI_TUNABLES } from '../src/config/RuntimeConfig.ts';
import { DARK } from '../src/ui/theme/Palette.ts';
import { DiagramThemeResolver, type DiagramTokenReader } from '../src/ui/diagram/DiagramThemeResolver.ts';
import { MermaidBundleLoader } from '../src/ui/diagram/MermaidBundleLoader.ts';
import { MermaidRenderer } from '../src/ui/diagram/MermaidRenderer.ts';

const tokens: DiagramTokenReader = {
  read: (name) => {
    const values: Readonly<Record<string, string>> = {
      '--panel': DARK.panel,
      '--panel-2': DARK.panel2,
      '--text': DARK.text,
      '--dim': DARK.dim,
      '--border': DARK.border,
      '--accent': DARK.accent,
      '--ink-fg': DARK.inkFg,
      '--font-sans': 'sans-serif',
    };
    return values[name] ?? '';
  },
};

test('真实 Mermaid：flowchart / sequence / state / class / er 均可用生产配置渲染', async () => {
  const renderer = new MermaidRenderer(new MermaidBundleLoader(), new DiagramThemeResolver(tokens), {
    maxSourceChars: UI_TUNABLES.diagramMaxSourceChars,
    cacheEntries: UI_TUNABLES.diagramCacheEntries,
    cacheChars: UI_TUNABLES.diagramCacheChars,
  });
  const samples: ReadonlyArray<readonly [string, string]> = [
    ['flowchart', 'flowchart TD\n  A --> B'],
    ['sequence', 'sequenceDiagram\n  Alice->>Bob: Hello'],
    ['state', 'stateDiagram-v2\n  [*] --> Still\n  Still --> [*]'],
    ['class', 'classDiagram\n  class Animal\n  Animal : +int age'],
    ['er', 'erDiagram\n  CUSTOMER ||--o{ ORDER : places'],
  ];
  for (const [name, source] of samples) {
    const result = await renderer.render({ source });
    assert.equal(result.ok, true, `${name} 渲染失败：${result.ok ? '' : result.reason + ' ' + result.detail}`);
    if (!result.ok) continue;
    assert.match(result.svg, /^<svg/u, `${name} 未返回 SVG`);
  }
  const darkEr = await renderer.render({
    source: 'erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    string id\n    string name\n  }',
  });
  assert.equal(darkEr.ok, true, `ER 暗色渲染失败：${darkEr.ok ? '' : darkEr.reason + ' ' + darkEr.detail}`);
  if (!darkEr.ok) return;
  assert.match(darkEr.svg, /--_ro:[^;]*clamp\(0, l \+ 5, 100\)/u, '暗色 ER 行底应使用暗色派生');
  assert.doesNotMatch(darkEr.svg, /--_ro:[^;]*l \+ 75/u, '暗色 ER 行底不得使用浅色 +75 派生');
});
