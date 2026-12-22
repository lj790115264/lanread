import { describe, expect, it } from "vitest";

import { initialState, Store } from "../store";
import type { BlockInfo, DocInfo, DocumentPayload, Item } from "../../types";

const block: BlockInfo = {
  id: "b_1",
  kind: "paragraph",
  start_line: 1,
  end_line: 1,
  start_byte: 0,
  end_byte: 1,
  excerpt: "x",
};

function doc(key: string, hash: string): DocInfo {
  return {
    key,
    path: `C:/docs/${key}.md`,
    doc_hash: hash,
    content: "x",
    html: "<p data-block-id=\"b_1\">x</p>",
    blocks: [block],
  };
}

function payloadWithItems(ids: string[], docs: DocInfo[]): DocumentPayload {
  return {
    docs,
    active_doc: docs[0].key,
    summary_path: "doc.summary.md",
    mapping: {
      schema_version: 1,
      doc_path: docs[0].path,
      doc_paths: docs.map((d) => d.path),
      summary_path: "doc.summary.md",
      doc_hash: docs[0].doc_hash,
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
        }),
      ),
      ui_state: {
        split_ratio: 0.38,
        last_active_summary_id: null,
        summary_scroll_ratio: 0,
        doc_scroll_ratio: 0,
        view_mode: "reading",
        notes_visible: true,
        notes_ratio: 0.24,
      },
    },
    summary_exists: true,
    summary_html: null,
    notes: null,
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
    const p = payloadWithItems(["s1"], [doc("main", "sha256:aaa")]);
    store.applyPayload(p);
    expect(store.get().pendingPayload).toBe(p);
    expect(store.get().payload).toBeNull();
  });

  it("force applies and clears pending", () => {
    const store = new Store();
    store.set({ docDirty: true });
    store.applyPayload(payloadWithItems(["s1"], [doc("main", "sha256:aaa")]), { force: true });
    expect(store.get().pendingPayload).toBeNull();
    expect(store.get().payload?.docs[0].doc_hash).toBe("sha256:aaa");
    expect(store.activeDoc()?.key).toBe("main");
  });

  it("drops stale activeSummaryId when item disappears", () => {
    const store = new Store();
    store.applyPayload(payloadWithItems(["s1", "s2"], [doc("main", "h")]));
    store.set({ activeSummaryId: "s2" });
    store.applyPayload(payloadWithItems(["s1"], [doc("main", "h")]), { force: true });
    expect(store.get().activeSummaryId).toBeNull();
  });

  it("keeps active id when still present", () => {
    const store = new Store();
    store.applyPayload(payloadWithItems(["s1", "s2"], [doc("main", "h")]));
    store.set({ activeSummaryId: "s1" });
    store.applyPayload(payloadWithItems(["s1", "s2"], [doc("main", "h")]), { force: true });
    expect(store.get().activeSummaryId).toBe("s1");
  });

  it("multi-doc: keeps the focused doc, falls back to primary", () => {
    const store = new Store();
    const docs = [doc("r26", "h1"), doc("r30", "h2")];
    store.applyPayload(payloadWithItems(["s1"], docs));
    store.set({ activeDocKey: "r30" });
    // Refresh where r30 still exists → stays focused.
    store.applyPayload(payloadWithItems(["s1"], docs), { force: true });
    expect(store.get().activeDocKey).toBe("r30");
    expect(store.activeDoc()?.key).toBe("r30");
    // r30 removed → falls back to payload.active_doc (primary).
    store.applyPayload(payloadWithItems(["s1"], [doc("r26", "h1")]), { force: true });
    expect(store.get().activeDocKey).toBe("r26");
  });

  it("initialState detects narrow via width", () => {
    const s = initialState();
    expect(typeof s.narrow).toBe("boolean");
    expect(s.viewMode).toBe("reading");
  });
});
