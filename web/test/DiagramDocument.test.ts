// 草图主题解析与 srcdoc 组装判据：主题 token 读取、缓存键、CSP 与样式隔离。
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import {
  DiagramThemeResolver,
  type DiagramTheme,
  type DiagramTokenReader,
} from '../src/ui/diagram/DiagramThemeResolver.ts';
import { DiagramDocument } from '../src/ui/diagram/DiagramDocument.ts';
import { LIGHT } from '../src/ui/theme/Palette.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * 构造固定 token 的 reader。
 * @param values token 值表
 * @returns reader
 */
function tokensOf(values: Record<string, string>): DiagramTokenReader {
  return { read: (name) => values[name] ?? '' };
}

test('DiagramThemeResolver：读取 token、缺省回落 Palette、token 变化改变 key', () => {
  const resolver = new DiagramThemeResolver(
    tokensOf({
      '--panel': 'panel-x',
      '--panel-2': 'surface-x',
      '--text': 'text-x',
      '--dim': 'dim-x',
      '--border': 'line-x',
      '--accent': 'accent-x',
      '--ink-fg': 'ink-x',
      '--font-sans': 'font-x',
    }),
  );
  const first = resolver.resolve();
  assert.equal(first.background, 'panel-x');
  assert.equal(first.mode, 'dark');
  assert.equal(first.surface, 'surface-x');
  assert.equal(first.text, 'text-x');
  assert.equal(first.muted, 'dim-x');
  assert.equal(first.line, 'line-x');
  assert.equal(first.accent, 'accent-x');
  assert.equal(first.accentText, 'ink-x');
  assert.equal(first.fontFamily, 'font-x');

  const emptyResolver = new DiagramThemeResolver(tokensOf({}));
  const fallback = emptyResolver.resolve();
  assert.ok(fallback.background !== '');
  assert.ok(fallback.fontFamily !== '');

  const changed = new DiagramThemeResolver(tokensOf({ '--panel': 'panel-y' })).resolve();
  assert.notEqual(first.key, changed.key);
});

test('DiagramThemeResolver：data-theme=light 时使用 light 模式与浅色兜底', () => {
  vi.stubGlobal('document', {
    documentElement: {
      getAttribute: (name: string) => (name === 'data-theme' ? 'light' : null),
    },
  });
  const light = new DiagramThemeResolver(tokensOf({})).resolve();
  assert.equal(light.mode, 'light');
  assert.equal(light.background, LIGHT.panel);
});

test('DiagramDocument：srcdoc 带 CSP、主题底色与 SVG，不含脚本执行入口', () => {
  const theme: DiagramTheme = {
    key: 'k',
    mode: 'dark',
    background: 'bg-token',
    surface: 'surface-token',
    text: 'text-token',
    muted: 'muted-token',
    line: 'line-token',
    accent: 'accent-token',
    accentText: 'ink-token',
    fontFamily: 'font-token',
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>节点</text></svg>';
  const html = DiagramDocument.forSvg(svg, theme);
  assert.match(html, /^<!doctype html>/u);
  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes("style-src 'unsafe-inline'"));
  assert.ok(html.includes("img-src data:"));
  assert.ok(html.includes("font-src data:"));
  assert.ok(
    html.includes(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:">',
    ),
    'CSP 必须精确等于白名单，不得额外放开 connect-src / 网络图片等指令',
  );
  assert.ok(html.includes('background:bg-token'));
  assert.ok(html.includes('color:text-token'));
  assert.ok(html.includes(svg));
  assert.ok(!html.includes('<script'));
});
