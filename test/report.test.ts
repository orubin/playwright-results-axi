import { describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  countVerdicts,
  errorSignature,
  findReport,
  findTests,
  groupFailures,
  localAttachmentPath,
  parseReport,
  reconciles,
  verdictOf,
} from "../src/report.js";
import { baseReport, emptyReport, headReport, tmpDir, writeJson } from "./helpers.js";

describe("parseReport", () => {
  const report = parseReport(baseReport(), "base.json");

  it("flattens nested suites into one row per test and project", () => {
    expect(report.tests).toHaveLength(8);
    expect(report.projects.sort()).toEqual(["chromium", "firefox"]);
  });

  it("keeps describe blocks but not the file suite", () => {
    const removes = report.tests.find((t) => t.title === "removes an item")!;
    expect(removes.describe).toEqual(["cart", "checkout"]);
  });

  it("gives every verdict, telling skipped from did-not-run", () => {
    const c = countVerdicts(report.tests);
    expect(c).toMatchObject({ passed: 1, failed: 3, flaky: 1, skipped: 1, interrupted: 1, "did-not-run": 1, total: 8 });
  });

  it("agrees with the report's own stats", () => {
    expect(reconciles(report)).toBe(true);
    expect(reconciles(parseReport(headReport()))).toBe(true);
  });

  it("adds @project to a ref only where one file:line runs in several projects", () => {
    const refs = report.tests.map((t) => t.ref);
    expect(refs).toContain("cart.spec.ts:10@chromium");
    expect(refs).toContain("cart.spec.ts:10@firefox");
    expect(refs).toContain("login.spec.ts:5");
  });

  it("takes the error of the last failed attempt, colours and CI root removed", () => {
    const t = report.tests.find((x) => x.ref === "cart.spec.ts:10@firefox")!;
    expect(t.attempts).toEqual(["failed", "failed", "failed"]);
    expect(t.error).not.toMatch(/\u001b/);
    expect(t.error).toContain("at cart.spec.ts:14:5");
    expect(t.error).not.toContain("/ci/work/shop/tests/");
    expect(t.errorLocation).toBe("cart.spec.ts:14");
    expect(t.stdout).toBe("cart has 0 items\n");
  });

  it("keeps attachments from every attempt with the attempt number", () => {
    const t = report.tests.find((x) => x.ref === "cart.spec.ts:10@firefox")!;
    expect(t.attachments.map((a) => `${a.attempt}:${a.name}`)).toEqual(["1:screenshot", "2:trace", "3:screenshot"]);
  });

  it("has no error on passed, flaky-free skipped, or never-run tests", () => {
    for (const t of report.tests.filter((x) => ["passed", "skipped", "did-not-run"].includes(x.verdict))) {
      expect(t.error).toBeUndefined();
    }
  });

  it("rejects JSON that is not a Playwright report", () => {
    expect(() => parseReport({ hello: "world" } as never)).toThrow(/not a Playwright JSON report/);
  });

  it("reads an empty run", () => {
    const empty = parseReport(emptyReport());
    expect(empty.tests).toHaveLength(0);
    expect(reconciles(empty)).toBe(true);
  });
});

describe("verdictOf", () => {
  it("maps a test with no attempt to did-not-run", () => {
    expect(verdictOf("skipped", [])).toBe("did-not-run");
  });
  it("maps an unexpected test whose last attempt was interrupted to interrupted", () => {
    expect(verdictOf("unexpected", [{ status: "failed" }, { status: "interrupted" }])).toBe("interrupted");
  });
  it("maps unexpected timeouts to failed", () => {
    expect(verdictOf("unexpected", [{ status: "timedOut" }])).toBe("failed");
  });
});

describe("errorSignature", () => {
  it("groups the same expect failure despite different numbers", () => {
    const a = errorSignature("Error: expect(locator).toBeVisible() failed\n\nLocator: getByTestId('row-123')\nTimeout: 5000ms");
    const b = errorSignature("Error: expect(locator).toBeVisible() failed\n\nLocator: getByTestId('row-987')\nTimeout: 7000ms");
    expect(a).toBe(b);
    expect(a).toContain("getByTestId('row-N')");
  });

  it("adds what a timed-out action waited on", () => {
    const sig = errorSignature(
      "Test timeout of 30000ms exceeded.\n\nError: locator.click: Test timeout of 30000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Next' })",
    );
    expect(sig).toBe("Test timeout of Nms exceeded. | waiting for getByRole('button', { name: 'Next' })");
  });

  it("drops the call log from a specific error", () => {
    expect(errorSignature("Error: price mismatch\nCall log:\n  - something")).toBe("Error: price mismatch");
  });

  it("marks a cut signature with ...", () => {
    const sig = errorSignature(`Error: ${"x".repeat(400)}`);
    expect(sig.length).toBe(200);
    expect(sig.endsWith("...")).toBe(true);
  });

  it("replaces uuids and long hex ids", () => {
    expect(errorSignature("Error: order 123e4567-e89b-12d3-a456-426614174000 not found (ab12cd34ef56ab78cd)")).toBe(
      "Error: order <id> not found (<hex>)",
    );
  });
});

describe("groupFailures", () => {
  it("puts the largest group first", () => {
    const report = parseReport(baseReport());
    const groups = groupFailures(report.tests.filter((t) => t.verdict === "failed"));
    expect(groups.map((g) => g.tests.length)).toEqual([2, 1]);
    expect(groups[0].signature).toContain("cart-count");
  });
});

describe("findTests", () => {
  const report = parseReport(baseReport());
  it("finds by file:line, path suffix and project", () => {
    expect(findTests(report, "cart.spec.ts:10")).toHaveLength(2);
    expect(findTests(report, "cart.spec.ts:10@firefox")).toHaveLength(1);
    expect(findTests(report, "search.spec.ts:30")[0].title).toBe("pages the results");
  });
  it("finds by part of the title, ignoring case", () => {
    expect(findTests(report, "PAGES THE")).toHaveLength(1);
  });
  it("finds nothing for an unknown test", () => {
    expect(findTests(report, "nope.spec.ts:1")).toHaveLength(0);
  });
});

describe("findReport", () => {
  it("finds a report by its common name, then any report-shaped JSON", () => {
    const dir = tmpDir();
    expect(findReport(undefined, dir)).toBeUndefined();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ config: {} }));
    expect(findReport(undefined, dir)).toBeUndefined();
    const custom = writeJson(dir, "nightly-run.json", baseReport());
    expect(findReport(undefined, dir)).toBe(custom);
    const named = writeJson(dir, "results.json", baseReport());
    expect(findReport(undefined, dir)).toBe(named);
  });

  it("searches a directory passed as the target", () => {
    const dir = tmpDir();
    mkdirSync(join(dir, "ci"));
    const p = writeJson(join(dir, "ci"), "playwright-results.json", baseReport());
    expect(findReport("ci", dir)).toBe(p);
  });

  it("fails clearly on a missing path", () => {
    expect(() => findReport("missing.json", tmpDir())).toThrow(/no file or directory at missing.json/);
  });
});

describe("localAttachmentPath", () => {
  it("rebases a CI path onto a downloaded test-results folder", () => {
    const dir = tmpDir();
    mkdirSync(join(dir, "cart-adds-firefox"));
    writeFileSync(join(dir, "cart-adds-firefox", "test-failed-1.png"), "");
    expect(localAttachmentPath("/ci/work/shop/test-results/cart-adds-firefox/test-failed-1.png", dir)).toBe(
      join(dir, "cart-adds-firefox", "test-failed-1.png"),
    );
  });
  it("keeps the test-results-relative path when the file is not here", () => {
    expect(localAttachmentPath("/ci/x/test-results/a/trace.zip", undefined)).toBe("test-results/a/trace.zip");
  });
});
