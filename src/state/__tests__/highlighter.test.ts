import { describe, expect, it } from "vitest";

import {
  buildReverseIndex,
  collapseBadges,
  computeBlockVisual,
} from "../highlighter";
import { worstStatus } from "../../components/SummaryPanel";
import type { Item, MappingDoc, Priority } from "../../types";

function item(id: string, topicId: string, priority: Priority, blocks: string[], pinned = false, manual = false): Item {
  return {
    id,
    item_key: `key-${id}`,
    topic_id: topicId,
    priority,
    summary: `要点 ${id}`,
    sources: blocks.map((b, j) => ({
      doc: "",
      block_id: b,
      norm_hash: "fnv1a64:00",
      excerpt: "原文",
      anchor_lines: `L${j + 1}`,
      status: "matched" as const,
    })),
    pinned,
    manual_override: manual,
  };
}

const mapping: MappingDoc = {
  schema_version: 1,
  doc_path: "doc.md",
  doc_paths: ["doc.md"],
  summary_path: "doc.summary.md",
  doc_hash: "sha256:x",
  generated_at: "2026-12-21T00:00:00Z",
  topics: [
    { id: "t1", title: "核心结论", priority: "must_read" },
    { id: "t2", title: "易错点", priority: "suggested" },
  ],
  items: [
    item("s1", "t1", "must_read", ["b_2", "b_3"], true),
    item("s2", "t1", "suggested", ["b_3"]),
    item("s3", "t2", "optional", ["b_9"]),
  ],
  ui_state: {
    split_ratio: 0.38,
    last_active_summary_id: null,
    summary_scroll_ratio: 0,
    doc_scroll_ratio: 0,
    view_mode: "reading",
  },
};

describe("buildReverseIndex", () => {
  it("maps blocks to citing refs with ordinals", () => {
    const index = buildReverseIndex(mapping.items, "main");
    expect(index.get("b_2")?.map((r) => r.itemId)).toEqual(["s1"]);
    // b_3 cited by both s1 and s2.
    expect(index.get("b_3")?.map((r) => r.itemId)).toEqual(["s1", "s2"]);
    expect(index.get("b_3")?.[0].ordinal).toBe(2);
    expect(index.get("b_3")?.[1].ordinal).toBe(1);
    // Labels follow item order.
    expect(index.get("b_2")?.[0].label).toBe("S1");
    expect(index.get("b_9")?.[0].label).toBe("S3");
  });
});

describe("computeBlockVisual", () => {
  it("active marks ordinal and keeps cited badges", () => {
    const visual = computeBlockVisual("b_3", buildReverseIndex(mapping.items, "main"), mapping, "s1");
    expect(visual.active).toBe(true);
    expect(visual.activeOrdinal).toBe(2);
    expect(visual.cited).toHaveLength(2);
    expect(visual.pinned).toBe(true);
  });

  it("non-active block stays cited only", () => {
    const visual = computeBlockVisual("b_2", buildReverseIndex(mapping.items, "main"), mapping, null);
    expect(visual.active).toBe(false);
    expect(visual.cited).toHaveLength(1);
    expect(visual.pinned).toBe(true);
    expect(visual.activeOrdinal).toBeNull();
  });

  it("unreferenced block is plain", () => {
    const visual = computeBlockVisual("b_77", buildReverseIndex(mapping.items, "main"), mapping, null);
    expect(visual).toEqual({ cited: [], pinned: false, active: false, activeOrdinal: null });
  });
});

describe("collapseBadges", () => {
  it("keeps three or fewer", () => {
    expect(collapseBadges(["S1"])).toEqual({ visible: ["S1"], hidden: 0 });
    expect(collapseBadges(["S1", "S2", "S3"])).toEqual({
      visible: ["S1", "S2", "S3"],
      hidden: 0,
    });
  });
  it("folds beyond three into +N", () => {
    const r = collapseBadges(["S1", "S2", "S3", "S4", "S5"]);
    expect(r.visible).toEqual(["S1", "S2", "S3"]);
    expect(r.hidden).toBe(2);
  });
});

describe("worstStatus", () => {
  it("picks the worst status across sources", () => {
    const it0 = item("x", "t1", "suggested", ["b_1"]);
    it0.sources[0].status = "drifted";
    expect(worstStatus(it0)).toBe("drifted");
    it0.sources[0].status = "stale";
    expect(worstStatus(it0)).toBe("stale");
  });
});
