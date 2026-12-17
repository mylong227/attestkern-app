// Windows 下 npm/npx 可能以小写盘符加载 vitest.mjs，而 Vite 把 project root 规范化成大写盘符。
// Node 的 ESM 缓存按 URL 字符串区分，大小写不同会加载两份 vitest 运行时：worker 与测试文件注册
// 的 suite 不是同一实例，表现为全仓用例在收集期报 "Vitest failed to find the current suite"。
// 这里用 realpath 的规范路径导入 CLI，使运行器与测试文件共用同一份模块实例；参数原样透传。
// 参考：https://github.com/vitest-dev/vitest/issues/11872

import { realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cli = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url));
await import(pathToFileURL(realpathSync.native(cli)).href);
