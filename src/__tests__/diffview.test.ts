import { describe, expect, it } from "vitest";

import { parseDiff } from "../diffview";

describe("parseDiff", () => {
  it("pairs del/add blocks side by side with blank padding", () => {
    const d = parseDiff(
      [
        "--- a/src/A.java",
        "+++ b/src/A.java",
        "@@ -1,3 +1,4 @@",
        "  context",
        "-old one",
        "-old two",
        "+new one",
        "+new two",
        "+new three",
        "  tail",
      ].join("\n"),
    );
    expect(d.file).toBe("src/A.java");
    expect(d.additions).toBe(3);
    expect(d.deletions).toBe(2);
    // hunk 行占两列同一条
    expect(d.rows[0].left.kind).toBe("hunk");
    // 上下文（unified 前缀空格被剥掉一层）
    expect(d.rows[1]).toEqual({
      left: { kind: "ctx", text: " context" },
      right: { kind: "ctx", text: " context" },
    });
    // del 块 2 行 vs add 块 3 行：缺的一侧补空行
    expect(d.rows[2].left).toEqual({ kind: "del", text: "old one" });
    expect(d.rows[2].right).toEqual({ kind: "add", text: "new one" });
    expect(d.rows[3].left).toEqual({ kind: "del", text: "old two" });
    expect(d.rows[3].right).toEqual({ kind: "add", text: "new two" });
    expect(d.rows[4]).toEqual({
      left: { kind: "empty", text: "" },
      right: { kind: "add", text: "new three" },
    });
    expect(d.rows[5].left.kind).toBe("ctx");
  });

  it("renders add-only blocks with empty left column", () => {
    const d = parseDiff("手写前\n+第一行新增\n+第二行新增\n");
    expect(d.rows).toEqual([
      { left: { kind: "ctx", text: "手写前" }, right: { kind: "ctx", text: "手写前" } },
      { left: { kind: "empty", text: "" }, right: { kind: "add", text: "第一行新增" } },
      { left: { kind: "empty", text: "" }, right: { kind: "add", text: "第二行新增" } },
    ]);
  });

  it("treats bare lines as context and trims fence padding", () => {
    const d = parseDiff("\n上下文顶格\n");
    expect(d.rows).toEqual([
      { left: { kind: "ctx", text: "上下文顶格" }, right: { kind: "ctx", text: "上下文顶格" } },
    ]);
  });

  it("skips index/diff headers and no-newline markers", () => {
    const d = parseDiff(
      [
        "diff --git a/x b/x",
        "index abc..def 100644",
        "--- a/x",
        "+++ b/x",
        "-a\\ No newline at end of file".replace("\\ No newline", "-"),
        "+b",
      ].join("\n"),
    );
    expect(d.deletions).toBe(1);
    expect(d.additions).toBe(1);
    expect(d.rows.length).toBe(1);
  });

  it("handles CRLF and prefers the +++ filename", () => {
    const d = parseDiff("--- a/old.txt\r\n+++ b/new.txt\r\n+x\r\n");
    expect(d.file).toBe("new.txt");
    expect(d.rows[0].right).toEqual({ kind: "add", text: "x" });
  });

  it("returns empty rows for blank source", () => {
    expect(parseDiff("").rows).toEqual([]);
  });
});
