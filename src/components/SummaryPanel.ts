/**
 * 左栏：把摘要 Markdown 渲染成**可阅读的文档**（标题/段落自然排版），
 * 含锚点的条目内联可点，附带 S 标签、状态徽标、pin 与重选控件。
 * 优先级过滤以"聚焦"淡出实现，不打断阅读流（design §5）。
 */

import { PRIORITY_LABEL, STATUS_LABEL } from "../types";
import type { DocumentPayload, Item, Priority, SourceStatus } from "../types";

export interface SummaryPanelCallbacks {
  onItemClick: (itemId: string) => void;
  onTogglePin: (itemId: string, pinned: boolean) => void;
  onStartSelect: (itemId: string) => void;
  onPairSummary: () => void;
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
  private viewportBadgeFor: string | null = null;
  private cb: SummaryPanelCallbacks;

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
      '还没有 AI 摘要。用 lanread-summarize skill 生成 <code>&lt;文档名&gt;.summary.md</code>，或<button class="lr-btn-link" id="lr-pair-btn">手动选择摘要文件…</button>';
    this.root.append(this.filterBar, this.listEl, this.emptyEl);
    this.emptyEl.querySelector("#lr-pair-btn")?.addEventListener("click", () => this.cb.onPairSummary());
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

  render(payload: DocumentPayload | null, activeId: string | null): void {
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

    // Wire anchor links: clicking ¶ behaves like clicking its entry.
    this.listEl.querySelectorAll('a[href^="lanread://"], a[href^="#L"]').forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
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
      el.classList.toggle("pinned", item.pinned);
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
      el.prepend(head);

      const st = worstStatus(item);
      if (st !== "matched" && st !== "shifted") {
        const chip = document.createElement("span");
        chip.className = `lr-status-chip ${STATUS_CLASS[st]}`;
        chip.textContent = STATUS_LABEL[st];
        chip.title = `${STATUS_LABEL[st]}：${item.sources.filter((s) => s.status === st).length} 个锚点`;
        el.appendChild(chip);
      }
      const offscreen = document.createElement("span");
      offscreen.className = "lr-offscreen-badge";
      offscreen.textContent = "视口外";
      offscreen.style.display = this.viewportBadgeFor === item.id ? "" : "none";
      el.appendChild(offscreen);

      const tools = document.createElement("span");
      tools.className = "lr-doc-item-tools";
      const pin = document.createElement("button");
      pin.className = "lr-pin-btn";
      pin.textContent = item.pinned ? "★" : "☆";
      pin.title = item.pinned ? "取消重点" : "标记重点";
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cb.onTogglePin(item.id, !item.pinned);
      });
      const selectBtn = document.createElement("button");
      selectBtn.className = "lr-select-btn";
      selectBtn.textContent = "重选";
      selectBtn.title = "手动重选该条目对应的原文段落";
      selectBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.cb.onStartSelect(item.id);
      });
      tools.append(pin, selectBtn);
      el.appendChild(tools);

      el.addEventListener("click", () => this.cb.onItemClick(item.id));
    });
  }

  showViewportBadge(itemId: string | null): void {
    this.viewportBadgeFor = itemId;
    this.listEl.querySelectorAll(".lr-offscreen-badge").forEach((el) => {
      (el as HTMLElement).style.display = "none";
    });
    if (itemId) {
      const item = this.listEl.querySelector<HTMLElement>(`[data-item-id="${itemId}"]`);
      const badge = item?.querySelector<HTMLElement>(".lr-offscreen-badge");
      if (badge) badge.style.display = "";
    }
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
