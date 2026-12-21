/** 顶部工具栏：打开 / 摘要配对 / 阅读·编辑切换 / 保存 / 冲突横幅。 */

import type { DocumentPayload, ViewMode } from "../types";

export interface ToolbarCallbacks {
  onOpen: () => void;
  onPairSummary: () => void;
  onToggleMode: (mode: ViewMode) => void;
  onSave: () => void;
  onConflictReload: () => void;
  onConflictOverwrite: () => void;
  onDismissConflict: () => void;
  onCopyRegenHint: () => void;
  onNarrowTab?: (tab: "summary" | "doc") => void;
}

export class Toolbar {
  readonly root: HTMLElement;
  private titleEl: HTMLElement;
  private summaryEl: HTMLElement;
  private readBtn: HTMLButtonElement;
  private editBtn: HTMLButtonElement;
  private saveBtn: HTMLButtonElement;
  private dirtyEl: HTMLElement;
  private banner: HTMLElement;
  private narrowTabs: HTMLElement;
  private cb: ToolbarCallbacks;
  private narrow = false;
  private mode: ViewMode = "reading";

  constructor(root: HTMLElement, cb: ToolbarCallbacks) {
    this.root = root;
    this.cb = cb;
    this.root.classList.add("lr-toolbar");

    const openBtn = this.btn("打开", () => this.cb.onOpen(), "打开 Markdown 文档");
    this.readBtn = this.btn("阅读", () => this.cb.onToggleMode("reading"));
    this.editBtn = this.btn("编辑", () => this.cb.onToggleMode("editing"));
    this.saveBtn = this.btn("保存", () => this.cb.onSave(), "写回原文（Ctrl+S）");
    this.saveBtn.classList.add("primary");
    this.dirtyEl = document.createElement("span");
    this.dirtyEl.className = "lr-dirty-dot";
    this.dirtyEl.title = "有未保存的修改";
    this.dirtyEl.style.display = "none";
    const pairBtn = this.btn("配对摘要", () => this.cb.onPairSummary(), "选择对应的 summary.md");
    const regenBtn = this.btn("复制重算提示", () => this.cb.onCopyRegenHint(), "复制失效条目的上下文，交给 AI 重新生成摘要");

    this.titleEl = document.createElement("span");
    this.titleEl.className = "lr-title";
    this.summaryEl = document.createElement("span");
    this.summaryEl.className = "lr-subtitle";

    const seg = document.createElement("div");
    seg.className = "lr-seg";
    seg.append(this.readBtn, this.editBtn);

    this.root.append(
      openBtn,
      this.titleEl,
      this.summaryEl,
      seg,
      this.dirtyEl,
      this.saveBtn,
      pairBtn,
      regenBtn,
    );

    // 窄屏 Segmented Control（阅读 / 编辑之外的第三态：总结）。
    this.narrowTabs = document.createElement("div");
    this.narrowTabs.className = "lr-narrow-tabs";
    const tabSummary = this.btn("AI 总结", () => this.cb.onNarrowTab?.("summary"));
    const tabDoc = this.btn("原文", () => this.cb.onNarrowTab?.("doc"));    this.narrowTabs.append(tabSummary, tabDoc);
    this.narrowTabs.style.display = "none";
    this.root.insertAdjacentElement("afterend", this.narrowTabs);

    // 冲突横幅。
    this.banner = document.createElement("div");
    this.banner.className = "lr-conflict-banner";
    this.banner.style.display = "none";
    this.banner.innerHTML =
      '<span>⚠ 文件已被外部修改</span><span class="lr-banner-actions"></span>';
    const actions = this.banner.querySelector(".lr-banner-actions")!;
    actions.append(
      this.btn("放弃我的修改并刷新", () => this.cb.onConflictReload()),
      this.btn("以我的版本覆盖", () => this.cb.onConflictOverwrite(), undefined, "danger"),
      this.btn("稍后处理", () => this.cb.onDismissConflict()),
    );
    this.root.insertAdjacentElement("afterend", this.banner);
  }

  onNarrowTab: ((tab: "summary" | "doc") => void) | null = null;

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

  setMode(mode: ViewMode): void {
    this.mode = mode;
    this.readBtn.classList.toggle("on", mode === "reading");
    this.editBtn.classList.toggle("on", mode === "editing");
  }

  get currentMode(): ViewMode {
    return this.mode;
  }

  setDirty(dirty: boolean): void {
    this.dirtyEl.style.display = dirty ? "" : "none";
  }

  setSaving(saving: boolean): void {
    this.saveBtn.disabled = saving;
    this.saveBtn.textContent = saving ? "保存中…" : "保存";
  }

  setNarrow(narrow: boolean): void {
    this.narrow = narrow;
    // 窄屏：精简工具栏，显示标签页。
    this.root.classList.toggle("narrow", narrow);
    this.narrowTabs.style.display = narrow ? "" : "none";
  }

  narrowTab(tab: "summary" | "doc"): void {
    this.narrowTabs.querySelectorAll("button").forEach((b, i) => {
      b.classList.toggle("on", (i === 0) === (tab === "summary"));
    });
  }

  showConflict(show: boolean): void {
    this.banner.style.display = show ? "" : "none";
  }

  get isNarrow(): boolean {
    return this.narrow;
  }
}
