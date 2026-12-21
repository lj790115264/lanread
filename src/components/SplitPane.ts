/** 可拖拽分屏 + 窄屏 Segmented Control（design §5.3）。 */

import type { UiState } from "../types";

const MIN_LEFT = 260;
const MIN_RIGHT = 360;

export interface SplitPaneHandles {
  summaryPane: HTMLElement;
  docPane: HTMLElement;
  editorPane: HTMLElement;
}

export class SplitPane {
  private dragging = false;
  private ratio: number;
  private divider: HTMLElement;

  constructor(
    private root: HTMLElement,
    initialRatio: number,
    private onRatio: (ratio: number) => void,
    private onNarrow: (narrow: boolean) => void,
  ) {
    this.ratio = Math.min(0.8, Math.max(0.15, initialRatio));
    this.divider = this.buildDivider();
    this.build();
    this.apply();
    window.addEventListener("resize", () => this.apply());
  }

  private buildDivider(): HTMLElement {
    const divider = document.createElement("div");
    divider.className = "lr-divider";
    divider.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      divider.setPointerCapture(e.pointerId);
      document.body.classList.add("lr-dragging");
    });
    divider.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const rect = this.root.getBoundingClientRect();
      const ratio = (e.clientX - rect.left) / rect.width;
      const minLeft = MIN_LEFT / rect.width;
      const minRight = MIN_RIGHT / rect.width;
      this.ratio = Math.min(1 - minRight, Math.max(minLeft, ratio));
      this.apply();
    });
    divider.addEventListener("pointerup", () => {
      this.dragging = false;
      document.body.classList.remove("lr-dragging");
      this.onRatio(this.ratio);
    });
    divider.addEventListener("dblclick", () => {
      this.ratio = 0.38;
      this.apply();
      this.onRatio(this.ratio);
    });
    return divider;
  }

  private build(): void {
    this.root.classList.add("lr-split");
  }

  panes(summary: HTMLElement, doc: HTMLElement, editor: HTMLElement): SplitPaneHandles {
    summary.classList.add("lr-pane-summary");
    doc.classList.add("lr-pane-doc");
    editor.classList.add("lr-pane-editor");
    // 分割线插在左栏与右栏之间（构造时 root 可能已含全部面板）。
    summary.insertAdjacentElement("afterend", this.divider);
    this.apply();
    return { summaryPane: summary, docPane: doc, editorPane: editor };
  }

  apply(): void {
    const narrow = this.root.clientWidth < 900;
    this.root.classList.toggle("lr-narrow", narrow);
    this.onNarrow(narrow);
    this.root.style.setProperty("--summary-ratio", String(this.ratio));
    this.root.style.setProperty("--summary-min", `${MIN_LEFT}px`);
    this.root.style.setProperty("--doc-min", `${MIN_RIGHT}px`);
  }

  setRatio(ratio: number): void {
    this.ratio = Math.min(0.8, Math.max(0.15, ratio));
    this.apply();
  }

  currentRatio(): number {
    return this.ratio;
  }

  uiStatePatch(): Partial<UiState> {
    return { split_ratio: this.ratio };
  }
}
