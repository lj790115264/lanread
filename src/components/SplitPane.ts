/** 可拖拽分屏（我的笔记 | 导读 | 原文）+ 窄屏 Segmented Control（design §5.3）。 */

import type { UiState } from "../types";

const MIN_NOTES = 220;
const MIN_SUMMARY = 260;
const MIN_DOC = 360;
const MAX_NOTES_RATIO = 0.6;

export interface SplitPaneHandles {
  notesPane: HTMLElement;
  summaryPane: HTMLElement;
  docPane: HTMLElement;
  editorPane: HTMLElement;
}

export class SplitPane {
  private dragging: "notes" | "summary" | null = null;
  /** 按下时刻的鼠标 X 与面板宽度：拖动中宽度 = 按下宽度 + 鼠标位移。 */
  private dragStartX = 0;
  private dragStartWidth = 0;
  private ratio: number;
  private notesRatio: number;
  private notesDivider: HTMLElement;
  private summaryDivider: HTMLElement;
  private summaryPane: HTMLElement | null = null;

  constructor(
    private root: HTMLElement,
    initialRatio: number,
    initialNotesRatio: number,
    private onRatio: (ratio: number) => void,
    private onNotesRatio: (ratio: number) => void,
    private onNarrow: (narrow: boolean) => void,
  ) {
    this.ratio = Math.min(0.8, Math.max(0.15, initialRatio));
    this.notesRatio = Math.min(MAX_NOTES_RATIO, Math.max(0.1, initialNotesRatio));
    this.notesDivider = this.buildDivider("notes");
    this.summaryDivider = this.buildDivider("summary");
    this.build();
    this.apply();
    window.addEventListener("resize", () => this.apply());
  }

  private buildDivider(kind: "notes" | "summary"): HTMLElement {
    const divider = document.createElement("div");
    divider.className =
      kind === "notes" ? "lr-divider lr-divider-notes" : "lr-divider lr-divider-summary";
    divider.addEventListener("pointerdown", (e) => {
      this.dragging = kind;
      divider.setPointerCapture(e.pointerId);
      document.body.classList.add("lr-dragging");
      // 记录按下时刻的面板宽度与鼠标位置：拖动中宽度 = 按下宽度 + 鼠标位移。
      // 参考点全部取按下时刻的固定值，不依赖移动中的 DOM 位置（分割线本身
      // 会动，用它做参考会逐帧累积反向误差，越拖越"钝"）。
      const dividerLeft = divider.getBoundingClientRect().left;
      this.dragStartX = e.clientX;
      if (kind === "notes") {
        const rootLeft = this.root.getBoundingClientRect().left;
        this.dragStartWidth = dividerLeft - rootLeft;
      } else {
        const summaryLeft = this.summaryPane
          ? this.summaryPane.getBoundingClientRect().left
          : dividerLeft;
        this.dragStartWidth = dividerLeft - summaryLeft;
      }
    });
    divider.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const rect = this.root.getBoundingClientRect();
      const net = rect.width - 10; // 与 CSS calc((100% - 10px) * ratio) 分母一致
      const width = this.dragStartWidth + (e.clientX - this.dragStartX);
      if (this.dragging === "notes") {
        // 上限给导读/原文留出最小宽度。
        const maxNotesWidth = net * (1 - this.ratio) - MIN_DOC;
        this.notesRatio = Math.min(
          MAX_NOTES_RATIO,
          Math.max(MIN_NOTES / net, Math.min(maxNotesWidth, width) / net),
        );
        this.apply();
      } else {
        const notesWidth = net * this.notesRatio;
        const minSummary = MIN_SUMMARY / net;
        const maxSummary = (rect.width - notesWidth - MIN_DOC) / net - 0.01;
        this.ratio = Math.min(maxSummary, Math.max(minSummary, width / net));
        this.apply();
      }
    });
    divider.addEventListener("pointerup", () => {
      const kind = this.dragging;
      this.dragging = null;
      document.body.classList.remove("lr-dragging");
      if (kind === "notes") this.onNotesRatio(this.notesRatio);
      else if (kind === "summary") this.onRatio(this.ratio);
    });
    divider.addEventListener("dblclick", () => {
      if (kind === "notes") {
        this.notesRatio = 0.24;
        this.apply();
        this.onNotesRatio(this.notesRatio);
      } else {
        this.ratio = 0.38;
        this.apply();
        this.onRatio(this.ratio);
      }
    });
    return divider;
  }

  private build(): void {
    this.root.classList.add("lr-split");
  }

  panes(notes: HTMLElement, summary: HTMLElement, doc: HTMLElement, editor: HTMLElement): SplitPaneHandles {
    notes.classList.add("lr-pane-notes");
    summary.classList.add("lr-pane-summary");
    doc.classList.add("lr-pane-doc");
    editor.classList.add("lr-pane-editor");
    // 分割线：笔记|导读、导读|原文（构造时 root 可能已含全部面板）。
    notes.insertAdjacentElement("afterend", this.notesDivider);
    summary.insertAdjacentElement("afterend", this.summaryDivider);
    this.summaryPane = summary;
    this.apply();
    return { notesPane: notes, summaryPane: summary, docPane: doc, editorPane: editor };
  }

  apply(): void {
    const narrow = this.root.clientWidth < 900;
    this.root.classList.toggle("lr-narrow", narrow);
    this.onNarrow(narrow);
    // 两根分割线占 10px；比例均以净宽为分母。
    this.root.style.setProperty("--notes-ratio", String(this.notesRatio));
    this.root.style.setProperty("--summary-ratio", String(this.ratio));
    this.root.style.setProperty("--notes-min", `${MIN_NOTES}px`);
    this.root.style.setProperty("--summary-min", `${MIN_SUMMARY}px`);
    this.root.style.setProperty("--doc-min", `${MIN_DOC}px`);
  }

  setRatio(ratio: number): void {
    this.ratio = Math.min(0.8, Math.max(0.15, ratio));
    this.apply();
  }

  setNotesRatio(ratio: number): void {
    this.notesRatio = Math.min(MAX_NOTES_RATIO, Math.max(0.1, ratio));
    this.apply();
  }

  currentRatio(): number {
    return this.ratio;
  }

  currentNotesRatio(): number {
    return this.notesRatio;
  }

  uiStatePatch(): Partial<UiState> {
    return { split_ratio: this.ratio, notes_ratio: this.notesRatio };
  }
}
