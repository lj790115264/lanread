import { defineConfig } from "vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1421,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
  },
  // CodeMirror 的 parseMixed（markdown 围栏内嵌语言高亮）依赖 @lezer/common
  // 的单实例语义；分散的动态 import 会让 esbuild 把依赖拆进多个 chunk 造成
  // 实例分裂（症状：codeLanguages 配置完全失效）。整组显式预构建去重。
  optimizeDeps: {
    include: [
      "codemirror",
      "@codemirror/view",
      "@codemirror/state",
      "@codemirror/language",
      "@codemirror/language-data",
      "@codemirror/commands",
      "@codemirror/search",
      "@codemirror/lang-markdown",
      "@lezer/common",
      "@lezer/markdown",
      "@lezer/highlight",
      "@lezer/lr",
      "highlight.js/lib/common",
    ],
  },
}));
