import { describe, expect, it } from "vitest";

import { localImagePath } from "../components/DocView";

const DOC = "C:/home/doc/git/dts/DTS-修改数据连接/DTS-修改数据连接.md";

describe("localImagePath", () => {
  it("resolves a plain relative path against the doc directory", () => {
    expect(localImagePath(DOC, "图片和附件/image.png")).toBe(
      "C:/home/doc/git/dts/DTS-修改数据连接/图片和附件/image.png",
    );
  });

  it("decodes URL-encoded paths (飞书导出 image%202.png → image 2.png)", () => {
    expect(localImagePath(DOC, "图片和附件/image%202.png")).toBe(
      "C:/home/doc/git/dts/DTS-修改数据连接/图片和附件/image 2.png",
    );
    expect(localImagePath(DOC, "%E5%9B%BE%E7%89%87/x.png")).toBe(
      "C:/home/doc/git/dts/DTS-修改数据连接/图片/x.png",
    );
  });

  it("keeps paths with invalid percent sequences as-is", () => {
    expect(localImagePath(DOC, "图片和附件/100%off.png")).toBe(
      "C:/home/doc/git/dts/DTS-修改数据连接/图片和附件/100%off.png",
    );
  });

  it("strips query and hash fragments", () => {
    expect(localImagePath(DOC, "img/x.png?v=1#frag")).toBe(
      "C:/home/doc/git/dts/DTS-修改数据连接/img/x.png",
    );
  });

  it("normalizes backslash separators", () => {
    expect(localImagePath("C:\\docs\\a.md", "图片和附件\\image 1.png")).toBe(
      "C:/docs/图片和附件/image 1.png",
    );
  });

  it("returns null for external or already-local sources", () => {
    expect(localImagePath(DOC, "https://example.com/a.png")).toBeNull();
    expect(localImagePath(DOC, "http://example.com/a.png")).toBeNull();
    expect(localImagePath(DOC, "data:image/png;base64,AAAA")).toBeNull();
    expect(localImagePath(DOC, "asset://localhost/x")).toBeNull();
    expect(localImagePath(DOC, "blob:x")).toBeNull();
    expect(localImagePath(DOC, "/absolute/x.png")).toBeNull();
    expect(localImagePath(DOC, "")).toBeNull();
  });

  it("handles Windows-style doc paths", () => {
    expect(localImagePath("C:\\home\\doc\\git\\dts\\A\\A.md", "图片和附件/image%201.png")).toBe(
      "C:/home/doc/git/dts/A/图片和附件/image 1.png",
    );
  });
});
