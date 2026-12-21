import { describe, expect, it } from "vitest";

import { initialState, Store } from "../store";
import type { DocumentPayload, Item } from "../../types";

function payloadWithItems(ids: string[], hash = "sha256:aaa"): DocumentPayload {
  return {
    doc_path: "doc.md",
    summary_path: "doc.summary.md",
    doc_hash: hash,
    content: "x",
    html: "<p data-block-id=\"b_1\">x</p>",
    blocks: [{ id: "b_1", kind: "paragraph", start_line: 1, end_line: 1, start_byte: 0, end_byte: 1, excerpt: "x" }],
    mapping: {
      schema_version: 1,
      doc_path: "doc.md",
      summary_path: "doc.summary.md",
      doc_hash: hash,
      generated_at: "2026-12-21T00:00:00Z",
      topics: [],
      items: ids.map(
        (id): Item => ({
          id,
          item_key: `k-${id}`,
          topic_id: "t1",
          priority: "suggested",
          summary: id,
          sources: [],
          pinned: false,
          manual_override: false,
        }),
      ),
      ui_state: {
        split_ratio: 0.38,
        last_active_summary_id: null,
        summary_scroll_ratio: 0,
        doc_scroll_ratio: 0,
        view_mode: "reading",
      },
    },
    summary_exists: true,
    summary_html: null,
  };
}

describe("Store", () => {
  it("notifies subscribers on set", () => {
    const store = new Store();
    let seen: number | undefined;
    store.subscribe((s) => (seen = (s as unknown as { tick?: number }).tick));
    store.set({ tick: 1 } as never);
    expect(seen).toBe(1);
  });

  it("applyPayload with a dirty editor defers into pendingPayload", () => {
    const store = new Store();
    store.set({ docDirty: true });
    const p = payloadWithItems(["s1"]);
    store.applyPayload(p);
    expect(store.get().pendingPayload).toBe(p);
    expect(store.get().payload).toBeNull();
  });

  it("force applies and clears pending", () => {
    const store = new Store();
    store.set({ docDirty: true });
    store.applyPayload(payloadWithItems(["s1"]), { force: true });
    expect(store.get().pendingPayload).toBeNull();
    expect(store.get().payload?.doc_hash).toBe("sha256:aaa");
    expect(store.get().editorBaseHash).toBe("sha256:aaa");
  });

  it("drops stale activeSummaryId when item disappears", () => {
    const store = new Store();
    store.applyPayload(payloadWithItems(["s1", "s2"]));
    store.set({ activeSummaryId: "s2" });
    store.applyPayload(payloadWithItems(["s1"]), { force: true });
    expect(store.get().activeSummaryId).toBeNull();
  });

  it("keeps active id when still present", () => {
    const store = new Store();
    store.applyPayload(payloadWithItems(["s1", "s2"]));
    store.set({ activeSummaryId: "s1" });
    store.applyPayload(payloadWithItems(["s1", "s2"]), { force: true });
    expect(store.get().activeSummaryId).toBe("s1");
  });

  it("initialState detects narrow via width", () => {
    const s = initialState();
    expect(typeof s.narrow).toBe("boolean");
    expect(s.viewMode).toBe("reading");
  });
});
