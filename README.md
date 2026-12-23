# Lanread

桌面端 AI 辅助 Markdown 阅读器：左侧是一份**可阅读的摘要文档**（由 AI 生成的 Markdown 原样排版），右侧是原文渲染；点击摘要中带锚点的条目，右侧对应段落点亮对照。按需提取，双栏同读。

技术栈：Rust (comrak 1.4) + Tauri v2 + 原生 TypeScript + CodeMirror 6。

```
┌──────────────────┬──────────────────────────┐
│ 摘要文档          │  原文（data-block-id）    │
│ ## 主题           │                          │
│ 条目段落 · · · ← │  ██ 高亮对照 ██           │
└──────────────────┴──────────────────────────┘
```

## 工作流

1. 用 AI（agent skill `lanread-summarize`）为文档生成摘要：`<文档名>.summary.md`，与原文同目录，锚点写作 `[¶](lanread://L12-L18)`。摘要本身就是一篇普通 Markdown，任何编辑器都能读。
2. 在 Lanread 中打开**原文或摘要**（自动配对；也可用"配对摘要"手动指定）。
3. 左栏渲染为文档：标题、段落自然排版；带锚点的条目 hover 出现 ★ / 重选控件，点击条目 → 右侧对应段落同时点亮并带序号角标；`Esc` / 点空白处取消。顶部过滤为"聚焦"模式（淡出不匹配条目）。
4. 编辑原文（应用内"编辑"模式 Ctrl+S，或外部编辑器）→ 自动重解析：未动段落正常高亮，小改"已修改"，大改"失效"，可"重选段落"手动修复。

## 开发

```bash
pnpm install
pnpm tauri dev      # 开发运行
pnpm tauri build    # 打包
cargo test          # Rust：35 单测 + 3 集成 + fixture 校验
pnpm test           # 前端：store / 高亮状态机 / 分组逻辑
```

示例文档：`examples/手冲咖啡入门.md`（+ 同目录 `.summary.md`）——几十行看全所有特性；联调样本：`fixtures/sample-long.md`（3000+ 行，含代码块/表格/三类注释块/原始 HTML）。拖入窗口即可体验。

## 生成摘要（skill）

已安装到 `~/.agents/skills/lanread-summarize/`（源码在仓库 `skills/lanread-summarize/`）。对任意 Markdown 说"生成 Lanread 摘要"即可；开写前会先问文档类型——**产品需求**按「总→模块→按钮→改动」（`references/prd-structure.md`），**概要设计±测试用例**按「总→大模块→小模块→明细→用例」（`references/design-tc-structure.md`），其他类型仍按叙事解读。格式契约见 `references/format.md`。

摘要锚点失效后：点击工具栏"复制重算提示"，把失效条目与上下文交给 AI 重新生成；保存摘要文件后 Lanread 自动重新导入，同一条目（按主题+文本识别）保留 pin 与手动重选状态。

## 设计要点

- **非侵入**：摘要独立成文件；原文件只在编辑模式显式保存时写入；阅读状态存 `app_data_dir/mappings/<sha256(路径)>.json`。
- **单向精准关联**：摘要 → 原文锚点四级回退（matched → shifted → drifted → stale），插入删除段落不破坏未改动的映射。
- **解析权在 Rust**：comrak 解析 + sourcepos 注入 `data-block-id`，前端不做二次解析；原始 HTML 经 ammonia 白名单净化。
- **手动注释**：原文中 `> *` 洞察 / `> ?` 待查 / `> !` 存疑三种引用块以语义色渲染，不参与锚点指纹——增删注释不会使锚点失效。
- **无 API Key**：应用内不调用 AI；摘要由外部 agent 产出。

## 跨平台说明

Windows（WebView2）为本仓库的验证平台。Linux（WebKitGTK）/ macOS（WKWebView）代码无平台分支，但未在本机验证，重点回归项：3000+ 行首屏、分屏拖拽帧率、中文字体回退、Esc 监听。

## 目录

```
src-tauri/src/   markdown.rs 解析注入 / matcher.rs 四级匹配 / summary.rs 摘要导入
                 session.rs 会话与监听 / store.rs 映射持久化 / commands.rs IPC
src/             state/highlighter.ts 状态机 / components/ 面板与编辑器
skills/          lanread-summarize skill（源）
fixtures/        3000+ 行联调样本（gen_fixture.py 可再生）
```
