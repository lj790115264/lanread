/** Lanread entry: wires toolbar, split panes, panels, editor, IPC events. */

import "./styles/base.css";
import "./styles/notes.css";
import "./styles/highlight.css";

import { open as openFileDialog } from "@tauri-apps/plugin-dialog";

import * as api from "./api";
import { DocView } from "./components/DocView";
import { NotesPanel, type AssocItem } from "./components/NotesPanel";
import { SourceEditor } from "./components/SourceEditor";
import { SplitPane } from "./components/SplitPane";
import { SummaryPanel } from "./components/SummaryPanel";
import { Toolbar, type NarrowTab } from "./components/Toolbar";
import { extractNoteKeys } from "./notes";
import { Store } from "./state/store";
import type { DocumentPayload, ViewMode } from "./types";

async function main(): Promise<void> {
  const store = new Store();
  const appRoot = document.getElementById("app")!;

  // --- Layout skeleton -----------------------------------------------------
  // 三栏顺序：我的笔记 | 导读 | 原文（编辑模式的源码编辑器覆盖原文栏）。
  const toolbarRoot = document.createElement("header");
  const splitRoot = document.createElement("main");
  appRoot.append(toolbarRoot, splitRoot);

  const notesRoot = document.createElement("aside");
  const summaryRoot = document.createElement("aside");
  const docRoot = document.createElement("section");
  const editorRoot = document.createElement("section");
  splitRoot.append(notesRoot, summaryRoot, docRoot, editorRoot);

  let narrowTab: NarrowTab = "summary";
  let saving = false;

  /** 笔记栏是否可用：需要配对摘要（有配对即有旁车文件）。 */
  function notesAvailable(): boolean {
    return !!store.get().payload?.notes;
  }

  // --- Components ----------------------------------------------------------
  const summaryPanel = new SummaryPanel(summaryRoot, {
    onItemClick: (itemId) => toggleActive(itemId),
    onJumpToSource: (docKey, blockId) => jumpToSource(docKey, blockId),
  });

  const docView = new DocView(docRoot);
  docView.onSwitchDoc = (key) => switchDoc(key);

  const editor = new SourceEditor(editorRoot, {
    onDirtyChange: (dirty) => {
      store.set({ docDirty: dirty });
      toolbar.setDirty(dirty);
    },
    onSaveRequest: () => void saveDocument(false),
  });

  /** 关联弹窗用的导读条目列表（label 按当前位置编号）。 */
  function assocItems(): AssocItem[] {
    const payload = store.get().payload;
    if (!payload) return [];
    return payload.mapping.items.map((item, idx) => {
      const topic = payload.mapping.topics.find((t) => t.id === item.topic_id);
      return {
        key: item.item_key,
        label: `S${idx + 1}`,
        title: topic?.title ?? "",
        snippet: item.summary,
      };
    });
  }

  const notesPanel = new NotesPanel(notesRoot, {
    onSave: async (path, text) => {
      await api.saveNotes(path, text);
      // 自身保存的 watcher echo 被后端 hash 过滤（不会有新 payload 推回），
      // 本地同步 notes 内容并刷新条目上的"已关联"徽标。
      const payload = store.get().payload;
      if (payload?.notes && payload.notes.path === path) {
        payload.notes.content = text;
        summaryPanel.render(
          payload,
          store.get().activeSummaryId,
          extractNoteKeys(text),
        );
      }
    },
    getItems: assocItems,
    // 点击笔记渲染视图里的关联锚点 → 激活对应导读条目（对照高亮）。
    onActivateItem: (itemKey) => {
      const payload = store.get().payload;
      const item = payload?.mapping.items.find((i) => i.item_key === itemKey);
      if (item) setActive(item.id);
    },
  });

  const toolbar = new Toolbar(toolbarRoot, {
    onOpen: () => void pickAndOpen(),
    onToggleMode: (mode) => switchMode(mode),
    onSave: () => void saveDocument(false),
    onConflictReload: () => resolveConflict(),
    onConflictOverwrite: () => void saveDocument(true),
    onDismissConflict: () => toolbar.showConflict(false),
    onToggleNotes: () => toggleNotesVisible(),
  });
  toolbar.setMode("reading");
  toolbar.onNarrowTab = (tab) => {
    narrowTab = tab;
    applyNarrowVisibility();
  };

  const split = new SplitPane(
    splitRoot,
    0.38,
    0.24,
    (ratio) => {
      const payload = store.get().payload;
      if (payload) {
        void api
          .saveUiState({ ...payload.mapping.ui_state, split_ratio: ratio })
          .catch(() => {});
      }
    },
    (notesRatio) => {
      const payload = store.get().payload;
      if (payload) {
        void api
          .saveUiState({ ...payload.mapping.ui_state, notes_ratio: notesRatio })
          .catch(() => {});
      }
    },
    (narrow) => {
      toolbar.setNarrow(narrow);
      store.set({ narrow });
      applyNarrowVisibility();
    },
  );
  split.panes(notesRoot, summaryRoot, docRoot, editorRoot);

  /** 笔记栏显隐开关（偏好随 ui_state 持久化）。 */
  function toggleNotesVisible(): void {
    const next = !store.get().notesVisible;
    store.set({ notesVisible: next });
    applyNarrowVisibility();
    const payload = store.get().payload;
    if (payload) {
      void api
        .saveUiState({ ...payload.mapping.ui_state, notes_visible: next })
        .catch(() => {});
    }
  }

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
    toolbar.setNotesOn(s.notesVisible);
    toolbar.setNotesAvailable(notesAvailable());
    const noted = extractNoteKeys(payload.notes?.content ?? "");
    summaryPanel.render(payload, s.activeSummaryId, noted);
    notesPanel.setNotes(payload.notes);
    const doc = store.activeDoc();
    if (doc) {
      docView.setDocTabs(payload.docs, doc.key);
      docView.renderDoc(doc, payload.mapping, s.activeSummaryId, doc.key);
    }
    if (s.viewMode === "editing") {
      if (doc) void editor.show(doc.content);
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
    if (itemId) {
      const item = payload.mapping.items.find((i) => i.id === itemId);
      // 反向对照：笔记里有这条导读的关联锚点时，定位并选中对应文字。
      if (item) notesPanel.revealAnchor(item.item_key);
      // 条目的锚点落在别的文档时，自动切过去（design：点击总结条 → 对照高亮）。
      const doc = store.activeDoc();
      const keys = new Set(item?.sources.filter((s) => s.block_id).map((s) => s.doc || payload.active_doc) ?? []);
      if (doc && keys.size > 0 && !keys.has(doc.key)) {
        switchDoc(item!.sources.find((s) => s.block_id)!.doc || payload.active_doc);
        return; // switchDoc re-renders + applies active
      }
    }
    const doc = store.activeDoc();
    if (!doc) return;
    docView.applyActive(doc, payload.mapping, itemId, doc.key);
    summaryPanel.render(payload, itemId, extractNoteKeys(payload.notes?.content ?? ""));
    void api
      .saveUiState({ ...payload.mapping.ui_state, last_active_summary_id: itemId })
      .catch(() => {});
  }

  function switchDoc(key: string): void {
    const payload = store.get().payload;
    const doc = payload?.docs.find((d) => d.key === key);
    if (!payload || !doc) return;
    store.set({ activeDocKey: key });
    docView.setDocTabs(payload.docs, key);
    docView.renderDoc(doc, payload.mapping, store.get().activeSummaryId, key);
    if (store.get().viewMode === "editing") {
      void editor.show(doc.content);
    }
  }

  /** 编辑模式：切到目标文档并把源码行滚进编辑器视口。 */
  function jumpEditorToBlock(docKey: string, blockId: string): void {
    const payload = store.get().payload;
    if (!payload) return;
    const doc = payload.docs.find((d) => d.key === docKey) ?? payload.docs[0];
    const block = doc.blocks.find((b) => b.id === blockId);
    if (!block) return;
    const showAndScroll = (): void => {
      void editor.show(doc.content).then(() => {
        void editor.scrollToLines(block.start_line, block.end_line);
      });
    };
    if (store.get().activeDocKey !== doc.key) {
      store.set({ activeDocKey: doc.key });
      docView.setDocTabs(payload.docs, doc.key);
      docView.renderDoc(doc, payload.mapping, store.get().activeSummaryId, doc.key);
      showAndScroll();
    } else {
      showAndScroll();
    }
  }

  /** 悬浮窗跳转：阅读模式滚动定位并闪烁；编辑模式定位源码行。 */
  function jumpToSource(docKey: string, blockId: string): void {
    if (store.get().viewMode === "editing") {
      jumpEditorToBlock(docKey, blockId);
      return;
    }
    const payload = store.get().payload;
    if (!payload) return;
    const doc = payload.docs.find((d) => d.key === docKey) ?? payload.docs[0];
    if (store.get().activeDocKey !== doc.key) {
      switchDoc(doc.key);
    }
    docView.scrollToBlock(blockId);
  }

  function toggleActive(itemId: string): void {
    if (store.get().viewMode === "editing") {
      // 编辑态：定位源码行（阅读态仍不做强制滚动）。
      const payload = store.get().payload;
      const item = payload?.mapping.items.find((i) => i.id === itemId);
      const first = item?.sources.find((s) => s.block_id);
      if (!payload || !first) return;
      jumpEditorToBlock(first.doc || payload.active_doc, first.block_id);
      return;
    }
    // 已激活时再次点击保持高亮不变（方便进入右栏选择复制原文）；
    // 取消高亮用 Esc。
    setActive(itemId);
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
      const doc = store.activeDoc();
      if (doc) void editor.show(doc.content);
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
    // 宽屏三栏显隐用 CSS 类（lr-notes-hidden）；窄屏按 tab 切换。
    splitRoot.classList.toggle(
      "lr-notes-hidden",
      !store.get().notesVisible || !notesAvailable(),
    );
    if (!narrow) {
      summaryRoot.style.display = editing ? "none" : "";
      docRoot.style.display = "";
      editorRoot.style.display = editing ? "" : "none";
      notesRoot.style.display = "";
      return;
    }
    if (editing) {
      summaryRoot.style.display = "none";
      docRoot.style.display = "none";
      editorRoot.style.display = "";
      notesRoot.style.display = "none";
      return;
    }
    editorRoot.style.display = "none";
    summaryRoot.style.display = narrowTab === "summary" ? "" : "none";
    docRoot.style.display = narrowTab === "doc" ? "" : "none";
    notesRoot.style.display = narrowTab === "notes" ? "" : "none";
    toolbar.narrowTab(narrowTab);
  }

  async function saveDocument(force: boolean): Promise<void> {
    const s = store.get();
    const doc = store.activeDoc();
    if (!s.payload || !doc || saving) return;
    if (!editor.isReady || (!s.docDirty && !force)) return;
    saving = true;
    toolbar.setSaving(true);
    try {
      const outcome = await api.saveDocument(doc.path, editor.content(), doc.doc_hash, force);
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
      split.setNotesRatio(ui.notes_ratio);
      store.set({ notesVisible: ui.notes_visible });
      applyNarrowVisibility();
      if (ui.view_mode === "editing") switchMode("editing");
    } catch (err) {
      const e = err as { message?: string };
      alert(`打开失败：${e?.message ?? String(err)}`);
    }
  }

  // --- Global keys ---------------------------------------------------------
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (store.get().activeSummaryId) setActive(null);
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      notesPanel.flush();
      void saveDocument(false);
    }
    // Ctrl+N：新开一个独立窗口（独立进程，可打开不同文档）。
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
      e.preventDefault();
      void api.openNewWindow().catch((err) => {
        const msg = (err as { message?: string })?.message ?? String(err);
        alert(`新开窗口失败：${msg}`);
      });
    }
  });
  // 失焦前把未落盘的笔记立即写掉。
  window.addEventListener("blur", () => notesPanel.flush());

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
          notes_ratio: split.currentNotesRatio(),
          notes_visible: store.get().notesVisible,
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

  // 开发期自动化验证钩子（产品构建不含）。
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__lanread = {
      openPath,
      setActive,
      store,
      notesPanel,
    };
  }
}

void main();
