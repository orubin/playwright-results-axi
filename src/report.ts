import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join, resolve, relative, isAbsolute } from "node:path";
import { AxiError } from "axi-sdk-js";
import { artifactRelative, stripAnsi } from "./util.js";

/** What happened to one test, after retries. */
export type Verdict = "passed" | "failed" | "flaky" | "skipped" | "interrupted" | "did-not-run";

export const VERDICTS: Verdict[] = ["passed", "failed", "flaky", "skipped", "interrupted", "did-not-run"];

export interface Attachment {
  name: string;
  contentType: string;
  path?: string;
  /** 1-based attempt that saved it (traces usually come from the first retry). */
  attempt: number;
}

export interface TestRow {
  /** Stable handle: `file:line`, plus `@project` when the suite runs more than one project. */
  ref: string;
  file: string;
  line: number;
  title: string;
  /** Describe blocks above the test, outermost first (file suite left out). */
  describe: string[];
  project: string;
  verdict: Verdict;
  /** Status of every attempt, first to last. */
  attempts: string[];
  durationMs: number;
  /** Full error of the last failed attempt, colours removed. */
  error?: string;
  /** Short key that failures with the same cause share. */
  signature?: string;
  errorLocation?: string;
  annotations: { type: string; description?: string }[];
  attachments: Attachment[];
  stdout: string;
}

export interface Report {
  path: string;
  startTime?: string;
  durationMs: number;
  tests: TestRow[];
  /** Errors outside any test (global setup, config, worker crash). */
  globalErrors: string[];
  /** The report's own counters, kept to cross-check ours. */
  stats: { expected: number; unexpected: number; flaky: number; skipped: number };
  projects: string[];
}

// ---------------------------------------------------------------------------
// Raw JSON reporter shapes (only the fields we read).

interface RawResult {
  status?: string;
  duration?: number;
  error?: { message?: string; stack?: string };
  errors?: { message?: string }[];
  attachments?: { name?: string; contentType?: string; path?: string }[];
  errorLocation?: { file?: string; line?: number };
  stdout?: ({ text?: string } | string)[];
}
interface RawTest {
  status?: string;
  projectName?: string;
  projectId?: string;
  annotations?: { type?: string; description?: string }[];
  results?: RawResult[];
}
interface RawSpec {
  title?: string;
  file?: string;
  line?: number;
  tests?: RawTest[];
}
interface RawSuite {
  title?: string;
  file?: string;
  specs?: RawSpec[];
  suites?: RawSuite[];
}
interface RawReport {
  config?: { rootDir?: string };
  suites?: RawSuite[];
  errors?: { message?: string }[];
  stats?: { startTime?: string; duration?: number; expected?: number; unexpected?: number; flaky?: number; skipped?: number };
}

// ---------------------------------------------------------------------------
// Finding the report.

/** Common output names for Playwright's JSON reporter, most likely first. */
export const CANDIDATE_NAMES = [
  "playwright-results.json",
  "results.json",
  "test-results.json",
  "playwright-report/results.json",
  "test-results/results.json",
  "playwright-report.json",
  "report.json",
];

function looksLikePlaywrightJson(path: string): boolean {
  try {
    const fd = openSync(path, "r");
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    const head = buf.subarray(0, n).toString("utf8");
    return /^\s*\{\s*"config"\s*:/.test(head) && /"(rootDir|configFile|suites)"\s*:/.test(head);
  } catch {
    return false;
  }
}

/**
 * Finds a report: an explicit file, a directory to search, `PW_RESULTS_REPORT`, or the current
 * directory. Returns undefined when nothing is found and no path was given.
 */
export function findReport(target: string | undefined, cwd = process.cwd()): string | undefined {
  const explicit = target ?? process.env.PW_RESULTS_REPORT;
  if (explicit) {
    const abs = resolve(cwd, explicit);
    if (!existsSync(abs)) {
      throw new AxiError(`no file or directory at ${explicit}`, "NOT_FOUND", [
        "Pass the path of a Playwright JSON report, or run with no path to search the current directory",
      ]);
    }
    if (statSync(abs).isDirectory()) {
      const found = searchDir(abs);
      if (!found) {
        throw new AxiError(`no Playwright JSON report found in ${explicit}`, "NOT_FOUND", [
          "Run tests with `--reporter=json` (or `[\"json\", { outputFile: \"results.json\" }]` in the config) first",
        ]);
      }
      return found;
    }
    return abs;
  }
  return searchDir(cwd);
}

function searchDir(dir: string): string | undefined {
  for (const name of CANDIDATE_NAMES) {
    const p = join(dir, name);
    if (existsSync(p) && statSync(p).isFile() && looksLikePlaywrightJson(p)) return p;
  }
  // Any other top-level .json that looks like a report: newest wins.
  let best: { path: string; mtime: number } | undefined;
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const name of entries) {
    if (!name.endsWith(".json") || name === "package.json" || name.startsWith("tsconfig")) continue;
    const p = join(dir, name);
    try {
      const st = statSync(p);
      if (!st.isFile()) continue;
      if (looksLikePlaywrightJson(p) && (!best || st.mtimeMs > best.mtime)) best = { path: p, mtime: st.mtimeMs };
    } catch {
      // unreadable entry: skip it
    }
  }
  return best?.path;
}

// ---------------------------------------------------------------------------
// Parsing.

export function loadReport(path: string): Report {
  let raw: RawReport;
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as RawReport;
  } catch (e) {
    throw new AxiError(`${path} is not valid JSON (${(e as Error).message.split("\n")[0]})`, "INVALID_REPORT", [
      "Pass the file Playwright's JSON reporter wrote, not the HTML report",
    ]);
  }
  return parseReport(raw, path);
}

export function parseReport(raw: RawReport, path = "<memory>"): Report {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.suites)) {
    throw new AxiError(`${path} is not a Playwright JSON report (no "suites" array)`, "INVALID_REPORT", [
      "Produce one with `npx playwright test --reporter=json > results.json`",
    ]);
  }
  const rootDir = raw.config?.rootDir;
  const tests: TestRow[] = [];
  const walk = (suite: RawSuite, chain: string[], file: string | undefined) => {
    const suiteFile = suite.file ?? file;
    // The top suite of a file is titled with the file name: leave it out of the describe chain.
    const isFileSuite = suite.file !== undefined && suite.title === suite.file;
    const nextChain = isFileSuite || !suite.title ? chain : [...chain, suite.title];
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) tests.push(toRow(spec, t, nextChain, spec.file ?? suiteFile ?? "?", rootDir));
    }
    for (const child of suite.suites ?? []) walk(child, nextChain, suiteFile);
  };
  for (const s of raw.suites) walk(s, [], undefined);

  const projects = [...new Set(tests.map((t) => t.project))];
  // `@project` only where one file:line runs in more than one project.
  const seen = new Map<string, number>();
  for (const t of tests) seen.set(t.ref, (seen.get(t.ref) ?? 0) + 1);
  for (const t of tests) if ((seen.get(t.ref) ?? 0) > 1) t.ref = `${t.ref}@${t.project}`;

  return {
    path,
    startTime: raw.stats?.startTime,
    durationMs: raw.stats?.duration ?? 0,
    tests,
    globalErrors: (raw.errors ?? []).map((e) => stripAnsi(e.message ?? "")).filter(Boolean),
    stats: {
      expected: raw.stats?.expected ?? 0,
      unexpected: raw.stats?.unexpected ?? 0,
      flaky: raw.stats?.flaky ?? 0,
      skipped: raw.stats?.skipped ?? 0,
    },
    projects,
  };
}

function toRow(spec: RawSpec, t: RawTest, describe: string[], file: string, rootDir: string | undefined): TestRow {
  const results = t.results ?? [];
  const last = results.at(-1);
  const lastFailed = [...results].reverse().find((r) => r.status && r.status !== "passed" && r.status !== "skipped");
  const verdict = verdictOf(t.status, results);
  const errResult = verdict === "passed" || verdict === "skipped" ? undefined : lastFailed;
  // Stack lines carry the CI checkout path: keep them relative to the test root.
  const error = errResult ? withoutRoot(errorText(errResult), rootDir) : undefined;
  const loc = errResult?.errorLocation;
  return {
    ref: `${file}:${spec.line ?? 0}`,
    file,
    line: spec.line ?? 0,
    title: spec.title ?? "(untitled)",
    describe,
    project: t.projectName || t.projectId || "default",
    verdict,
    attempts: results.map((r) => r.status ?? "?"),
    durationMs: results.reduce((sum, r) => sum + (r.duration ?? 0), 0),
    error,
    signature: error ? errorSignature(error) : undefined,
    errorLocation: loc?.file ? `${relativeTo(loc.file, rootDir)}:${loc.line ?? 0}` : undefined,
    annotations: (t.annotations ?? []).map((a) => ({ type: a.type ?? "", description: a.description })),
    attachments: results.flatMap((r, i) =>
      (r.attachments ?? []).map((a) => ({
        name: a.name ?? "attachment",
        contentType: a.contentType ?? "",
        path: a.path,
        attempt: i + 1,
      })),
    ),
    stdout: (last?.stdout ?? []).map((c) => (typeof c === "string" ? c : (c.text ?? ""))).join(""),
  };
}

/** Maps Playwright's test status to one verdict; a test with no attempt at all never ran. */
export function verdictOf(status: string | undefined, results: RawResult[]): Verdict {
  if (results.length === 0) return status === "expected" ? "passed" : "did-not-run";
  switch (status) {
    case "expected":
      return "passed";
    case "flaky":
      return "flaky";
    case "skipped":
      return "skipped";
    case "unexpected":
      return results.at(-1)?.status === "interrupted" ? "interrupted" : "failed";
    default:
      return results.at(-1)?.status === "passed" ? "passed" : "failed";
  }
}

/** Every error of the attempt: a timeout's first error says only "Test timeout", the next one says what it waited on. */
function errorText(r: RawResult): string {
  const messages = (r.errors?.length ? r.errors.map((e) => e.message ?? "") : [r.error?.message ?? ""]).filter(Boolean);
  const msg = messages.join("\n\n") || (r.status === "timedOut" ? "Test timeout exceeded" : "");
  return stripAnsi(msg).trim() || `test ${r.status ?? "failed"} with no error message`;
}

function withoutRoot(text: string, rootDir: string | undefined): string {
  return rootDir ? text.split(`${rootDir}/`).join("") : text;
}

function relativeTo(file: string, rootDir: string | undefined): string {
  if (rootDir && isAbsolute(file)) {
    const rel = relative(rootDir, file);
    if (!rel.startsWith("..")) return rel;
  }
  return artifactRelative(file).split("/").slice(-2).join("/");
}

// ---------------------------------------------------------------------------
// Grouping failures by cause.

const GENERIC_FIRST_LINE = [
  /^(Error: )?Test timeout of \d+ms exceeded/i,
  /^(Error: )?\w+\.\w+: Test timeout of \d+ms exceeded/i,
  /^(Error: )?\w+\.\w+: Timeout \d+ms exceeded/i,
  /^(Error: )?expect\(.*\)\.\w+\(.*\) failed$/i,
  /^Error: expect\(received\)/i,
];

/**
 * A short key that failures with the same cause share. Keeps the first line of the error, adds the
 * locator for generic timeouts and expect failures, and replaces numbers and long ids so the same
 * failure on different records groups together.
 */
export function errorSignature(error: string): string {
  const lines = stripAnsi(error).split("\n").map((l) => l.trim());
  const callLog = lines.findIndex((l) => /^Call log:?$/i.test(l));
  const body = (callLog >= 0 ? lines.slice(0, callLog) : lines).filter(Boolean);
  let key = body[0] ?? "unknown error";
  if (GENERIC_FIRST_LINE.some((re) => re.test(key))) {
    const locator =
      body.find((l) => /^Locator:/i.test(l)) ??
      lines.find((l) => /waiting for (getBy|locator\(|page\.|frameLocator)/.test(l))?.replace(/^- /, "");
    if (locator) key = `${key} | ${locator}`;
  }
  return normalize(key);
}

function normalize(text: string): string {
  return text
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b[0-9a-f]{16,}\b/gi, "<hex>")
    .replace(/\d+(\.\d+)?/g, "N")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(.{197}).{4,}$/s, "$1...");
}

export interface FailureGroup {
  signature: string;
  tests: TestRow[];
}

export function groupFailures(tests: TestRow[]): FailureGroup[] {
  const map = new Map<string, TestRow[]>();
  for (const t of tests) {
    const key = t.signature ?? "unknown error";
    const list = map.get(key);
    if (list) list.push(t);
    else map.set(key, [t]);
  }
  return [...map.entries()]
    .map(([signature, list]) => ({ signature, tests: list }))
    .sort((a, b) => b.tests.length - a.tests.length || a.signature.localeCompare(b.signature));
}

// ---------------------------------------------------------------------------
// Counting.

export type Counts = Record<Verdict, number> & { total: number };

export function countVerdicts(tests: TestRow[]): Counts {
  const c = { total: tests.length } as Counts;
  for (const v of VERDICTS) c[v] = 0;
  for (const t of tests) c[t.verdict] += 1;
  return c;
}

/**
 * True when our counts agree with the report's own `stats`: expected = passed, unexpected =
 * failed + interrupted, skipped = skipped + did-not-run, flaky = flaky.
 */
export function reconciles(report: Report): boolean {
  const c = countVerdicts(report.tests);
  const s = report.stats;
  return (
    c.passed === s.expected &&
    c.failed + c.interrupted === s.unexpected &&
    c.skipped + c["did-not-run"] === s.skipped &&
    c.flaky === s.flaky
  );
}

// ---------------------------------------------------------------------------
// Finding one test.

/**
 * Resolves `file:line`, `file:line@project`, or a piece of the title to tests. The file part may be a
 * suffix (`login.spec.ts:12` matches `auth/login.spec.ts:12`).
 */
export function findTests(report: Report, query: string): TestRow[] {
  const m = /^(.+?):(\d+)(?:@(.+))?$/.exec(query);
  if (m) {
    const [, file, line, project] = m;
    return report.tests.filter(
      (t) =>
        (t.file === file || t.file.endsWith(`/${file}`)) &&
        t.line === Number(line) &&
        (!project || t.project === project),
    );
  }
  const q = query.toLowerCase();
  return report.tests.filter((t) => t.title.toLowerCase().includes(q));
}

/** Rebases a CI attachment path onto a local copy of `test-results/`. */
export function localAttachmentPath(path: string | undefined, artifactsDir: string | undefined): string | undefined {
  if (!path) return undefined;
  if (artifactsDir) {
    const rel = artifactRelative(path).replace(/^test-results\//, "");
    const candidates = [join(artifactsDir, rel), join(artifactsDir, "test-results", rel)];
    return candidates.find((p) => existsSync(p)) ?? candidates[0];
  }
  return existsSync(path) ? path : artifactRelative(path);
}
