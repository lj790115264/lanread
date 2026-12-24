/**
 * 左栏：把摘要 Markdown 渲染成**可阅读的文档**（标题/段落自然排版），
 * 含锚点的条目内联可点，附带 S 标签、状态徽标、pin 与重选控件。
 * 优先级过滤以"聚焦"淡出实现，不打断阅读流（design §5）。
 */

import { PRIORITY_LABEL, STATUS_LABEL } from "../types";
import { highlightCodeIn } from "../highlight";
import { renderDiffBlocksIn } from "../diffview";
import { renderMermaidIn } from "./mermaid";
import { appLightbox, wireMermaidClicks } from "../lightbox";
import type { DocumentPayload, Item, Priority, SourceStatus } from "../types";

export interface SummaryPanelCallbacks {
  onItemClick: (itemId: string) => void;
  /** 点击悬浮窗里的某条来源行 → 右栏跳转定位。 */
  onJumpToSource: (docKey: string, blockId: string) => void;
}

const STATUS_CLASS: Record<SourceStatus, string> = {
  matched: "ok",
  shifted: "ok",
  drifted: "warn",
  stale: "bad",
};

export function worstStatus(item: Item): SourceStatus {
  const rank: Record<SourceStatus, number> = { matched: 0, shifted: 1, drifted: 2, stale: 3 };
  let worst: SourceStatus = "matched";
  for (const s of item.sources) {
    if (rank[s.status] > rank[worst]) worst = s.status;
  }
  return worst;
}

export class SummaryPanel {
  readonly root: HTMLElement;
  private filterBar: HTMLElement;
  private listEl: HTMLElement;
  private emptyEl: HTMLElement;
  private filter: Priority | "all" = "all";
  private payload: DocumentPayload | null = null;
  private activeId: string | null = null;
  private cb: SummaryPanelCallbacks;
  private hoverPop: HTMLElement;

  constructor(root: HTMLElement, cb: SummaryPanelCallbacks) {
    this.root = root;
    this.cb = cb;
    this.root.classList.add("lr-summary");

    this.filterBar = document.createElement("div");
    this.filterBar.className = "lr-summary-filter";
    this.buildFilterBar();
    this.listEl = document.createElement("div");
    this.listEl.className = "lr-summary-list";
    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "lr-empty";
    this.emptyEl.innerHTML =
      '还没有 AI 摘要。用 lanread-summarize skill 生成 <code>&lt;文档名&gt;.summary.md</code>，与原文放在同一目录，打开任一文件即可自动配对。';
    this.root.append(this.filterBar, this.listEl, this.emptyEl);
    // 悬浮窗挂在 body 上（不受面板 overflow 裁剪），随条目显示。
    this.hoverPop = document.createElement("div");
    this.hoverPop.className = "lr-hover-pop";
    this.hoverPop.style.display = "none";
    document.body.appendChild(this.hoverPop);
    // 右键菜单语义：点击弹窗外 / Esc 关闭。
    document.addEventListener("click", (e) => {
      if (!this.hoverPop.contains(e.target as Node)) this.hideHover();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.hideHover();
    });
  }

  private buildFilterBar(): void {
    this.filterBar.innerHTML = "";
    const mk = (value: Priority | "all", label: string) => {
      const btn = document.createElement("button");
      btn.className = "lr-filter-chip";
      btn.dataset.value = value;
      btn.textContent = label;
      btn.addEventListener("click", () => {
        this.filter = value;
        this.render(this.payload, this.activeId);
      });
      return btn;
    };
    this.filterBar.append(
      mk("all", "全部"),
      mk("must_read", "必读"),
      mk("suggested", "建议"),
      mk("optional", "可选"),
    );
  }

  render(payload: DocumentPayload | null, activeId: string | null, notedKeys?: Set<string>): void {
    this.hideHover();
    // 用户正在面板内框选复制时跳过重渲染（innerHtml 重建会销毁选区）；
    // 同一 payload 的后续刷新（如徽标同步）在下一次无选区时自然补上。
    if (payload && payload === this.payload && this.hasSelectionInside()) return;
    this.payload = payload;
    this.activeId = activeId;
    if (!payload || !payload.summary_html) {
      this.listEl.innerHTML = "";
      this.filterBar.style.display = payload && payload.mapping.items.length > 0 ? "" : "none";
      this.emptyEl.style.display = "";
      return;
    }
    this.filterBar.style.display = "";
    this.emptyEl.style.display = "none";
    this.filterBar.querySelectorAll(".lr-filter-chip").forEach((chip) => {
      chip.classList.toggle("on", (chip as HTMLElement).dataset.value === this.filter);
    });

    // Document mode: render the summary markdown as-is.
    this.listEl.classList.add("lr-summary-doc");
    this.listEl.innerHTML = payload.summary_html;
    void renderMermaidIn(this.listEl);
    void highlightCodeIn(this.listEl);
    renderDiffBlocksIn(this.listEl);
    wireMermaidClicks(this.listEl, appLightbox);

    // Wire anchor links: clicking ¶ behaves like clicking its entry.
    this.listEl.querySelectorAll('a[href^="lanread://"], a[href^="#L"]').forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        if (this.hasSelectionInside()) return; // 框选复制优先
        const entry = (a as HTMLElement).closest("[data-item-id]");
        if (entry) this.cb.onItemClick(entry.getAttribute("data-item-id")!);
      });
    });

    // Decorate each anchor-bearing entry with inline controls.
    const labelOf = (itemId: string): string => {
      const idx = payload.mapping.items.findIndex((i) => i.id === itemId);
      return idx >= 0 ? `S${idx + 1}` : "";
    };
    payload.mapping.items.forEach((item) => {
      const el = this.listEl.querySelector<HTMLElement>(`[data-item-id="${item.id}"]`);
      if (!el) return;
      el.classList.add("lr-doc-item");
      el.classList.toggle("active", item.id === this.activeId);
      el.classList.toggle(
        "lr-dim",
        this.filter !== "all" && item.priority !== this.filter,
      );

      const head = document.createElement("span");
      head.className = "lr-doc-item-head";
      const label = document.createElement("span");
      label.className = "lr-item-label";
      label.textContent = labelOf(item.id);
      head.appendChild(label);

      const prio = document.createElement("span");
      prio.className = `lr-prio-tag prio-${item.priority}`;
      prio.textContent = PRIORITY_LABEL[item.priority];
      head.appendChild(prio);

      // 已有个人笔记的条目加小徽标（笔记按 item_key 关联）。
      if (notedKeys?.has(item.item_key)) {
        const flag = document.createElement("span");
        flag.className = "lr-note-flag";
        flag.textContent = "📝";
        flag.title = "已有个人笔记（见右栏）";
        head.appendChild(flag);
      }
      el.prepend(head);

      const st = worstStatus(item);
      if (st !== "matched" && st !== "shifted") {
        const chip = document.createElement("span");
        chip.className = `lr-status-chip ${STATUS_CLASS[st]}`;
        chip.textContent = STATUS_LABEL[st];
        chip.title = `${STATUS_LABEL[st]}：${item.sources.filter((s) => s.status === st).length} 个锚点`;
        el.appendChild(chip);
      }
      // 框选复制优先：有选区时不触发激活（激活会重渲染面板、销毁选区）。
      el.addEventListener("click", () => {
        if (this.hasSelectionInside()) return;
        this.cb.onItemClick(item.id);
      });
      el.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.showContext(item, e);
      });
    });
  }

  /** 右键弹窗：展示该条目关联的所有来源（文档 · 行范围 · 原文摘录），
   * 点击某行 → 右栏跳转定位。 */
  private showContext(item: Item, e: MouseEvent): void {
    const payload = this.payload;
    if (!payload) return;
    this.hoverPop.innerHTML = "";

    const title = document.createElement("div");
    title.className = "lr-hover-title";
    const idx = payload.mapping.items.findIndex((i) => i.id === item.id) + 1;
    title.textContent = `S${idx} 关联的原文`;
    this.hoverPop.appendChild(title);

    let anyBound = false;
    for (const src of item.sources) {
      const docKey = src.doc || payload.active_doc;
      const doc = payload.docs.find((d) => d.key === docKey);
      const block = doc?.blocks.find((b) => b.id === src.block_id);
      const docName = doc ? doc.key : src.doc || "主文档";

      const row = document.createElement("div");
      row.className = "lr-hover-row";
      const line = document.createElement("div");
      line.className = "lr-hover-line";
      if (block && doc) {
        anyBound = true;
        const range =
          block.start_line !== block.end_line
            ? `行 ${block.start_line}-${block.end_line}`
            : `行 ${block.start_line}`;
        line.textContent = `${docName} · ${src.anchor_lines}（${range}）`;
        row.classList.add("clickable");
        row.title = "点击跳转到原文位置";
        row.addEventListener("click", () => {
          this.hideHover();
          this.cb.onJumpToSource(doc.key, block.id);
        });
      } else {
        line.textContent = `${docName} · ${src.anchor_lines}`;
        line.classList.add("stale");
      }
      const excerpt = document.createElement("div");
      excerpt.className = "lr-hover-excerpt";
      excerpt.textContent = block?.excerpt || src.excerpt || "（无摘录）";
      excerpt.title = excerpt.textContent;
      row.append(line, excerpt);
      this.hoverPop.appendChild(row);
    }
    if (!anyBound) {
      const hint = document.createElement("div");
      hint.className = "lr-hover-hint";
      hint.textContent = "所有锚点均已失效，重新生成摘要可修复";
      this.hoverPop.appendChild(hint);
    }

    this.hoverPop.style.display = "";
    this.placeAt(e.clientX, e.clientY);
  }

  private hideHover(): void {
    this.hoverPop.style.display = "none";
  }

  private placeAt(x: number, y: number): void {
    const rect = this.hoverPop.getBoundingClientRect();
    // 标题栏约占 30px：弹窗顶部放在光标上方 30px，让第一行“关联原文”
    // 恰好落在右键位置，减少移动距离。
    let left = x + 4;
    let top = y - 45;
    if (left + rect.width > window.innerWidth - 8) left = x - rect.width - 8;
    if (top + rect.height > window.innerHeight - 8) top = window.innerHeight - 8 - rect.height;
    if (top < 8) top = 8;
    this.hoverPop.style.left = `${left}px`;
    this.hoverPop.style.top = `${top}px`;
  }

  /** 面板内是否存在未折叠的文字选区（用户正在框选复制）。 */
  private hasSelectionInside(): boolean {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    return this.listEl.contains(sel.getRangeAt(0).commonAncestorContainer);
  }

  scrollRatio(): number {
    const max = this.listEl.scrollHeight - this.listEl.clientHeight;
    return max > 0 ? this.listEl.scrollTop / max : 0;
  }

  setScrollRatio(ratio: number): void {
    const max = this.listEl.scrollHeight - this.listEl.clientHeight;
    if (max > 0) this.listEl.scrollTop = ratio * max;
  }
}
