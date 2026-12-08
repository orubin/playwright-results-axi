import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { findReport, loadReport, reconciles, countVerdicts } from "../src/report.js";

// Local check against real reports, never committed: point PW_RESULTS_REAL_DIR at a folder
// whose subfolders each hold a Playwright JSON report. Skipped when unset.
const dir = process.env.PW_RESULTS_REAL_DIR;
const reports = dir
  ? readdirSync(dir)
      .map((name) => join(dir, name))
      .filter((p) => statSync(p).isDirectory())
      .map((p) => findReport(p))
      .filter((p): p is string => Boolean(p))
  : [];

describe.skipIf(!dir)("real reports", () => {
  it("finds at least one report", () => {
    expect(reports.length).toBeGreaterThan(0);
  });

  it.each(reports)("counts add up to the report's own stats: %s", (path) => {
    const report = loadReport(path);
    const c = countVerdicts(report.tests);
    expect(reconciles(report), JSON.stringify({ ours: c, theirs: report.stats })).toBe(true);
    for (const t of report.tests.filter((x) => x.verdict === "failed")) {
      expect(t.signature, t.ref).toBeTruthy();
      expect(t.error, t.ref).not.toMatch(/\u001b\[/);
    }
  });
});
