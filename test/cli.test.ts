import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { baseReport, emptyReport, headReport, makeZip, tmpDir, traceFiles, writeJson } from "./helpers.js";

// Runs the built binary (`npm test` builds first), like an agent would.
const BIN = fileURLToPath(new URL("../dist/bin/playwright-results-axi.js", import.meta.url));

function run(args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PW_RESULTS_REPORT: "", ...env },
  });
  return { out: r.stdout, err: r.stderr, code: r.status };
}

function project() {
  const dir = tmpDir();
  writeJson(dir, "results.json", baseReport());
  return dir;
}

describe("home view", () => {
  it("shows the report, totals and top failures", () => {
    const r = run([], project());
    expect(r.code).toBe(0);
    expect(r.out).toContain("bin: ");
    expect(r.out).toContain('report: "./results.json (2026-01-05 02:00 UTC, ran 1m 1s)"');
    expect(r.out).toContain("8 tests: 1 passed, 3 failed, 1 flaky, 1 skipped, 1 interrupted, 1 did not run");
    expect(r.out).toContain("playwright_stats: \"expected 1, unexpected 4 (= failed + interrupted), flaky 1, skipped 2 (= skipped + did not run)\"");
    expect(r.out).toMatch(/top_failures\[2\]\{group,tests,error\}:/);
    expect(r.err).toBe("");
  });

  it("says plainly when there is no report", () => {
    const r = run([], tmpDir());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/report: "?none found in /);
  });
});

describe("summary", () => {
  it("adds per-project counts and the slowest tests", () => {
    const r = run(["summary"], project());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/projects\[2\]\{project,total,failed,flaky,skipped\}:/);
    expect(r.out).toMatch(/slowest\[3\]/);
  });
});

describe("failures", () => {
  it("groups failed tests by cause, largest first", () => {
    const r = run(["failures"], project());
    expect(r.code).toBe(0);
    expect(r.out).toContain("count: 3 failed tests in 2 groups");
    expect(r.out).toMatch(/groups\[2\]\{group,tests,error,example\}:\n {2}1,2,/);
  });

  it("lists one group's tests", () => {
    const r = run(["failures", "--group", "1"], project());
    expect(r.out).toContain("count: 2 of 2 tests");
    expect(r.out).toContain("cart.spec.ts:10@firefox");
    expect(r.out).toContain("cart.spec.ts:20");
  });

  it("says 0 when filters match nothing", () => {
    const r = run(["failures", "--file", "nothing-here"], project());
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^failures: 0 failed tests matching these filters in \.\/results\.json/);
  });

  it("rejects a group that does not exist", () => {
    const r = run(["failures", "--group", "9"], project());
    expect(r.code).toBe(2);
    expect(r.out).toContain("there is no group 9; this report has 2 failure groups");
  });
});

describe("list", () => {
  it("lists tests that never ran, by --status or --verdict", () => {
    expect(run(["list", "--verdict", "did-not-run"], project()).out).toContain("login.spec.ts:20");
    const r = run(["list", "--status", "did-not-run"], project());
    expect(r.code).toBe(0);
    expect(r.out).toContain("login.spec.ts:20");
  });

  it("requires a known --status", () => {
    expect(run(["list"], project()).code).toBe(2);
    const r = run(["list", "--status", "broken"], project());
    expect(r.code).toBe(2);
    expect(r.out).toContain("Use one of: passed, failed, flaky, skipped, interrupted, did-not-run");
  });
});

describe("show", () => {
  it("shows one test with attempts, error, annotations and a trace hint", () => {
    const r = run(["show", "cart.spec.ts:10@firefox"], project());
    expect(r.code).toBe(0);
    expect(r.out).toContain("attempts: failed failed failed");
    expect(r.out).toContain("error_at: \"cart.spec.ts:14\"");
    expect(r.out).toContain("issue,SHOP-12");
    expect(r.out).toContain("trace,2,./test-results/cart-adds-firefox-retry1/trace.zip,false");
    expect(r.out).toContain("screenshot,3,");
    expect(r.out).not.toContain("screenshot,1,");
    expect(r.out).toContain("download the CI artifact");
  });

  it("asks which test when a query matches several", () => {
    const r = run(["show", "adds an item"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("matches 2 tests");
    expect(r.out).toContain("code: AMBIGUOUS");
    expect(r.out).toMatch(/playwright-results-axi(\.js')? show cart\.spec\.ts:10@chromium/);
  });

  it("reports an unknown test", () => {
    const r = run(["show", "nope.spec.ts:1"], project());
    expect(r.code).toBe(1);
    expect(r.out).toContain("code: NOT_FOUND");
  });
});

describe("review v0.1.0 fixes", () => {
  it("list --fields picks columns, ref always first, and rejects unknown ones", () => {
    const r = run(["list", "--status", "failed", "--fields", "error_at,took"], project());
    expect(r.out).toMatch(/tests\[3\]\{ref,error_at,took\}:/);
    const bad = run(["list", "--status", "failed", "--fields", "colour"], project());
    expect(bad.code).toBe(2);
    expect(bad.out).toContain("Valid fields: ref, title, attempts");
  });

  it("list refuses --status and --verdict that disagree", () => {
    expect(run(["list", "--status", "failed", "--verdict", "flaky"], project()).code).toBe(2);
    expect(run(["list", "--status", "failed", "--verdict", "failed"], project()).code).toBe(0);
  });

  it("show hints carry --report forward", () => {
    const dir = tmpDir();
    writeJson(dir, "nightly.json", baseReport());
    const amb = run(["show", "adds an item", "--report", "nightly.json"], dir);
    expect(amb.out).toContain("show cart.spec.ts:10@chromium --report nightly.json");
    const missing = run(["show", "nope.spec.ts:1", "--report", "nightly.json"], dir);
    expect(missing.out).toContain("failures nightly.json");
    const groups = run(["failures", "nightly.json"], dir);
    expect(groups.out).toContain("show <example> --report nightly.json");
  });
});

describe("diff", () => {
  it("splits changes into new failures, fixed, still failing and newly flaky", () => {
    const dir = tmpDir();
    writeJson(dir, "base.json", baseReport());
    writeJson(dir, "head.json", headReport());
    const r = run(["diff", "base.json", "head.json"], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain("1 new failure, 1 fixed, 2 still failing, 1 newly flaky, 1 test added, 1 removed");
    expect(r.out).toContain("Error: price mismatch: expected N, got N");
  });

  it("says when nothing changed", () => {
    const dir = tmpDir();
    writeJson(dir, "a.json", emptyReport());
    writeJson(dir, "b.json", emptyReport());
    expect(run(["diff", "a.json", "b.json"], dir).out).toMatch(/^diff: no change in failures/);
  });

  it("needs two reports", () => {
    expect(run(["diff", "a.json"], tmpDir()).code).toBe(2);
  });
});

describe("trace", () => {
  it("puts failed calls first, hides assets, and filters", () => {
    const dir = tmpDir();
    writeFileSync(join(dir, "trace.zip"), makeZip(traceFiles()));
    const r = run(["trace", "trace.zip"], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain("requests: \"5 total, 4 non-asset, 2 failed or unanswered\"");
    expect(r.out).toContain("POST,500,950,/api/cart/items");
    expect(r.out).toContain("GET,no answer,-1,/api/recommendations");
    expect(r.out).not.toContain("app.js");
    expect(r.out).not.toContain("secret-token");
    const filtered = run(["trace", "trace.zip", "--filter", "/api/cart"], dir);
    expect(filtered.out).toContain("2 non-asset matching \\\"/api/cart\\\"");
  });
});

describe("AXI contract", () => {
  it("prints the bare version", () => {
    for (const flag of ["--version", "-v", "-V"]) expect(run([flag], tmpDir()).out.trim()).toBe("0.1.1");
  });

  it("fails loud on an unknown flag, listing the valid ones (exit 2)", () => {
    const r = run(["failures", "--groop", "1"], project());
    expect(r.code).toBe(2);
    expect(r.out).toContain("unknown flag --groop for `failures`");
    expect(r.out).toContain("--group, --file, --grep, --project, --limit");
  });

  it("rejects a non-number limit", () => {
    expect(run(["failures", "--limit", "lots"], project()).code).toBe(2);
  });

  it("explains a file that is not a report", () => {
    const dir = tmpDir();
    writeFileSync(join(dir, "x.json"), "{ not json");
    const r = run(["summary", "x.json"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("code: INVALID_REPORT");
  });

  it("errors when a command needs a report and there is none", () => {
    const r = run(["failures"], tmpDir());
    expect(r.code).toBe(1);
    expect(r.out).toContain("no Playwright JSON report found");
  });

  it("has per-command help", () => {
    const r = run(["trace", "--help"], tmpDir());
    expect(r.code).toBe(0);
    expect(r.out).toContain("usage: playwright-results-axi trace");
  });

  it("rejects an unknown command", () => {
    expect(run(["frobnicate"], tmpDir()).code).not.toBe(0);
  });

  it("reads $PW_RESULTS_REPORT", () => {
    const dir = project();
    const r = run(["summary"], tmpDir(), { PW_RESULTS_REPORT: join(dir, "results.json") });
    expect(r.code).toBe(0);
    expect(r.out).toContain("8 tests:");
  });
});

describe("hardening", () => {
  it("treats Object members as unknown commands", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      const r = run([name], tmpDir());
      expect(r.code).toBe(2);
      expect(r.out).toContain(`Unknown command: ${name}`);
    }
    expect(run(["constructor", "--help"], tmpDir()).err).toBe("");
  });

  it("keeps secret query values out of trace output", () => {
    const dir = tmpDir();
    const files = traceFiles();
    files["1-trace.network"] += "\n" + JSON.stringify({
      type: "resource-snapshot",
      snapshot: { startedDateTime: "2026-01-05T02:00:04.000Z", time: 5, request: { method: "GET", url: "https://shop.example/api/callback?code=abc123&state=ok&X-Amz-Signature=deadbeef" }, response: { status: 401 } },
    });
    writeFileSync(join(dir, "trace.zip"), makeZip(files));
    const r = run(["trace", "trace.zip"], dir);
    expect(r.out).toContain("/api/callback?code=***&state=ok&X-Amz-Signature=***");
    expect(r.out).not.toContain("abc123");
    expect(r.out).not.toContain("deadbeef");
  });

  it("says how many failed calls were left out when they exceed --limit", () => {
    const dir = tmpDir();
    writeFileSync(join(dir, "trace.zip"), makeZip(traceFiles()));
    const r = run(["trace", "trace.zip", "--limit", "1"], dir);
    expect(r.out).toContain("Showing the first 1 of 2 failed calls");
  });
});

describe("setup hooks", () => {
  it("installs a Claude Code hook into a scratch HOME and is idempotent", () => {
    const home = tmpDir();
    const env = { HOME: home, USERPROFILE: home };
    const first = run(["setup", "hooks"], tmpDir(), env);
    expect(first.code).toBe(0);
    expect(first.out).toMatch(/installed or already up to date in [1-3] of 3 agents \(user scope\)/);
    const settings = readFileSync(join(home, ".claude", "settings.json"), "utf8");
    expect(settings).toContain("playwright-results-axi");
    expect(run(["setup", "hooks"], tmpDir(), env).code).toBe(0);
    expect(readFileSync(join(home, ".claude", "settings.json"), "utf8")).toBe(settings);
  });

  it("rejects an unknown setup target", () => {
    expect(run(["setup", "everything"], tmpDir()).code).toBe(2);
  });
});

describe("session hook", () => {
  it("stays silent on any arguments", () => {
    const r = run(["hook", "--help", "extra"], tmpDir());
    expect(r.code).toBe(0);
    expect(r.out + r.err).toBe("");
  });

  it("prints two lines when a report is here", () => {
    const r = run(["hook"], project());
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n")).toHaveLength(2);
    expect(r.out).toContain("3 failed, 1 flaky of 8");
    expect(r.out).toMatch(/^help\[3\]: /m);
  });

  it("points at traces when there is no report", () => {
    const dir = tmpDir();
    writeFileSync(join(dir, "trace.zip"), makeZip(traceFiles()));
    const r = run(["hook"], dir);
    expect(r.out).toContain("playwright_results: \"Playwright trace here: trace.zip\"");
    expect(r.out).toMatch(/^help\[1\]: .* trace <file>/m);
  });

  it("prints nothing anywhere else", () => {
    const r = run(["hook"], tmpDir());
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
  });
});
