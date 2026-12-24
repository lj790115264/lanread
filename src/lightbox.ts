/**
 * 全屏查看器（Lightbox）：图片与 Mermaid SVG 通用。
 * Ctrl+滚轮缩放（0.2–8x）、拖动平移、点击空白 / Esc 关闭；
 * lightbox 打开时 Esc 不冒泡到全局（避免顺带清除导读激活）。
 * 模块级单例：DocView（原文图片）与两个阅读面板（mermaid 图）共用。
 */

export class Lightbox {
  readonly root: HTMLElement;
  private stage: HTMLElement;
  private zoom = 1;
  private panX = 0;
  private panY = 0;
  private panning = false;
  private moved = false;
  private lastX = 0;
  private lastY = 0;

  constructor() {
    this.root = document.createElement("div");
    this.root.className = "lr-lightbox";
    this.root.style.display = "none";
    this.stage = document.createElement("div");
    this.stage.className = "lr-lightbox-stage";
    this.root.appendChild(this.stage);

    // Ctrl+滚轮缩放（preventDefault 阻止页面级缩放）。
    this.root.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
        this.zoom = Math.min(8, Math.max(0.2, this.zoom * factor));
        this.applyTransform();
      },
      { passive: false },
    );

    // 拖动平移；位移超过阈值时抑制随后的 click 关闭。
    this.root.addEventListener("pointerdown", (e) => {
      this.panning = true;
      this.moved = false;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.root.setPointerCapture(e.pointerId);
    });
    this.root.addEventListener("pointermove", (e) => {
      if (!this.panning) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) this.moved = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      if (this.moved) {
        this.panX += dx;
        this.panY += dy;
        this.root.classList.add("panning");
        this.applyTransform();
      }
    });
    this.root.addEventListener("pointerup", () => {
      this.panning = false;
      this.root.classList.remove("panning");
    });
    this.root.addEventListener("click", () => {
      if (!this.moved) this.close();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) {
        e.stopPropagation();
        this.close();
      }
    });
    document.body.appendChild(this.root);
  }

  get isOpen(): boolean {
    return this.root.style.display !== "none";
  }

  /** 显示一张图片（原文栏截图等）。 */
  openWithImage(src: string, alt: string): void {
    this.stage.innerHTML = "";
    const img = document.createElement("img");
    img.src = src;
    img.alt = alt;
    img.title = "Ctrl+滚轮缩放，拖动平移，点击空白处关闭；右键可复制图片";
    this.stage.appendChild(img);
    this.resetAndShow();
  }

  /** 显示一个节点（深拷贝；用于 mermaid SVG 等非图片内容）。
   * 覆盖 mermaid 写入的内联 max-width（原容器宽度），让 SVG 在查看器里
   * 尽量放大；其余内联样式保留（内部节点渲染依赖它们）。 */
  openWithNode(node: Element): void {
    this.stage.innerHTML = "";
    const clone = node.cloneNode(true) as HTMLElement;
    clone.style.maxWidth = "min(92vw, 1400px)";
    clone.style.width = "100%";
    clone.setAttribute("title", "Ctrl+滚轮缩放，拖动平移，点击空白处关闭");
    this.stage.appendChild(clone);
    this.resetAndShow();
  }

  close(): void {
    this.root.style.display = "none";
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
  }

  private resetAndShow(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.applyTransform();
    this.root.style.display = "";
  }

  private applyTransform(): void {
    const content = this.stage.firstElementChild as HTMLElement | null;
    if (content) {
      content.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.zoom})`;
    }
  }
}

/** 模块级单例：全应用共享一个查看器实例。 */
export const appLightbox = new Lightbox();

/** 把 root 内的 mermaid 图接上"点击放大"（事件委托，DOM 重建不影响）。 */
export function wireMermaidClicks(root: HTMLElement, lightbox: Lightbox): void {
  if (root.dataset.lbMermaidWired === "1") return;
  root.dataset.lbMermaidWired = "1";
  root.addEventListener("click", (e) => {
    const target = e.target as Element;
    if (target.closest(".lr-lightbox")) return;
    const wrap = target.closest(".lr-mermaid");
    if (!wrap) return;
    const svg = wrap.querySelector("svg");
    if (!svg) return;
    e.stopPropagation();
    lightbox.openWithNode(svg);
  });
}
