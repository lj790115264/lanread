/** 原文渲染面板：注入 HTML、托管高亮状态机、处理块点选。 */

import { Highlighter } from "../state/highlighter";
import type { DocumentPayload } from "../types";

export class DocView {
  readonly container: HTMLElement;
  private scroller: HTMLElement;
  private empty: HTMLElement;
  private highlighter: Highlighter;
  private blockByLine: { start: number; end: number; id: string }[] = [];

  constructor(root: HTMLElement) {
    this.container = document.createElement("div");
    this.container.className = "lr-doc-content";
    this.scroller = document.createElement("div");
    this.scroller.className = "lr-doc-scroller";
    this.empty = document.createElement("div");
    this.empty.className = "lr-empty";
    this.empty.textContent = "打开一个 Markdown 文档开始阅读";
    this.scroller.appendChild(this.container);
    root.appendChild(this.empty);
    root.appendChild(this.scroller);

    this.highlighter = new Highlighter(
      this.container,
      (itemId) => this.onViewBadge?.(itemId),
      (selection) => this.onSelectionChange?.(selection),
    );

    // 点击空白处取消 active（design §5.2）。
    this.scroller.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const block = target.closest("[data-block-id]");
      if (block && this.highlighter.isSelecting) {
        e.stopPropagation();
        this.highlighter.toggleSelect((block as HTMLElement).dataset.blockId!);
        return;
      }
      if (!block) {
        this.onBlankClick?.();
      }
    });
  }

  onViewBadge: ((itemId: string | null) => void) | null = null;
  onBlankClick: (() => void) | null = null;
  onSelectionChange: ((selection: string[]) => void) | null = null;

  render(payload: DocumentPayload, activeSummaryId: string | null): void {
    this.empty.style.display = "none";
    this.scroller.style.display = "";
    const scrollRatio = this.scrollRatio();
    this.container.innerHTML = payload.html;
    this.resolveLocalImages(payload);
    this.blockByLine = payload.blocks.map((b) => ({
      start: b.start_line,
      end: b.end_line,
      id: b.id,
    }));
    this.highlighter.render(payload, activeSummaryId);
    if (scrollRatio > 0) {
      this.setScrollRatio(scrollRatio);
    }
  }

  /** 相对路径 <img> 经 asset 协议解析为本地文件 URL。 */
  private resolveLocalImages(payload: DocumentPayload): void {
    void import("@tauri-apps/api/core").then(({ convertFileSrc }) => {
      const docDir = payload.doc_path
        .split("\\")
        .join("/")
        .split("/")
        .slice(0, -1)
        .join("/");
      this.container.querySelectorAll("img[src]").forEach((img) => {
        const el = img as HTMLImageElement;
        const src = el.getAttribute("src") ?? "";
        if (!src || /^(asset:|data:|https?:|blob:|\/)/i.test(src)) return;
        const clean = src.split("?")[0];
        const joined = `${docDir}/${clean.split("\\").join("/")}`;
        el.src = convertFileSrc(joined);
      });
    });
  }

  applyActive(payload: DocumentPayload, activeSummaryId: string | null): void {
    this.highlighter.setActive(payload, activeSummaryId);
  }

  clear(): void {
    this.container.innerHTML = "";
    this.blockByLine = [];
    this.empty.style.display = "";
    this.scroller.style.display = "none";
  }

  scrollRatio(): number {
    const max = this.scroller.scrollHeight - this.scroller.clientHeight;
    return max > 0 ? this.scroller.scrollTop / max : 0;
  }

  setScrollRatio(ratio: number): void {
    const max = this.scroller.scrollHeight - this.scroller.clientHeight;
    if (max > 0) {
      this.scroller.scrollTop = ratio * max;
    }
  }

  /** 重选模式。 */
  enterSelectMode(itemId: string): void {
    this.highlighter.enterSelectMode(itemId);
  }

  exitSelectMode(): void {
    this.highlighter.exitSelectMode();
  }

  get isSelecting(): boolean {
    return this.highlighter.isSelecting;
  }

  /** Blocks currently selected in re-selection mode. */
  getSelection(): string[] {
    return this.highlighter.currentSelection;
  }

  /** 滚动容器（供外部挂 scroll 监听）。 */
  get scrollerEl(): HTMLElement {
    return this.scroller;
  }

  /** 编辑模式：定位到块对应的源码行。 */
  blockIdForLine(line: number): string | null {
    for (const b of this.blockByLine) {
      if (line >= b.start && line <= b.end) return b.id;
    }
    return null;
  }
}
