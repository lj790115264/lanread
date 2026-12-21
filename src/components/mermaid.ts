/**
 * Mermaid 图表渲染：把 ` ```mermaid ` 代码块替换为内联 SVG 流程图。
 *
 * mermaid 体积大（~1MB），与 CodeMirror 一样走动态 import 懒加载——不含
 * 图表的文档首屏不受影响；解析失败时保留源码文本（不吞内容）。
 */

import type { Mermaid } from "mermaid";

let initialized = false;
let api: Mermaid | null = null;

async function ensureMermaid(): Promise<Mermaid> {
  if (api) return api;
  const mod = await import("mermaid");
  // mermaid 13 的类型同时存在 namespace/default 两种消费形态，做一次兼容。
  const m = (mod as { default?: Mermaid }).default ?? (mod as unknown as Mermaid);
  if (!initialized) {
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "neutral",
      suppressErrorRendering: true,
    });
    initialized = true;
  }
  api = m;
  return api;
}

/** 渲染 root 内所有 language-mermaid 代码块（幂等：已处理的跳过）。 */
export async function renderMermaidIn(root: HTMLElement): Promise<void> {
  const codes = Array.from(
    root.querySelectorAll<HTMLElement>("pre > code.language-mermaid"),
  ).filter((code) => code.dataset.lrMermaid !== "done");
  if (codes.length === 0) return;

  let mermaid: Mermaid;
  try {
    mermaid = await ensureMermaid();
  } catch {
    return; // chunk 加载失败 → 保留源码
  }

  const containers: HTMLElement[] = [];
  for (const code of codes) {
    const pre = code.parentElement;
    if (!pre) continue;
    code.dataset.lrMermaid = "done";
    const div = document.createElement("div");
    div.className = "lr-mermaid";
    div.textContent = code.textContent ?? "";
    pre.replaceWith(div);
    containers.push(div);
  }

  try {
    await mermaid.run({ nodes: containers });
  } catch {
    // 语法错误：suppressErrorRendering 保留 div 的源码文本，内容不丢
  }
}
