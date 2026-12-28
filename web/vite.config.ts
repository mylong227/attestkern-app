// Vite 配置：**root 必须是 `web/`，产物必须是 `web/dist/`**。
//
// 为什么 root 是本仓的 `web/`：桌面端与后端宿主都按「`web/dist/index.html` + `web/dist/*`
// 就是运行时的全部」来托管静态资源；把 root 设成仓库根会让产物落错位置，托管端 404 白屏。
//
// 开发态（`npm run web:dev`）：Vite dev server + HMR，把 `/rpc` `/events` `/files` `/healthz`
// 代理到后端。生产态（`npm run web:build`）：Vite 默认单 bundle（带 hash）→ `web/dist/assets/`。
// 两条路径共用同一份 `web/index.html` 作为入口。
//
// 开发回路地址（端口/主机/origin）唯一事实源是 `web/devConfig.ts`：
// `ATTESTKERN_BACKEND_PORT` / `ATTESTKERN_UI_PORT`|`ATTESTKERN_FRONTEND_PORT` / `ATTESTKERN_DEV_HOST` 可覆盖。
// 后端不在本机/默认端口时，用 `ATTESTKERN_BACKEND_ORIGIN` 直接给整条 origin（优先级最高）。

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { ROUTE } from '@attestkern/app-contracts';
import { resolveDevAddress } from './DevConfig.ts';

const dev = resolveDevAddress();

/** 代理目标：显式 `ATTESTKERN_BACKEND_ORIGIN` 优先，否则按 devConfig 解析。 */
const backendOrigin = (process.env['ATTESTKERN_BACKEND_ORIGIN'] ?? '').trim() || dev.backendOrigin;

export default defineConfig({
  root: import.meta.dirname,
  // 相对基路径：产物里的 `assets/app.js` 用 `./assets/...` 引用。
  // 前端既可能挂在站点根，也可能被反向代理到子路径下；相对基路径两种都成立。
  base: './',
  plugins: [react()],
  // Worker 内有动态 import（Mermaid base/图型分块），必须使用 ES module worker。
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // W9：产出 Vite 构建清单（`web/dist/.vite/manifest.json`），供 scripts/CheckWebBundleBudget.ts
    // 计算首屏/总产物预算；不改变 chunk 分组（见下方 advancedChunks，历史循环块红线仍有效）。
    manifest: true,
    // 参考离线设备基线（gzip 后口径，不是构建时强制截断；预算由 W9 报告脚本按清单判定）：
    // 见 scripts/web-bundle-budget.json，实际数值须在允许构建后用报告回填，不以估计当实测。
    // `hidden`：生成 .map 但不写 sourceMappingURL 注释——浏览器不自动加载，
    // 报错上报方持有 map 时才可用；换来压榨后可诊断性。
    sourcemap: 'hidden',
    target: 'es2020',
    // minify 缺省即 oxc（Vite 8 起 esbuild 退役为可选回退）；keepNames 经
    // rolldownOptions.output.keepNames 保留——错误边界才能显示组件栈（如 `SessionPanel`）。
    // 单 bundle 实测约 1030 KB（react + markdown-it + katex + highlight + 应用码），
    // 1200 KB = 实测 + 约 15% 余量；越过它说明依赖膨胀，值得有人看一眼。
    chunkSizeWarningLimit: 1200,
    /**
     * vendor 分块（2026-11-11 收敛；2026-11-18 Vite 8 迁移为 advancedChunks 分组）：
     *
     *   · react 基座 → `vendor-react`；
     *   · 其余 npm 依赖 → `vendor-antd`（构造上完备，避免第三方跟随包随导入方漂进面板块；
     *     katex / markdown-it / highlight.js 负向排除随 entry——历史口径，按 entry 桶记账预算）。
     *
     * 历史 esbuild/Rollup 口径曾把 antd 组件族再细拆：2026-11-11 实测产生
     * `panel-antd → vendor-antd → panel-antd` 循环块，在真机 E2E 中触发
     * `ReferenceError: Cannot access 'Sr' before initialization`（整页未挂载）；antd 组件族
     * 与 rc-component 内部互相引用，不能按组件名硬切，故两规则殊途同归合并为一条兜底。
     * **为什么必须用分组而不是 manualChunks 函数**：Vite 8 下 manualChunks 的返回值被
     * **静默丢弃**（不报错、分包无声失效），advancedChunks.groups 是唯一受支持形态。
     * 若未来要恢复异步块，必须先消除跨块反向边再拆。
     */
    rolldownOptions: {
      output: {
        keepNames: true,
        advancedChunks: {
          groups: [
            {
              name: 'vendor-react',
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 10,
            },
            {
              name: 'vendor-antd',
              test: /[\\/]node_modules[\\/](?!(?:katex|markdown-it|highlight\.js|@mermaid-js)[\\/])/,
            },
          ],
        },
      },
    },
  },
  server: {
    port: dev.uiPort,
    strictPort: false,
    // 前后端分离开发：RPC 走 POST /rpc（JSON-RPC 2.0），事件走 GET /events（SSE）。
    // 前端代码里仍用同源相对路径（`/rpc`），无需读环境变量拼地址。
    // 路由字符串取自 contracts `ROUTE`——代理与客户端/服务端必须指同一批路径。
    proxy: {
      [ROUTE.rpc]: { target: backendOrigin, changeOrigin: false },
      [ROUTE.events]: { target: backendOrigin, changeOrigin: false },
      // 工作区文件下载 / 预览（GET /files）
      [ROUTE.files]: { target: backendOrigin, changeOrigin: false },
      // 运行时自述（右栏网页标签从 `/healthz.previewPort` 取工作区预览源端口）。
      [ROUTE.healthz]: { target: backendOrigin, changeOrigin: false },
    },
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client'],
  },
});
