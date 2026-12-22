import { describe, expect, it } from "vitest";

import {
  extractNoteKeys,
  findNoteAnchor,
  makeNoteAnchor,
} from "../notes";

describe("makeNoteAnchor / extractNoteKeys", () => {
  it("roundtrips anchor syntax", () => {
    const anchor = makeNoteAnchor("fnv1a64:abc");
    expect(anchor).toBe("[¶](lanread://s/fnv1a64:abc)");
    const text = `我的想法 ${anchor}\n另一行`;
    expect(extractNoteKeys(text)).toEqual(new Set(["fnv1a64:abc"]));
  });

  it("collects multiple keys and dedupes", () => {
    const text = [
      "第一条 [¶](lanread://s/k1)",
      "第二条 [¶](lanread://s/k2) [¶](lanread://s/k1)",
    ].join("\n");
    expect(extractNoteKeys(text)).toEqual(new Set(["k1", "k2"]));
  });

  it("ignores lookalike syntax and doc anchors", () => {
    const text = [
      "[文字](lanread://L12)",          // 原文行号锚点不是条目关联
      "[¶](lanread://r26/L3)",          // 多来源摘要锚点不是条目关联
      "[x](lanread://s/) ",             // 空 key 无效
      "plain [¶](http://example.com)",  // 非 lanread 协议
    ].join("\n");
    expect(extractNoteKeys(text)).toEqual(new Set());
  });

  it("handles empty text", () => {
    expect(extractNoteKeys("")).toEqual(new Set());
    expect(findNoteAnchor("", "k1")).toBeNull();
  });
});

describe("findNoteAnchor", () => {
  it("locates the first anchor of an item with exact offsets", () => {
    const text = "前置文字 [¶](lanread://s/k1) 中间 [¶](lanread://s/k2) [¶](lanread://s/k1)";
    const hit = findNoteAnchor(text, "k1");
    expect(hit).not.toBeNull();
    expect(text.slice(hit!.start, hit!.end)).toBe("[¶](lanread://s/k1)");
    // 第一个 k1 的位置
    expect(hit!.start).toBe(5);
    // k2 也能找到
    const hit2 = findNoteAnchor(text, "k2");
    expect(text.slice(hit2!.start, hit2!.end)).toBe("[¶](lanread://s/k2)");
  });

  it("returns null when the item has no anchor", () => {
    expect(findNoteAnchor("没有锚点 [¶](lanread://s/other)", "k1")).toBeNull();
  });
});
