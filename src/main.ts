/** Lanread entry: wires toolbar, split panes, panels, editor, IPC events. */

import "./styles/base.css";
import "./styles/notes.css";
import "./styles/highlight.css";

import { open as openFileDialog } from "@tauri-apps/plugin-dialog";

import * as api from "./api";
import { DocView } from "./components/DocView";
import { SourceEditor } from "./components/SourceEditor";
import { SplitPane } from "./components/SplitPane";
import { SummaryPanel } from "./components/SummaryPanel";
import { Toolbar } from "./components/Toolbar";
import { Store } from "./state/store";
import type { DocumentPayload, ViewMode } from "./types";

type NarrowTab = "summary" | "doc";

function buildRegenHint(payload: DocumentPayload): string {
  const stale = payload.mapping.items.filter((i) =>
    i.sources.some((s) => s.status === "stale" || s.status === "drifted"),
  );
  if (stale.length === 0) return "";
  const lines: string[] = [
    "以下总结条目的锚点已失效或漂移，请根据源文档为每个条目重新给出 [¶](lanread://L起始-L结束) 锚点：",
    "",
  ];
  stale.forEach((item) => {
    const idx = payload.mapping.items.findIndex((i) => i.id === item.id) + 1;
    lines.push(`- 条目 S${idx}：${item.summary}`);
    for (const src of item.sources) {
      const block = payload.blocks.find((b) => b.id === src.block_id);
      const where = block
        ? `原锚点 ${src.anchor_lines}，现状 ${src.status}，原文行 ${block.start_line}-${block.end_line}`
        : `原锚点 ${src.anchor_lines}，现状 ${src.status}，对应块已不存在`;
      lines.push(`  - ${where}`);
    }
  });
  lines.push("");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const store = new Store();
  const appRoot = document.getElementById("app")!;

  // --- Layout skeleton -----------------------------------------------------
  const toolbarRoot = document.createElement("header");
  const splitRoot = document.createElement("main");
  appRoot.append(toolbarRoot, splitRoot);

  const summaryRoot = document.createElement("aside");
  const docRoot = document.createElement("section");
  const editorRoot = document.createElement("section");
  splitRoot.append(summaryRoot, docRoot, editorRoot);

  let narrowTab: NarrowTab = "summary";
  let saving = false;

  // --- Components ----------------------------------------------------------
  const summaryPanel = new SummaryPanel(summaryRoot, {
    onItemClick: (itemId) => toggleActive(itemId),
    onTogglePin: async (itemId, pinned) => {
      await api.togglePin(itemId, pinned);
      const payload = store.get().payload;
      const item = payload?.mapping.items.find((i) => i.id === itemId);
      if (payload && item) {
        item.pinned = pinned;
        summaryPanel.render(payload, store.get().activeSummaryId);
        docView.applyActive(payload, store.get().activeSummaryId);
      }
    },
    onStartSelect: (itemId) => enterSelectMode(itemId),
    onPairSummary: () => void pickAndPairSummary(),
  });

  const docView = new DocView(docRoot);
  docView.onBlankClick = () => setActive(null);
  docView.onViewBadge = (itemId) => summaryPanel.showViewportBadge(itemId);

  const editor = new SourceEditor(editorRoot, {
    onDirtyChange: (dirty) => {
      store.set({ docDirty: dirty });
      toolbar.setDirty(dirty);
    },
    onSaveRequest: () => void saveDocument(false),
  });

  const toolbar = new Toolbar(toolbarRoot, {
    onOpen: () => void pickAndOpen(),
    onPairSummary: () => void pickAndPairSummary(),
    onToggleMode: (mode) => switchMode(mode),
    onSave: () => void saveDocument(false),
    onConflictReload: () => resolveConflict(),
    onConflictOverwrite: () => void saveDocument(true),
    onDismissConflict: () => toolbar.showConflict(false),
    onCopyRegenHint: () => void copyRegenHint(),
  });
  toolbar.setMode("reading");
  toolbar.onNarrowTab = (tab) => {
    narrowTab = tab;
    applyNarrowVisibility();
  };

  const split = new SplitPane(
    splitRoot,
    0.38,
    (ratio) => {
      const payload = store.get().payload;
      if (payload) {
        void api
          .saveUiState({ ...payload.mapping.ui_state, split_ratio: ratio })
          .catch(() => {});
      }
    },
    (narrow) => {
      toolbar.setNarrow(narrow);
      store.set({ narrow });
      applyNarrowVisibility();
    },
  );
  split.panes(summaryRoot, docRoot, editorRoot);

  // --- Helpers -------------------------------------------------------------
  function applyPayload(payload: DocumentPayload, opts?: { force?: boolean }): void {
    store.applyPayload(payload, opts);
    const s = store.get();
    if (s.pendingPayload) {
      toolbar.showConflict(true);
      return;
    }
    toolbar.showConflict(false);
    toolbar.setPayload(payload);
    summaryPanel.render(payload, s.activeSummaryId);
    docView.render(payload, s.activeSummaryId);
    if (s.viewMode === "editing") {
      void editor.show(payload.content);
    } else {
      editor.hide();
    }
    // Restore saved cursors for this document.
    summaryPanel.setScrollRatio(payload.mapping.ui_state.summary_scroll_ratio);
    docView.setScrollRatio(payload.mapping.ui_state.doc_scroll_ratio);
  }

  function setActive(itemId: string | null): void {
    store.set({ activeSummaryId: itemId });
    const payload = store.get().payload;
    if (!payload) return;
    docView.applyActive(payload, itemId);
    summaryPanel.render(payload, itemId);
    void api
      .saveUiState({ ...payload.mapping.ui_state, last_active_summary_id: itemId })
      .catch(() => {});
  }

  function toggleActive(itemId: string): void {
    if (store.get().viewMode === "editing") {
      // 编辑态：定位源码行（阅读态仍不做强制滚动）。
      const payload = store.get().payload;
      const item = payload?.mapping.items.find((i) => i.id === itemId);
      const first = item?.sources.find((s) => s.block_id);
      const block =
        first && payload ? payload.blocks.find((b) => b.id === first.block_id) : undefined;
      if (payload && block) {
        void editor.show(payload.content).then(() => {
          void editor.scrollToLines(block.start_line, block.end_line);
        });
      }
      return;
    }
    setActive(store.get().activeSummaryId === itemId ? null : itemId);
  }

  function enterSelectMode(itemId: string): void {
    setActive(null);
    store.set({ selectingFor: itemId });
    docView.enterSelectMode(itemId);
    alert(
      "重选模式：在右侧原文中点击要绑定的段落（可多选），按 Ctrl+Enter 确认，Esc 取消。",
    );
  }

  async function commitSelection(itemId: string, blockIds: string[]): Promise<void> {
    try {
      const payload = await api.overrideSources(itemId, blockIds);
      docView.exitSelectMode();
      store.set({ selectingFor: null });
      applyPayload(payload, { force: true });
      setActive(itemId);
    } catch (err) {
      const e = err as { message?: string };
      alert(`重选失败：${e?.message ?? String(err)}`);
    }
  }

  function switchMode(mode: ViewMode): void {
    store.set({ viewMode: mode });
    toolbar.setMode(mode);
    const payload = store.get().payload;
    if (!payload) {
      applyNarrowVisibility();
      return;
    }
    if (mode === "editing") {
      splitRoot.classList.add("lr-editing");
      void editor.show(payload.content);
    } else {
      splitRoot.classList.remove("lr-editing");
      editor.hide();
    }
    applyNarrowVisibility();
    void api
      .saveUiState({ ...payload.mapping.ui_state, view_mode: mode })
      .catch(() => {});
  }

  function applyNarrowVisibility(): void {
    const narrow = store.get().narrow;
    const editing = store.get().viewMode === "editing";
    if (!narrow) {
      summaryRoot.style.display = editing ? "none" : "";
      docRoot.style.display = "";
      editorRoot.style.display = editing ? "" : "none";
      return;
    }
    if (editing) {
      summaryRoot.style.display = "none";
      docRoot.style.display = "none";
      editorRoot.style.display = "";
      return;
    }
    editorRoot.style.display = "none";
    if (narrowTab === "summary") {
      summaryRoot.style.display = "";
      docRoot.style.display = "none";
    } else {
      summaryRoot.style.display = "none";
      docRoot.style.display = "";
    }
    toolbar.narrowTab(narrowTab);
  }

  async function saveDocument(force: boolean): Promise<void> {
    const s = store.get();
    if (!s.payload || saving) return;
    if (!editor.isReady || (!s.docDirty && !force)) return;
    saving = true;
    toolbar.setSaving(true);
    try {
      const base = s.editorBaseHash ?? s.payload.doc_hash;
      const outcome = await api.saveDocument(editor.content(), base, force);
      editor.markClean();
      toolbar.setDirty(false);
      toolbar.showConflict(false);
      applyPayload(outcome.payload, { force: true });
    } catch (err) {
      const e = err as { code?: string; message?: string };
      if (e?.code === "conflict") {
        toolbar.showConflict(true);
      } else {
        alert(`保存失败：${e?.message ?? String(err)}`);
      }
    } finally {
      saving = false;
      toolbar.setSaving(false);
    }
  }

  function resolveConflict(): void {
    const pending = store.get().pendingPayload;
    if (!pending) {
      toolbar.showConflict(false);
      return;
    }
    // 放弃我的修改：丢弃编辑缓冲，采用磁盘新状态。
    editor.markClean();
    toolbar.setDirty(false);
    applyPayload(pending, { force: true });
    toolbar.showConflict(false);
  }

  async function copyRegenHint(): Promise<void> {
    const payload = store.get().payload;
    if (!payload) return;
    const hint = buildRegenHint(payload);
    if (!hint) {
      alert("当前没有失效或漂移的条目。");
      return;
    }
    try {
      await navigator.clipboard.writeText(hint);
      alert("重算提示已复制。交给 AI 重新生成摘要并保存后，Lanread 会自动重新导入。");
    } catch {
      alert("复制失败，请手动复制。");
    }
  }

  async function pickAndOpen(): Promise<void> {
    const path = await openFileDialog({
      multiple: false,
      filters: [{ name: "Markdown", extensions: ["md", "markdown"] }],
    });
    if (path) await openPath(path);
  }

  async function openPath(path: string): Promise<void> {
    try {
      const payload = await api.openDocument(path);
      applyPayload(payload, { force: true });
      const ui = payload.mapping.ui_state;
      split.setRatio(ui.split_ratio);
      if (ui.view_mode === "editing") switchMode("editing");
    } catch (err) {
      const e = err as { message?: string };
      alert(`打开失败：${e?.message ?? String(err)}`);
    }
  }

  async function pickAndPairSummary(): Promise<void> {
    const path = await openFileDialog({
      multiple: false,
      filters: [{ name: "Lanread 摘要", extensions: ["md"] }],
    });
    if (!path) return;
    try {
      const payload = await api.pairSummary(path);
      applyPayload(payload, { force: true });
    } catch (err) {
      const e = err as { message?: string };
      alert(`配对失败：${e?.message ?? String(err)}`);
    }
  }

  // --- Global keys ---------------------------------------------------------
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (docView.isSelecting) {
        docView.exitSelectMode();
        store.set({ selectingFor: null });
        return;
      }
      if (store.get().activeSummaryId) setActive(null);
    }
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && docView.isSelecting) {
      const selected = docView.getSelection();
      const item = store.get().selectingFor;
      if (item && selected.length > 0) void commitSelection(item, selected);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void saveDocument(false);
    }
  });

  // --- IPC events ----------------------------------------------------------
  await api.onDocChanged((event) => {
    // 脏编辑器时进入 pendingPayload + 冲突横幅。
    applyPayload(event.payload);
  });
  await api.onDocError((event) => {
    console.error("doc error:", event.kind, event.message);
  });
  await api.onDragDrop((paths) => {
    const md = paths.find((p) => p.endsWith(".md") || p.endsWith(".markdown"));
    if (md) void openPath(md);
  });

  // Auto-save ui_state cursors (debounced 800 ms).
  let uiSaveTimer: number | undefined;
  const scheduleUiSave = (): void => {
    window.clearTimeout(uiSaveTimer);
    uiSaveTimer = window.setTimeout(() => {
      const payload = store.get().payload;
      if (!payload) return;
      void api
        .saveUiState({
          ...payload.mapping.ui_state,
          split_ratio: split.currentRatio(),
          summary_scroll_ratio: summaryPanel.scrollRatio(),
          doc_scroll_ratio: docView.scrollRatio(),
        })
        .catch(() => {});
    }, 800);
  };
  docView.scrollerEl.addEventListener("scroll", scheduleUiSave);
  summaryPanel.root
    .querySelector(".lr-summary-list")
    ?.addEventListener("scroll", scheduleUiSave);
  window.addEventListener("resize", scheduleUiSave);

  applyNarrowVisibility();
}

void main();
