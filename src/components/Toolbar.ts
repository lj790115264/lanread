/** 顶部工具栏：打开 / 刷新 / 摘要配对 / 笔记开关 / 冲突横幅。 */

import type { DocumentPayload } from "../types";

export type NarrowTab = "notes" | "summary" | "doc";

export interface ToolbarCallbacks {
  onOpen: () => void;
  onRefresh: () => void;
  onDismissConflict: () => void;
  /** 笔记栏显隐开关（偏好持久化在 ui_state）。 */
  onToggleNotes?: () => void;
}

export class Toolbar {
  readonly root: HTMLElement;
  private titleEl: HTMLElement;
  private summaryEl: HTMLElement;
  private notesBtn: HTMLButtonElement;
  private narrowTabs: HTMLElement;
  private banner: HTMLElement;
  private cb: ToolbarCallbacks;
  private narrow = false;

  constructor(root: HTMLElement, cb: ToolbarCallbacks) {
    this.root = root;
    this.cb = cb;
    this.root.classList.add("lr-toolbar");

    const openBtn = this.btn("打开", () => this.cb.onOpen(), "打开 Markdown 文档");
    const refreshBtn = this.btn("刷新", () => this.cb.onRefresh(), "重新加载当前文档与摘要（F5）");
    this.notesBtn = this.btn("笔记", () => this.cb.onToggleNotes?.(), "显示/隐藏个人笔记栏");

    this.titleEl = document.createElement("span");
    this.titleEl.className = "lr-title";
    this.summaryEl = document.createElement("span");
    this.summaryEl.className = "lr-subtitle";

    this.root.append(
      openBtn,
      refreshBtn,
      this.titleEl,
      this.summaryEl,
      this.notesBtn,
    );

    // 窄屏 Segmented Control（顺序与三栏布局一致：笔记 | AI 总结 | 原文）。
    // 回调走类属性 this.onNarrowTab（main.ts 以属性赋值方式接线）。
    this.narrowTabs = document.createElement("div");
    this.narrowTabs.className = "lr-narrow-tabs";
    const tabNotes = this.btn("我的笔记", () => this.onNarrowTab?.("notes"));
    const tabSummary = this.btn("AI 总结", () => this.onNarrowTab?.("summary"));
    const tabDoc = this.btn("原文", () => this.onNarrowTab?.("doc"));
    tabNotes.dataset.tab = "notes";
    tabSummary.dataset.tab = "summary";
    tabDoc.dataset.tab = "doc";
    this.narrowTabs.append(tabNotes, tabSummary, tabDoc);
    this.narrowTabs.style.display = "none";
    this.root.insertAdjacentElement("afterend", this.narrowTabs);

    // 冲突横幅（外部修改后提示可刷新）。
    this.banner = document.createElement("div");
    this.banner.className = "lr-conflict-banner";
    this.banner.style.display = "none";
    this.banner.innerHTML =
      '<span>⚠ 文件已被外部修改</span><span class="lr-banner-actions"></span>';
    const actions = this.banner.querySelector(".lr-banner-actions")!;
    actions.append(this.btn("知道了", () => this.cb.onDismissConflict()));
    this.root.insertAdjacentElement("afterend", this.banner);
  }

  onNarrowTab: ((tab: NarrowTab) => void) | null = null;

  private btn(
    label: string,
    onClick: () => void,
    title?: string,
    extra?: string,
  ): HTMLButtonElement {
    const b = document.createElement("button");
    b.className = "lr-btn" + (extra ? ` ${extra}` : "");
    b.textContent = label;
    if (title) b.title = title;
    b.addEventListener("click", onClick);
    return b;
  }

  setPayload(payload: DocumentPayload | null): void {
    if (!payload) {
      this.titleEl.textContent = "";
      this.summaryEl.textContent = "";
      return;
    }
    const primary = payload.docs[0];
    const name = primary
      ? primary.path.split("\\").join("/").split("/").pop() ?? primary.path
      : "";
    this.titleEl.textContent = name;
    this.titleEl.title = primary?.path ?? "";
    this.summaryEl.textContent = payload.summary_exists
      ? payload.docs.length > 1
        ? `已配对摘要 · ${payload.docs.length} 篇来源`
        : "已配对摘要"
      : "未配对摘要";
  }

  /** 笔记开关的激活态。 */
  setNotesOn(on: boolean): void {
    this.notesBtn.classList.toggle("on", on);
  }

  /** 无配对摘要时禁用笔记开关。 */
  setNotesAvailable(available: boolean): void {
    this.notesBtn.disabled = !available;
    this.notesBtn.title = available
      ? "显示/隐藏个人笔记栏"
      : "配对导读后才能使用笔记栏";
  }

  setNarrow(narrow: boolean): void {
    this.narrow = narrow;
    this.root.classList.toggle("narrow", narrow);
    this.narrowTabs.style.display = narrow ? "" : "none";
  }

  narrowTab(tab: NarrowTab): void {
    this.narrowTabs.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("on", (b as HTMLElement).dataset.tab === tab);
    });
  }

  showConflict(show: boolean): void {
    this.banner.style.display = show ? "" : "none";
  }

  get isNarrow(): boolean {
    return this.narrow;
  }
}
