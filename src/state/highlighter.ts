/**
 * Highlight state machine (design §5.1): base → cited → active, with
 * citation badges and ordinal badges.
 *
 * Pure index/badge logic is exported for unit tests; the class only wires it
 * to the DOM.
 */

import type { BlockInfo, Item, MappingDoc, Priority, Source } from "../types";

export interface CitedRef {
  /** Item id, e.g. "s2". */
  itemId: string;
  /** Display label, e.g. "S2". */
  label: string;
  /** 1-based ordinal of this source within its item. */
  ordinal: number;
  priority: Priority;
}

/** block_id → citing refs (item order preserved), scoped to one source
 * document: sources whose `doc` key is neither the active key nor empty
 * (legacy primary) live in OTHER documents and don't highlight here. */
export function buildReverseIndex(items: Item[], docKey: string): Map<string, CitedRef[]> {
  const index = new Map<string, CitedRef[]>();
  items.forEach((item, i) => {
    const label = `S${i + 1}`;
    item.sources.forEach((src, j) => {
      if (!src.block_id) return;
      if (src.doc !== docKey && src.doc !== "") return;
      const list = index.get(src.block_id) ?? [];
      list.push({ itemId: item.id, label, ordinal: j + 1, priority: item.priority });
      index.set(src.block_id, list);
    });
  });
  return index;
}

export interface BlockVisual {
  cited: CitedRef[];
  active: boolean;
  /** 1-based ordinal of this block within the active item's sources. */
  activeOrdinal: number | null;
}

export function computeBlockVisual(
  blockId: string,
  reverseIndex: Map<string, CitedRef[]>,
  mapping: MappingDoc,
  activeSummaryId: string | null,
): BlockVisual {
  const refs = reverseIndex.get(blockId) ?? [];
  const activeItem = activeSummaryId
    ? mapping.items.find((i) => i.id === activeSummaryId)
    : undefined;
  const active = activeItem?.sources.some((s) => s.block_id === blockId) ?? false;
  let activeOrdinal: number | null = null;
  if (active && activeItem) {
    const j = activeItem.sources.findIndex((s) => s.block_id === blockId);
    activeOrdinal = j + 1;
  }
  return { cited: refs, active, activeOrdinal };
}

/** cited 角标折叠：>3 个显示前 3 个 + "+N"。 */
export function collapseBadges(labels: string[]): { visible: string[]; hidden: number } {
  if (labels.length <= 3) {
    return { visible: labels, hidden: 0 };
  }
  return { visible: labels.slice(0, 3), hidden: labels.length - 3 };
}

const CLASS_BASE = "lr-block";

/** 解析锚点行标记 "L32-L35" / "L32" → [start, end]（原文 1-based 行号）。 */
export function parseAnchorLines(anchor: string): [number, number] | null {
  const m = /^L(\d+)(?:-L?(\d+))?$/.exec(anchor.trim());
  if (!m) return null;
  const a = parseInt(m[1], 10);
  const b = m[2] ? parseInt(m[2], 10) : a;
  return b >= a ? [a, b] : null;
}

/** 在代码元素里定位块内第 relA..relB 行（1-based）的几何位置。
 * 用 Range 实测行 rect，免疫行高差异/空行/折行带来的累计误差
 * （按"行号 × 固定行高"计算在大代码块上会漂移好几行）。 */
export function locateCodeLines(
  code: HTMLElement,
  relA: number,
  relB: number,
  containerTop: number,
): { top: number; height: number } | null {
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let line = 1;
  let startNode: Node | null = null;
  let startOffset = 0;
  let endNode: Node | null = null;
  let endOffset = 0;
  let doneA = false;
  let doneB = false;
  while (walker.nextNode() && !(doneA && doneB)) {
    const tn = walker.currentNode;
    const text = tn.textContent ?? "";
    let idx = 0;
    for (;;) {
      if (!doneA && line === relA) {
        startNode = tn;
        startOffset = idx;
        doneA = true;
      }
      if (!doneB && line === relB) {
        const nl = text.indexOf("\n", idx);
        endNode = tn;
        endOffset = nl === -1 ? text.length : nl;
        doneB = true;
        break;
      }
      const nl = text.indexOf("\n", idx);
      if (nl === -1) break;
      line++;
      idx = nl + 1;
      if (doneA && line > relB) break;
    }
  }
  if (!doneA || !doneB) return null;
  const range = document.createRange();
  range.setStart(startNode!, startOffset);
  range.setEnd(endNode!, endOffset);
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0);
  if (rects.length === 0) return null;
  const top = Math.min(...rects.map((r) => r.top));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  if (bottom <= top) return null;
  return { top: top - containerTop, height: bottom - top };
}

export class Highlighter {
  private reverseIndex = new Map<string, CitedRef[]>();
  private badgeByBlock = new Map<string, HTMLElement>();
  private ordinalBadgeByBlock = new Map<string, HTMLElement>();
  private itemLabels = new Map<string, string>();
  /** 代码块行级高亮层（导读锚点指向代码块内某几行时精确点亮）。 */
  private codeOverlays = new Map<string, HTMLElement[]>();
  /** 行级高亮的语义信息：字体/异步高亮导致的布局变化后需要重测位置。 */
  private overlayMeta: {
    el: HTMLElement;
    block: BlockInfo;
    sources: Source[];
    docKey: string;
  }[] = [];

  constructor(private container: HTMLElement) {}

  /** Full pass after (re)rendering the document HTML. */
  render(
    doc: { blocks: BlockInfo[]; mapping: MappingDoc },
    activeSummaryId: string | null,
    docKey: string,
  ): void {
    this.teardown();
    this.reverseIndex = buildReverseIndex(doc.mapping.items, docKey);
    this.itemLabels.clear();
    doc.mapping.items.forEach((item, i) => this.itemLabels.set(item.id, `S${i + 1}`));

    for (const block of doc.blocks) {
      const el = this.container.querySelector<HTMLElement>(`[data-block-id="${block.id}"]`);
      if (!el) continue;
      this.applyVisual(el, block, doc.mapping, activeSummaryId, docKey);
    }

    // 行级高亮的位置依赖布局与字体；页面加载早期（字体未换、hljs 未完成）
    // 测量可能失准——布局稳定后重测一次。
    if (this.overlayMeta.length > 0) {
      requestAnimationFrame(() => this.rebuildCodeOverlays());
      document.fonts?.ready.then(() => this.rebuildCodeOverlays());
    }
  }

  /** 按记录的语义信息重新测量并重建行级高亮层。 */
  private rebuildCodeOverlays(): void {
    for (const m of this.overlayMeta) {
      this.removeCodeOverlays(m.block.id);
      this.applyCodeOverlay(m.el, m.block, m.sources, m.docKey);
    }
  }

  private applyVisual(
    el: HTMLElement,
    block: BlockInfo,
    mapping: MappingDoc,
    activeSummaryId: string | null,
    docKey: string,
  ): void {
    const blockId = block.id;
    const visual = computeBlockVisual(blockId, this.reverseIndex, mapping, activeSummaryId);
    const isCodeBlock = el.tagName === "PRE";
    el.classList.add(CLASS_BASE);
    el.classList.toggle("lr-cited", visual.cited.length > 0);
    // 代码块不叠加块级底色：激活时只显示行级高亮（overlay），避免双层高亮。
    el.classList.toggle("lr-active", visual.active && !isCodeBlock);
    el.removeAttribute("data-active-ordinal");
    if (visual.active && visual.activeOrdinal != null) {
      el.setAttribute("data-active-ordinal", String(visual.activeOrdinal));
    }
    this.removeCodeOverlays(blockId);
    if (visual.active) {
      const item = mapping.items.find((i) => i.id === activeSummaryId);
      if (item) {
        this.applyCodeOverlay(el, block, item.sources, docKey);
        // 记录语义信息供布局稳定后重测。
        this.overlayMeta = this.overlayMeta.filter((m) => m.block.id !== blockId);
        this.overlayMeta.push({ el, block, sources: item.sources, docKey });
      }
    }

    // 表格行的序号角标用真实元素插入首个单元格：<tr> 的 position:relative
    // 在 Chromium 中被忽略，::before 绝对定位会漂移导致错位。
    this.removeOrdinalBadge(blockId);
    if (visual.active && visual.activeOrdinal != null && el.tagName === "TR") {
      const firstCell = el.querySelector("td,th");
      if (firstCell) {
        const badge = document.createElement("span");
        badge.className = "lr-ordinal-badge";
        badge.textContent = String(visual.activeOrdinal);
        firstCell.prepend(badge);
        this.ordinalBadgeByBlock.set(blockId, badge);
      }
    }

    // cited 角标放行尾：普通块在元素末尾，表格行放最后一个单元格。
    this.removeBadge(blockId);
    if (visual.cited.length > 0) {
      const badge = this.makeBadge(visual, mapping);
      let host: Element = el;
      if (el.tagName === "TR") {
        const cells = el.querySelectorAll("td,th");
        if (cells.length) host = cells[cells.length - 1];
      }
      host.appendChild(badge);
      this.badgeByBlock.set(blockId, badge);
    }
  }

  private makeBadge(visual: BlockVisual, mapping: MappingDoc): HTMLElement {
    const badge = document.createElement("span");
    badge.className = "lr-cited-badges";
    const { visible, hidden } = collapseBadges(visual.cited.map((r) => r.label));
    for (const label of visible) {
      const chip = document.createElement("span");
      chip.className = "lr-badge-chip";
      chip.textContent = label;
      const ref = visual.cited.find((r) => r.label === label);
      const item = mapping.items.find((i) => i.id === ref?.itemId);
      chip.title = item?.summary.slice(0, 80) ?? label;
      badge.appendChild(chip);
    }
    if (hidden > 0) {
      const more = document.createElement("span");
      more.className = "lr-badge-more";
      more.textContent = `+${hidden}`;
      more.title = visual.cited
        .slice(3)
        .map((r) => `${r.label} ${mapping.items.find((i) => i.id === r.itemId)?.summary.slice(0, 60) ?? ""}`)
        .join("\n");
      badge.appendChild(more);
    }
    badge.addEventListener("click", (e) => e.stopPropagation());
    return badge;
  }

  private removeBadge(blockId: string): void {
    const old = this.badgeByBlock.get(blockId);
    if (old) {
      old.remove();
      this.badgeByBlock.delete(blockId);
    }
  }

  private removeOrdinalBadge(blockId: string): void {
    const old = this.ordinalBadgeByBlock.get(blockId);
    if (old) {
      old.remove();
      this.ordinalBadgeByBlock.delete(blockId);
    }
  }

  /** 代码块行级高亮：导读锚点指向代码块内的行范围时，在 pre 上叠加
   * 半透明高亮条，只点亮那几行（其余行不受影响）。位置用 Range 实测。 */
  private applyCodeOverlay(
    el: HTMLElement,
    block: BlockInfo,
    sources: Source[],
    docKey: string,
  ): void {
    if (el.tagName !== "PRE") return;
    const code = el.querySelector("code");
    if (!code) return;
    const contentW = Math.max(code.scrollWidth, el.clientWidth, 100);
    const preTop = el.getBoundingClientRect().top;

    for (const src of sources) {
      if (src.block_id !== block.id) continue;
      if (src.doc !== docKey && src.doc !== "") continue;
      const range = parseAnchorLines(src.anchor_lines);
      if (!range) continue;
      const [a, b] = range;
      // 原文绝对行 → 相对代码块内容的 1-based 行。块的 start_line 是 ``` 行，
      // pre 内容从 start_line+1 开始；end_line 是结束 ``` 行。
      const codeLines = block.end_line - block.start_line - 1;
      let relA = a - block.start_line;
      let relB = b - block.start_line;
      if (relA < 1) relA = 1;
      if (relB > codeLines) relB = codeLines;
      if (relA > relB) continue;

      const pos = locateCodeLines(code, relA, relB, preTop);
      if (!pos) continue;
      // Range rect 是视口坐标：pre 自身有滚动（scrollTop>0）时实测值比
      // 内容坐标偏上，必须补回 scrollTop 才是 overlay 的正确 top。
      const overlay = document.createElement("div");
      overlay.className = "lr-code-overlay";
      overlay.style.top = `${pos.top + el.scrollTop}px`;
      overlay.style.height = `${pos.height}px`;
      overlay.style.width = `${contentW}px`;
      el.appendChild(overlay);
      const list = this.codeOverlays.get(block.id) ?? [];
      list.push(overlay);
      this.codeOverlays.set(block.id, list);
    }
  }

  private removeCodeOverlays(blockId: string): void {
    const list = this.codeOverlays.get(blockId);
    if (list) {
      list.forEach((o) => o.remove());
      this.codeOverlays.delete(blockId);
    }
  }

  /** Re-apply visuals for a new active selection (cheap targeted pass). */
  setActive(
    doc: { blocks: BlockInfo[]; mapping: MappingDoc },
    activeSummaryId: string | null,
    docKey: string,
  ): void {
    this.render(doc, activeSummaryId, docKey);
  }

  private teardown(): void {
    this.badgeByBlock.forEach((badge) => badge.remove());
    this.badgeByBlock.clear();
    this.ordinalBadgeByBlock.forEach((badge) => badge.remove());
    this.ordinalBadgeByBlock.clear();
    this.codeOverlays.forEach((list) => list.forEach((o) => o.remove()));
    this.codeOverlays.clear();
    this.overlayMeta = [];
  }
}
