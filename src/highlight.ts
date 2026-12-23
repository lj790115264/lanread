/**
 * 代码块语法高亮（VS Code Light+ 配色，见 base.css 的 .hljs-* 规则）。
 * 参照 mermaid.ts 的懒加载模式：出现代码块才动态 import highlight.js
 * 的 common 语言集（约 35 种常用语言），未命中的语言标记自动检测。
 * Mermaid 块由 mermaid.ts 接管，此处跳过。
 */

type HLJS = typeof import("highlight.js").default;

let loading: Promise<HLJS> | null = null;

async function ensureHljs(): Promise<HLJS> {
  if (!loading) {
    // lib/common 的 exports 映射缺 types 条目，运行时是 ESM default 导出。
    loading = import("highlight.js/lib/common").then(
      (m) => (m as { default: HLJS }).default,
    );
  }
  return loading;
}

export async function highlightCodeIn(root: HTMLElement): Promise<void> {
  const blocks = [...root.querySelectorAll("pre code")].filter((el) => {
    if ((el as HTMLElement).dataset.lrHljs) return false;
    const cls = el.className;
    // mermaid 块由 mermaid.ts 接管；diff 块由 diffview.ts 接管（两列对比）
    return !cls.includes("language-mermaid") && !cls.includes("mermaid")
      && !/\b(?:language|lang)-(?:diff|patch)\b/.test(cls);
  });
  if (blocks.length === 0) return;
  const hljs = await ensureHljs();
  for (const el of blocks) {
    const code = el as HTMLElement;
    code.dataset.lrHljs = "1";
    try {
      if (code.textContent && code.textContent.length > 100_000) continue; // 超大块跳过
      hljs.highlightElement(code);
    } catch {
      // 高亮失败保留原文本
    }
  }
}
