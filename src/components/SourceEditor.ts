/**
 * 内置源码编辑模式：CodeMirror 6 动态 import 懒加载（阅读态首屏不受影响），
 * 脏状态跟踪，Mod-S 保存，总结条 → 源码行定位。
 */

export interface EditorCallbacks {
  onDirtyChange: (dirty: boolean) => void;
  onSaveRequest: () => void;
}

interface CMNamespace {
  // Minimal structural typing over the lazily-imported CodeMirror modules —
  // keeps this file decoupled from CM's exact types while still type-safe.
  view: typeof import("@codemirror/view");
  state: typeof import("@codemirror/state");
  cm: typeof import("codemirror");
  markdown: typeof import("@codemirror/lang-markdown");
  langData: typeof import("@codemirror/language-data");
  commands: typeof import("@codemirror/commands");
  search: typeof import("@codemirror/search");
}

export class SourceEditor {
  readonly container: HTMLElement;
  private view: import("@codemirror/view").EditorView | null = null;
  private cm: CMNamespace | null = null;
  private loading: Promise<CMNamespace> | null = null;
  private dirty = false;
  private programmatic = false;
  private cb: EditorCallbacks;

  constructor(root: HTMLElement, cb: EditorCallbacks) {
    this.container = document.createElement("div");
    this.container.className = "lr-editor";
    this.container.style.display = "none";
    root.appendChild(this.container);
    this.cb = cb;
  }

  get isReady(): boolean {
    return this.view !== null;
  }

  private async ensureLoaded(): Promise<CMNamespace> {
    if (this.cm) return this.cm;
    if (!this.loading) {
      this.loading = Promise.all([
        import("codemirror"),
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/lang-markdown"),
        import("@codemirror/language-data"),
        import("@codemirror/commands"),
        import("@codemirror/search"),
      ]).then(([cm, view, state, markdown, langData, commands, search]) => {
        this.cm = { cm, view, state, markdown, langData, commands, search };
        return this.cm;
      });
    }
    return this.loading;
  }

  async show(content: string): Promise<void> {
    this.container.style.display = "";
    const ns = await this.ensureLoaded();
    if (!this.view) {
      this.build(ns, content);
    } else {
      this.replaceDoc(ns, content);
    }
  }

  hide(): void {
    this.container.style.display = "none";
  }

  private build(ns: CMNamespace, content: string): void {
    const { view, state, markdown, langData, commands, search } = ns;
    this.programmatic = true;
    this.view = new view.EditorView({
      state: state.EditorState.create({
        doc: content,
        extensions: [
          view.lineNumbers(),
          commands.history(),
          view.highlightActiveLine(),
          view.drawSelection(),
          markdown.markdown({ base: markdown.markdownLanguage, codeLanguages: langData.languages }),
          search.highlightSelectionMatches(),
          view.keymap.of([
            {
              key: "Mod-s",
              preventDefault: true,
              run: () => {
                this.cb.onSaveRequest();
                return true;
              },
            },
            ...commands.defaultKeymap,
            ...commands.historyKeymap,
            ...search.searchKeymap,
            commands.indentWithTab,
          ]),
          view.EditorView.updateListener.of((update) => {
            if (update.docChanged && !this.programmatic) {
              this.setDirty(true);
            }
            this.programmatic = false;
          }),
        ],
      }),
      parent: this.container,
    });
    this.programmatic = false;
    this.setDirty(false);
  }

  private replaceDoc(_ns: CMNamespace, content: string): void {
    const view = this.view!;
    this.programmatic = true;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: content },
    });
    this.programmatic = false;
    this.setDirty(false);
  }

  content(): string {
    return this.view ? this.view.state.doc.toString() : "";
  }

  private setDirty(dirty: boolean): void {
    if (this.dirty !== dirty) {
      this.dirty = dirty;
      this.cb.onDirtyChange(dirty);
    }
  }

  get isDirty(): boolean {
    return this.dirty;
  }

  markClean(): void {
    this.setDirty(false);
  }

  /** 总结条 → 源码行定位 + 短暂高亮。 */
  async scrollToLines(startLine: number, endLine: number): Promise<void> {
    if (!this.view) {
      return;
    }
    const ns = this.cm!;
    const view = this.view;
    const total = view.state.doc.lines;
    const line = view.state.doc.line(Math.min(Math.max(1, startLine), total));
    view.dispatch({
      effects: ns.view.EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    // Flash the block's line range.
    const blocks = [];
    for (let n = Math.max(1, startLine); n <= Math.min(total, Math.max(startLine, endLine)); n++) {
      blocks.push(view.lineBlockAt(view.state.doc.line(n).from));
    }
    for (const block of blocks) {
      const el = view.domAtPos(block.from).node as HTMLElement;
      (el.parentElement ?? el).classList.add("lr-editor-flash");
    }
    setTimeout(() => {
      this.container.querySelectorAll(".lr-editor-flash").forEach((el) => el.classList.remove("lr-editor-flash"));
    }, 900);
  }

  focus(): void {
    this.view?.focus();
  }
}
