/**
 * 左栏「我的笔记」：单栏实时渲染 + 实时编辑（参照 notebook 项目 BodyEditor
 * 的写法）——CodeMirror 6 markdown 语言包 + HighlightStyle，边写边出样式
 * （标题放大加粗、粗体/斜体/删除线/链接/行内代码实时着色，语法标记保留）。
 * 500ms 防抖自动落盘（旁车 .notes.md，字节级保真）；
 * 关联锚点 [¶](lanread://s/<item_key>) 点击可跳导读条目；
 * 选中文字右键 → 弹窗关联导读条目（在选区末尾插入锚点）。
 */

import { findNoteAnchor, makeNoteAnchor } from "../notes";
import type { NotesInfo } from "../types";

export interface AssocItem {
  /** item_key（锚点键，跨摘要重生成稳定）。 */
  key: string;
  /** 显示标签，如 "S3"。 */
  label: string;
  /** 主题标题。 */
  title: string;
  /** 条目摘要片段（弹窗里展示）。 */
  snippet: string;
}

export interface NotesPanelCallbacks {
  /** 写整份旁车文件（后端原子写 + echo 过滤）。返回 Promise 供状态显示。 */
  onSave: (path: string, text: string) => Promise<void>;
  /** 关联弹窗用的导读条目列表（每次弹出时实时取）。 */
  getItems: () => AssocItem[];
  /** 点击渲染视图里的关联锚点 → 激活对应导读条目。 */
  onActivateItem: (itemKey: string) => void;
}

const AUTOSAVE_MS = 500;

interface CMNamespace {
  view: typeof import("@codemirror/view");
  state: typeof import("@codemirror/state");
  cm: typeof import("codemirror");
  markdown: typeof import("@codemirror/lang-markdown");
  language: typeof import("@codemirror/language");
  commands: typeof import("@codemirror/commands");
  langData: typeof import("@codemirror/language-data");
  tags: typeof import("@lezer/highlight").tags;
}

export class NotesPanel {
  readonly root: HTMLElement;
  private labelEl: HTMLElement;
  private statusEl: HTMLElement;
  private container: HTMLElement;
  private cb: NotesPanelCallbacks;

  private view: import("@codemirror/view").EditorView | null = null;
  private cm: CMNamespace | null = null;
  private loading: Promise<CMNamespace> | null = null;
  private programmatic = false;
  private info: NotesInfo | null = null;
  private timer: number | undefined;
  private saving = false;
  private pendingWrite: { path: string; value: string } | null = null;
  /** 关联选择弹窗（挂 body，避免被面板裁剪）。 */
  private popEl: HTMLElement;
  private popInsertAt = 0;

  constructor(root: HTMLElement, cb: NotesPanelCallbacks) {
    this.root = root;
    this.cb = cb;
    this.root.classList.add("lr-notes");

    const header = document.createElement("div");
    header.className = "lr-notes-head";
    this.labelEl = document.createElement("span");
    this.labelEl.className = "lr-notes-label";
    this.labelEl.textContent = "我的笔记";
    this.statusEl = document.createElement("span");
    this.statusEl.className = "lr-notes-status";
    header.append(this.labelEl, this.statusEl);

    this.container = document.createElement("div");
    this.container.className = "lr-notes-cm";
    this.root.append(header, this.container);

    this.popEl = document.createElement("div");
    this.popEl.className = "lr-hover-pop";
    this.popEl.style.display = "none";
    document.body.appendChild(this.popEl);
    document.addEventListener("click", (e) => {
      if (!this.popEl.contains(e.target as Node)) this.hidePop();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.hidePop();
    });
  }

  private async ensureLoaded(): Promise<CMNamespace> {
    if (this.cm) return this.cm;
    if (!this.loading) {
      this.loading = Promise.all([
        import("codemirror"),
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/lang-markdown"),
        import("@codemirror/language"),
        import("@codemirror/commands"),
        import("@codemirror/language-data"),
        import("@lezer/highlight"),
      ]).then(([cm, view, state, markdown, language, commands, langData, lezer]) => {
        this.cm = { cm, view, state, markdown, language, commands, langData, tags: lezer.tags };
        return this.cm;
      });
    }
    return this.loading;
  }

  /** 应用 payload / 外部变更；未聚焦才替换内容，避免打断输入。 */
  setNotes(info: NotesInfo | null): void {
    const changed = info?.content !== this.info?.content;
    this.info = info;
    if (!info) {
      this.root.style.display = "none";
      return;
    }
    this.root.style.display = "";
    const outsideEditor = !this.container.contains(document.activeElement);
    if (changed && outsideEditor) {
      void this.ensureLoaded().then(() => {
        if (this.info !== info) return;
        if (!this.view) this.build(info.content);
        else this.replaceDoc(info.content);
      });
    } else {
      void this.ensureLoaded().then(() => {
        if (!this.view && this.info === info) this.build(info.content);
      });
    }
  }

  /** 反向定位：点击导读条目后，滚动到笔记中它的关联锚点并选中。 */
  revealAnchor(itemKey: string): void {
    const view = this.view;
    if (!view) return;
    const hit = findNoteAnchor(view.state.doc.toString(), itemKey);
    if (!hit) return;
    const { view: cmView } = this.cm!;
    view.dispatch({
      selection: { anchor: hit.start, head: hit.end },
      effects: cmView.EditorView.scrollIntoView(hit.start, { y: "center" }),
    });
    view.focus();
  }

  /** 立即落盘未保存内容（Ctrl-S / 窗口失焦时调用）。 */
  flush(): void {
    window.clearTimeout(this.timer);
    this.queueSave();
  }

  private build(content: string): void {
    if (this.view) return;
    void this.ensureLoaded().then((ns) => {
      if (this.view) return;
      const { view, state, markdown, language, commands, langData, tags } = ns;
      // 参照 notebook BodyEditor：标题放大加粗、粗体/斜体/删除线/链接/行内代码实时着色。
      const mdHighlight = language.HighlightStyle.define([
        { tag: tags.heading1, fontSize: "1.35em", fontWeight: "700", color: "#1c1917" },
        { tag: tags.heading2, fontSize: "1.2em", fontWeight: "700", color: "#1c1917" },
        { tag: tags.heading3, fontSize: "1.08em", fontWeight: "650", color: "#292524" },
        { tag: tags.heading4, fontWeight: "600", color: "#292524" },
        { tag: tags.heading5, fontWeight: "600", color: "#44403c" },
        { tag: tags.heading6, fontWeight: "600", color: "#57534e" },
        { tag: tags.strong, fontWeight: "700" },
        { tag: tags.emphasis, fontStyle: "italic" },
        { tag: tags.strikethrough, textDecoration: "line-through" },
        { tag: tags.link, color: "#1d4ed8" },
        { tag: tags.url, color: "#78716c" },
        {
          tag: tags.monospace,
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          color: "#9f1239",
        },
        { tag: tags.meta, color: "#a8a29e" },
      ]);

      this.programmatic = true;
      this.view = new view.EditorView({
        state: state.EditorState.create({
          doc: content,
          extensions: [
            markdown.markdown({ base: markdown.markdownLanguage, codeLanguages: langData.languages }),
            language.syntaxHighlighting(mdHighlight),
            view.placeholder("写下你对这份文档的思考；选中文字后右键可关联导读条目。"),
            view.EditorView.lineWrapping,
            view.EditorView.theme({
              "&": {
                fontSize: "13.5px",
                color: "#1c1917",
                backgroundColor: "var(--lr-panel, #ffffff)",
                height: "100%",
              },
              ".cm-content": {
                fontFamily: "inherit",
                padding: "12px 14px",
                caretColor: "#1c1917",
                lineHeight: "1.7",
              },
              ".cm-scroller": {
                fontFamily: "inherit",
                overflow: "auto",
              },
              "&.cm-focused": { outline: "none" },
              ".cm-gutters": { display: "none" },
              ".cm-activeLine": { backgroundColor: "transparent" },
              ".cm-placeholder": { color: "#a8a29e" },
            }),
            view.EditorView.domEventHandlers({
              // 点击关联锚点 [¶](lanread://s/key) → 跳导读条目。
              click: (event, cmView) => this.onCmClick(event, cmView),
              // 右键 → 关联导读条目弹窗（沿用项目右键弹窗惯例）。
              contextmenu: (event, cmView) => {
                event.preventDefault();
                this.showAssocPop(event.clientX, event.clientY, cmView);
                return true;
              },
            }),
            view.EditorView.updateListener.of((update) => {
              if (update.docChanged && !this.programmatic) {
                this.statusEl.textContent = "编辑中…";
                this.scheduleSave();
              }
            }),
            view.keymap.of([
              {
                key: "Mod-s",
                preventDefault: true,
                run: () => {
                  this.flush();
                  return true;
                },
              },
              ...commands.historyKeymap,
              ...commands.defaultKeymap,
            ]),
            commands.history(),
          ],
        }),
        parent: this.container,
      });
      this.programmatic = false;
    });
  }

  private replaceDoc(content: string): void {
    const view = this.view;
    if (!view || !this.cm) return;
    this.programmatic = true;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: content },
    });
    this.programmatic = false;
    if (this.draftValue() === this.info?.content) {
      this.statusEl.textContent = "";
    }
  }

  private draftValue(): string {
    return this.view ? this.view.state.doc.toString() : (this.info?.content ?? "");
  }

  private onCmClick(
    event: MouseEvent,
    cmView: import("@codemirror/view").EditorView,
  ): boolean {
    const pos = cmView.posAtCoords({ x: event.clientX, y: event.clientY });
    if (pos === null) return false;
    const line = cmView.state.doc.lineAt(pos);
    const col = pos - line.from;
    const re = /\[¶\]\(lanread:\/\/s\/([^\s)]+)\)/g;
    for (const m of line.text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (col >= start && col <= end) {
        this.cb.onActivateItem(m[1]);
        return true;
      }
    }
    return false;
  }

  // --- 保存 ---------------------------------------------------------------

  private scheduleSave(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.queueSave(), AUTOSAVE_MS);
  }

  private queueSave(): void {
    if (!this.info) return;
    const value = this.draftValue();
    if (value === this.info.content) return;
    this.pendingWrite = { path: this.info.path, value };
    void this.doSave();
  }

  private async doSave(): Promise<void> {
    const pending = this.pendingWrite;
    if (this.saving || !pending) return;
    this.saving = true;
    this.pendingWrite = null;
    this.statusEl.textContent = "保存中…";
    try {
      await this.cb.onSave(pending.path, pending.value);
      if (this.info && this.info.path === pending.path) {
        this.info.content = pending.value;
      }
      this.statusEl.textContent = `已保存 ${new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`;
    } catch {
      // 没写成功的内容放回待写队列，下次编辑 / flush 重试。
      if (!this.pendingWrite) this.pendingWrite = pending;
      this.statusEl.textContent = "保存失败，继续编辑会重试";
    } finally {
      this.saving = false;
      if (this.pendingWrite) void this.doSave();
    }
  }

  // --- 关联弹窗 -----------------------------------------------------------

  private showAssocPop(
    x: number,
    y: number,
    cmView: import("@codemirror/view").EditorView,
  ): void {
    const items = this.cb.getItems();
    const { from, to } = cmView.state.selection.main;
    this.popInsertAt = to > from ? to : from;

    this.popEl.innerHTML = "";
    const title = document.createElement("div");
    title.className = "lr-hover-title";
    const selected = to > from ? cmView.state.sliceDoc(from, to) : "";
    title.textContent = selected
      ? `把所选内容关联到导读（"${truncate(selected, 14)}"）`
      : "在此处插入导读关联";
    this.popEl.appendChild(title);

    if (items.length === 0) {
      const hint = document.createElement("div");
      hint.className = "lr-hover-hint";
      hint.textContent = "没有可关联的导读条目";
      this.popEl.appendChild(hint);
    }
    for (const item of items) {
      const row = document.createElement("div");
      row.className = "lr-hover-row clickable";
      const line = document.createElement("div");
      line.className = "lr-hover-line";
      line.textContent = `${item.label}${item.title ? ` · ${item.title}` : ""}`;
      const excerpt = document.createElement("div");
      excerpt.className = "lr-hover-excerpt";
      excerpt.textContent = truncate(item.snippet, 40);
      excerpt.title = item.snippet;
      row.append(line, excerpt);
      // mousedown preventDefault：不让编辑器失焦（失焦会收起候选状态）。
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => {
        this.insertAnchor(cmView, item.key, item.label);
        this.hidePop();
      });
      this.popEl.appendChild(row);
    }

    this.popEl.style.display = "";
    // 光标落在首行可点项上的定位惯例（同右键来源弹窗）。
    const rect = this.popEl.getBoundingClientRect();
    let left = x + 4;
    let top = y - 45;
    if (left + rect.width > window.innerWidth - 8) left = x - rect.width - 8;
    if (top + rect.height > window.innerHeight - 8) top = window.innerHeight - 8 - rect.height;
    if (top < 8) top = 8;
    if (left < 8) left = 8;
    this.popEl.style.left = `${left}px`;
    this.popEl.style.top = `${top}px`;
  }

  /** 在编辑器插入点追加锚点并触发自动保存（不关闭编辑器）。 */
  private insertAnchor(
    cmView: import("@codemirror/view").EditorView,
    itemKey: string,
    label: string,
  ): void {
    const anchor = makeNoteAnchor(itemKey);
    const pos = this.popInsertAt;
    const doc = cmView.state.doc.toString();
    if (doc.slice(Math.max(0, pos - anchor.length), pos) === anchor) return;
    const insert = ` ${anchor}`;
    cmView.dispatch({
      changes: { from: pos, insert },
      selection: { anchor: pos + insert.length },
      scrollIntoView: true,
    });
    cmView.focus();
    this.statusEl.textContent = `已关联 ${label}`;
    this.scheduleSave();
  }

  private hidePop(): void {
    this.popEl.style.display = "none";
  }
}

function truncate(s: string, n: number): string {
  const chars = [...s];
  return chars.length > n ? chars.slice(0, n).join("") + "…" : s;
}
