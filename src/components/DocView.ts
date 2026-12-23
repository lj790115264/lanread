/** 原文渲染面板：多文档页签、注入 HTML、托管高亮状态机、处理块点选。 */

import { Highlighter } from "../state/highlighter";
import { highlightCodeIn } from "../highlight";
import { renderDiffBlocksIn } from "../diffview";
import { renderMermaidIn } from "./mermaid";
import type { DocInfo, MappingDoc } from "../types";

export class DocView {
  readonly container: HTMLElement;
  private scroller: HTMLElement;
  private empty: HTMLElement;
  private tabsEl: HTMLElement;
  private highlighter: Highlighter;
  private blockByLine: { start: number; end: number; id: string }[] = [];
  private currentKey: string | null = null;
  /** 点击放大的全屏遮罩（挂 body，构造时 buildLightbox 创建）。 */
  private lightbox!: HTMLElement;
  private lightboxImg!: HTMLImageElement;
  /** lightbox 缩放/平移状态（Ctrl+滚轮缩放、拖动平移）。 */
  private lbZoom = 1;
  private lbPanX = 0;
  private lbPanY = 0;
  private lbPanning = false;
  private lbMoved = false;
  private lbLastX = 0;
  private lbLastY = 0;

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

    this.highlighter = new Highlighter(this.container);
    this.buildLightbox();
  }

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
    void renderMermaidIn(this.container);
    void highlightCodeIn(this.container);
    renderDiffBlocksIn(this.container);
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

  /** 滚动容器（供外部挂 scroll 监听）。 */
  get scrollerEl(): HTMLElement {
    return this.scroller;
  }

  /** 阅读模式：滚动定位到某块并短暂闪烁（悬浮窗跳转）。
   * 代码块有行级高亮层时，额外把高亮行滚进块内视口。 */
  scrollToBlock(blockId: string): void {
    const el = this.container.querySelector<HTMLElement>(`[data-block-id="${blockId}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("lr-jump-flash");
    window.setTimeout(() => el.classList.remove("lr-jump-flash"), 1400);
    if (el.tagName === "PRE") {
      const overlay = el.querySelector<HTMLElement>(".lr-code-overlay");
      if (overlay) {
        el.scrollTop = Math.max(0, overlay.offsetTop - 12);
      }
    }
  }

  /** 编辑模式：定位到块对应的源码行。 */
  blockIdForLine(line: number): string | null {
    for (const b of this.blockByLine) {
      if (line >= b.start && line <= b.end) return b.id;
    }
    return null;
  }

  /** 相对路径 <img> 经 asset 协议解析为本地文件 URL；点击放大查看。 */
  private resolveLocalImages(doc: DocInfo): void {
    void import("@tauri-apps/api/core").then(({ convertFileSrc }) => {
      this.container.querySelectorAll("img[src]").forEach((img) => {
        const el = img as HTMLImageElement;
        const src = el.getAttribute("src") ?? "";
        const local = localImagePath(doc.path, src);
        if (!local) return;
        el.src = convertFileSrc(local);
        el.title = "点击放大查看";
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          this.openLightbox(el.currentSrc || el.src, el.alt);
        });
      });
    });
  }

  /** 点击放大：全屏遮罩 + 等比大图；Ctrl+滚轮缩放、拖动平移，
   * 点击空白处（未拖动时）/ Esc 关闭，右键可复制图片。 */
  private openLightbox(src: string, alt: string): void {
    this.lightboxImg.src = src;
    this.lightboxImg.alt = alt;
    this.lbZoom = 1;
    this.lbPanX = 0;
    this.lbPanY = 0;
    this.applyLightboxTransform();
    this.lightbox.style.display = "";
  }

  private buildLightbox(): void {
    this.lightbox = document.createElement("div");
    this.lightbox.className = "lr-img-lightbox";
    this.lightbox.style.display = "none";
    this.lightboxImg = document.createElement("img");
    this.lightboxImg.title =
      "Ctrl+滚轮缩放，拖动平移，点击空白处关闭；右键可复制图片";
    this.lightbox.appendChild(this.lightboxImg);
    // Ctrl+滚轮缩放（preventDefault 阻止页面级缩放）。
    this.lightbox.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        this.lbZoom = Math.min(8, Math.max(0.2, this.lbZoom * factor));
        this.applyLightboxTransform();
      },
      { passive: false },
    );
    // 拖动平移；位移超过阈值时抑制随后的 click 关闭。
    this.lightbox.addEventListener("pointerdown", (e) => {
      this.lbPanning = true;
      this.lbMoved = false;
      this.lbLastX = e.clientX;
      this.lbLastY = e.clientY;
      this.lightbox.setPointerCapture(e.pointerId);
    });
    this.lightbox.addEventListener("pointermove", (e) => {
      if (!this.lbPanning) return;
      const dx = e.clientX - this.lbLastX;
      const dy = e.clientY - this.lbLastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) this.lbMoved = true;
      this.lbLastX = e.clientX;
      this.lbLastY = e.clientY;
      if (this.lbMoved) {
        this.lbPanX += dx;
        this.lbPanY += dy;
        this.lightbox.classList.add("panning");
        this.applyLightboxTransform();
      }
    });
    this.lightbox.addEventListener("pointerup", () => {
      this.lbPanning = false;
      this.lightbox.classList.remove("panning");
    });
    this.lightbox.addEventListener("click", () => {
      if (!this.lbMoved) this.closeLightbox();
    });
    document.addEventListener("keydown", (e) => {
      // 放大视图开着时 Esc 只关闭它，不冒泡到全局（避免顺带清除导读条目激活）。
      if (e.key === "Escape" && this.lightbox.style.display !== "none") {
        e.stopPropagation();
        this.closeLightbox();
      }
    });
    document.body.appendChild(this.lightbox);
  }

  private applyLightboxTransform(): void {
    this.lightboxImg.style.transform = `translate(${this.lbPanX}px, ${this.lbPanY}px) scale(${this.lbZoom})`;
  }

  private closeLightbox(): void {
    this.lightbox.style.display = "none";
    this.lightboxImg.src = "";
    this.lbZoom = 1;
    this.lbPanX = 0;
    this.lbPanY = 0;
    this.applyLightboxTransform();
  }
}

/** 相对路径 <img> 解析为本地文件绝对路径；外部/绝对协议返回 null。
 * 飞书等导出的文档图片路径带 URL 编码（`image%202.png`），而磁盘文件名
 * 是解码后的形式（`image 2.png`），需先解码再查找；文件名真含字面 `%xx`
 * 且解码失败时保留原样。 */
export function localImagePath(docPath: string, src: string): string | null {
  if (!src || /^(asset:|data:|https?:|blob:|ftp:|file:|\/)/i.test(src)) return null;
  const raw = src.split("?")[0].split("#")[0].split("\\").join("/");
  let path = raw;
  if (raw.includes("%")) {
    try {
      path = decodeURIComponent(raw);
    } catch {
      // 非法百分号序列（字面 % 文件名）——保留原样
    }
  }
  const docDir = docPath.split("\\").join("/").split("/").slice(0, -1).join("/");
  return `${docDir}/${path}`;
}
