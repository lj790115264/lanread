/** 原文渲染面板：多文档页签、注入 HTML、托管高亮状态机、处理块点选。 */

import { Highlighter } from "../state/highlighter";
import type { DocInfo, MappingDoc } from "../types";

export class DocView {
  readonly container: HTMLElement;
  private scroller: HTMLElement;
  private empty: HTMLElement;
  private tabsEl: HTMLElement;
  private highlighter: Highlighter;
  private blockByLine: { start: number; end: number; id: string }[] = [];
  private currentKey: string | null = null;

  constructor(root: HTMLElement) {
    this.container = document.createElement("div");
    this.container.className = "lr-doc-content";
    this.tabsEl = document.createElement("div");
    this.tabsEl.className = "lr-doc-tabs";
    this.tabsEl.style.display = "none";
    this.scroller = document.createElement("div");
    this.scroller.className = "lr-doc-scroller";
    this.empty = document.createElement("div");
    this.empty.className = "lr-empty";
    this.empty.textContent = "打开一个 Markdown 文档开始阅读";
    root.appendChild(this.empty);
    root.appendChild(this.tabsEl);
    root.appendChild(this.scroller);
    this.scroller.appendChild(this.container);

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
  onSwitchDoc: ((key: string) => void) | null = null;

  /** 多文档页签（单文档时隐藏）。 */
  setDocTabs(docs: DocInfo[], activeKey: string): void {
    this.tabsEl.style.display = docs.length > 1 ? "" : "none";
    this.tabsEl.innerHTML = "";
    for (const doc of docs) {
      const tab = document.createElement("button");
      tab.className = "lr-doc-tab" + (doc.key === activeKey ? " on" : "");
      tab.textContent = doc.key;
      tab.title = doc.path;
      tab.addEventListener("click", () => this.onSwitchDoc?.(doc.key));
      this.tabsEl.appendChild(tab);
    }
  }

  /** 渲染某一篇来源文档并应用高亮。 */
  renderDoc(doc: DocInfo, mapping: MappingDoc, activeSummaryId: string | null, docKey: string): void {
    this.empty.style.display = "none";
    this.scroller.style.display = "";
    const scrollRatio = this.currentKey === docKey ? this.scrollRatio() : 0;
    this.currentKey = docKey;
    this.container.innerHTML = doc.html;
    this.resolveLocalImages(doc);
    this.blockByLine = doc.blocks.map((b) => ({
      start: b.start_line,
      end: b.end_line,
      id: b.id,
    }));
    this.highlighter.render({ blocks: doc.blocks, mapping }, activeSummaryId, docKey);
    if (scrollRatio > 0) {
      this.setScrollRatio(scrollRatio);
    }
  }

  applyActive(doc: DocInfo, mapping: MappingDoc, activeSummaryId: string | null, docKey: string): void {
    this.highlighter.setActive({ blocks: doc.blocks, mapping }, activeSummaryId, docKey);
  }

  clear(): void {
    this.container.innerHTML = "";
    this.blockByLine = [];
    this.currentKey = null;
    this.empty.style.display = "";
    this.scroller.style.display = "none";
  }

  scrollRatio(): number {
    const max = this.scroller.scrollHeight - this.scroller.clientHeight;
    return max > 0 ? this.scroller.scrollTop / max : 0;
  }

  setScrollRatio(ratio: number): void {
    const max = this.scroller.scrollHeight - this.scroller.clientHeight;
    if (max > 0) this.scroller.scrollTop = ratio * max;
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

  /** 相对路径 <img> 经 asset 协议解析为本地文件 URL。 */
  private resolveLocalImages(doc: DocInfo): void {
    void import("@tauri-apps/api/core").then(({ convertFileSrc }) => {
      const docDir = doc.path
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
}
