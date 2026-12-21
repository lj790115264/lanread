/**
 * Highlight state machine (design §5.1/§5.2): base → cited → pinned →
 * active, with citation badges, ordinal badges, viewport-off hint and the
 * manual re-selection mode.
 *
 * Pure index/badge logic is exported for unit tests; the class only wires it
 * to the DOM.
 */

import type { Item, MappingDoc, Priority } from "../types";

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
  pinned: boolean;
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
  // Design §5.1: pinned 色条在 active 时保留（底色被 active 覆盖，但
  // border-left 不消失），因此 pinned 判定不受 activeSelection 影响。
  const pinned = refs.some((r) => mapping.items.find((i) => i.id === r.itemId)?.pinned);
  return { cited: refs, pinned, active, activeOrdinal };
}

/** cited 角标折叠：>3 个显示前 3 个 + "+N"。 */
export function collapseBadges(labels: string[]): { visible: string[]; hidden: number } {
  if (labels.length <= 3) {
    return { visible: labels, hidden: 0 };
  }
  return { visible: labels.slice(0, 3), hidden: labels.length - 3 };
}

const CLASS_BASE = "lr-block";

export class Highlighter {
  private reverseIndex = new Map<string, CitedRef[]>();
  private observer: IntersectionObserver | null = null;
  private badgeByBlock = new Map<string, HTMLElement>();
  private ordinalBadgeByBlock = new Map<string, HTMLElement>();
  private selectingFor: string | null = null;
  private selected: string[] = [];
  private itemLabels = new Map<string, string>();

  constructor(
    private container: HTMLElement,
    private onViewBadge: (itemId: string | null) => void,
    private onSelect: (blockIds: string[]) => void,
  ) {}

  /** Full pass after (re)rendering the document HTML. */
  render(
    doc: { blocks: { id: string }[]; mapping: MappingDoc },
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
      this.applyVisual(el, block.id, doc.mapping, activeSummaryId);
    }
  }

  private applyVisual(
    el: HTMLElement,
    blockId: string,
    mapping: MappingDoc,
    activeSummaryId: string | null,
  ): void {
    const visual = computeBlockVisual(blockId, this.reverseIndex, mapping, activeSummaryId);
    el.classList.add(CLASS_BASE);
    el.classList.toggle("lr-cited", visual.cited.length > 0);
    el.classList.toggle("lr-pinned", visual.pinned);
    el.classList.toggle("lr-active", visual.active);
    el.classList.toggle("lr-selecting", this.selectingFor !== null);
    el.classList.toggle("lr-selected", this.selected.includes(blockId));
    el.removeAttribute("data-active-ordinal");
    if (visual.active && visual.activeOrdinal != null) {
      el.setAttribute("data-active-ordinal", String(visual.activeOrdinal));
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

  /** Re-apply visuals for a new active selection (cheap targeted pass). */
  setActive(
    doc: { blocks: { id: string }[]; mapping: MappingDoc },
    activeSummaryId: string | null,
    docKey: string,
  ): void {
    this.render(doc, activeSummaryId, docKey);
    this.observeActive(doc, activeSummaryId, docKey);
  }

  /** 视口外检测：激活的 sources 都不在视口内时回调。 */
  private observeActive(
    doc: { blocks: { id: string }[]; mapping: MappingDoc },
    activeSummaryId: string | null,
    docKey: string,
  ): void {
    this.observer?.disconnect();
    this.onViewBadge(null);
    if (!activeSummaryId) return;
    const activeItem = doc.mapping.items.find((i) => i.id === activeSummaryId);
    if (!activeItem) return;
    const els = activeItem.sources
      .filter((s) => s.doc === docKey || s.doc === "")
      .map((s) => this.container.querySelector<HTMLElement>(`[data-block-id="${s.block_id}"]`))
      .filter((el): el is HTMLElement => el !== null);
    if (els.length === 0) {
      this.onViewBadge(activeSummaryId);
      return;
    }
    let inside = 0;
    this.observer = new IntersectionObserver(
      (entries) => {
        inside = entries.filter((e) => e.isIntersecting).length;
      },
      { threshold: 0.01 },
    );
    els.forEach((el) => this.observer!.observe(el));
    // Give the observer a tick, then report.
    requestAnimationFrame(() => {
      setTimeout(() => {
        this.onViewBadge(inside === 0 ? activeSummaryId : null);
      }, 120);
    });
  }

  /** Manual re-selection mode (design §4.3 manual_override). */
  enterSelectMode(itemId: string): void {
    this.selectingFor = itemId;
    this.selected = [];
    this.container.classList.add("lr-select-mode");
  }

  exitSelectMode(): void {
    this.selectingFor = null;
    this.selected = [];
    this.container.classList.remove("lr-select-mode");
    this.container
      .querySelectorAll(".lr-selected")
      .forEach((el) => el.classList.remove("lr-selected"));
  }

  get isSelecting(): boolean {
    return this.selectingFor !== null;
  }

  get selectingItem(): string | null {
    return this.selectingFor;
  }

  get currentSelection(): string[] {
    return [...this.selected];
  }

  /** Toggle a block in the selection set; returns the current selection. */
  toggleSelect(blockId: string): string[] {
    const idx = this.selected.indexOf(blockId);
    if (idx >= 0) {
      this.selected.splice(idx, 1);
      this.container
        .querySelectorAll(`[data-block-id="${blockId}"]`)
        .forEach((el) => el.classList.remove("lr-selected"));
    } else {
      this.selected.push(blockId);
      this.container
        .querySelectorAll(`[data-block-id="${blockId}"]`)
        .forEach((el) => el.classList.add("lr-selected"));
    }
    this.onSelect([...this.selected]);
    return [...this.selected];
  }

  private teardown(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.badgeByBlock.forEach((badge) => badge.remove());
    this.badgeByBlock.clear();
    this.ordinalBadgeByBlock.forEach((badge) => badge.remove());
    this.ordinalBadgeByBlock.clear();
  }
}
