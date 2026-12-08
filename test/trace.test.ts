import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isAsset, isProblem, readTrace, shortUrl } from "../src/trace.js";
import { readZip } from "../src/zip.js";
import { makeZip, tmpDir, traceFiles } from "./helpers.js";

describe("readZip", () => {
  it("reads stored and deflated entries", () => {
    for (const deflate of [true, false]) {
      const zip = readZip(makeZip({ "a.txt": "hello", "dir/b.txt": "world ".repeat(100) }, deflate));
      expect([...zip.keys()]).toEqual(["a.txt", "dir/b.txt"]);
      expect(zip.get("a.txt")!().toString()).toBe("hello");
      expect(zip.get("dir/b.txt")!().toString()).toBe("world ".repeat(100));
    }
  });

  it("rejects a file that is not a zip", () => {
    expect(() => readZip(Buffer.from("not a zip at all, just text"))).toThrow(/not a zip file/);
  });
});

describe("readTrace", () => {
  const dir = tmpDir();
  const zipPath = join(dir, "trace.zip");
  writeFileSync(zipPath, makeZip(traceFiles()));

  it("reads every context's network file, skipping data: URLs and cut-off lines", () => {
    const t = readTrace(zipPath);
    expect(t.calls).toHaveLength(5);
    expect(t.calls.map((c) => c.at)).toEqual([0, 0.5, 1, 2, 3]);
  });

  it("finds failed steps by title and test errors, colours removed", () => {
    const t = readTrace(zipPath);
    expect(t.failedSteps).toEqual([
      { step: "Expect toBeVisible", error: "Error: expect(locator).toBeVisible() failed | Locator: getByTestId('cart-count')" },
    ]);
    expect(t.testErrors).toEqual(["Test timeout of 30000ms exceeded."]);
  });

  it("reads an unzipped trace folder the same way", () => {
    const unzipped = join(dir, "unzipped");
    mkdirSync(unzipped);
    for (const [name, text] of Object.entries(traceFiles())) writeFileSync(join(unzipped, name), text);
    const a = readTrace(zipPath);
    const b = readTrace(unzipped);
    expect(b.calls).toEqual(a.calls);
    expect(b.failedSteps).toEqual(a.failedSteps);
  });

  it("never keeps headers", () => {
    expect(JSON.stringify(readTrace(zipPath))).not.toContain("secret-token");
  });

  it("explains a missing file and a non-trace zip", () => {
    expect(() => readTrace(join(dir, "nope.zip"))).toThrow(/no trace at/);
    const other = join(dir, "other.zip");
    writeFileSync(other, makeZip({ "readme.txt": "hi" }));
    expect(() => readTrace(other)).toThrow(/holds no trace data/);
    const bad = join(dir, "bad.zip");
    writeFileSync(bad, "garbage");
    expect(() => readTrace(bad)).toThrow(/not a readable trace zip/);
  });
});

describe("URL helpers", () => {
  it("tells assets from calls", () => {
    expect(isAsset("https://x.example/assets/app.js?v=3")).toBe(true);
    expect(isAsset("https://x.example/font.woff2")).toBe(true);
    expect(isAsset("https://x.example/api/cart")).toBe(false);
  });

  it("flags errors and unanswered requests", () => {
    expect(isProblem({ at: 0, method: "GET", status: 500, ms: 1, url: "" })).toBe(true);
    expect(isProblem({ at: 0, method: "GET", status: -1, ms: -1, url: "" })).toBe(true);
    expect(isProblem({ at: 0, method: "GET", status: 204, ms: 1, url: "" })).toBe(false);
  });

  it("drops the origin and cuts a long query", () => {
    expect(shortUrl("https://x.example/api/a?b=1")).toBe("/api/a?b=1");
    expect(shortUrl(`https://x.example/api/a?q=${"z".repeat(200)}`, 10)).toBe("/api/a?q=zzzzzzz...");
    expect(shortUrl("https://x.example/a?access_token=t0k&page=2")).toBe("/a?access_token=***&page=2");
  });
});
