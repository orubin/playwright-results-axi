import { existsSync, readdirSync, realpathSync } from "node:fs";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { encode } from "@toon-format/toon";
import { AxiError, installSessionStartHooks, sessionStartHookStatus } from "axi-sdk-js";
import { bool, num, parseArgs, str, type CommandSpec } from "./args.js";
import {
  countVerdicts,
  findReport,
  findTests,
  groupFailures,
  loadReport,
  localAttachmentPath,
  VERDICTS,
  type Report,
  type TestRow,
  type Verdict,
} from "./report.js";
import { isAsset, isProblem, readTrace, shortUrl } from "./trace.js";
import { formatDuration, formatTime, plural, truncate } from "./util.js";

export const BIN = "playwright-results-axi";
type Out = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Command specs: flags, arity, usage. The help text in cli.ts is built from the same names.

export const SPECS = {
  summary: { name: "summary", flags: {}, maxPositionals: 1, usage: `${BIN} summary [report]` },
  failures: {
    name: "failures",
    flags: { group: "number", file: "string", grep: "string", project: "string", limit: "number" },
    maxPositionals: 1,
    usage: `${BIN} failures [report] [--group <n>] [--file <text>] [--grep <text>] [--project <name>] [--limit <n>]`,
  },
  list: {
    name: "list",
    flags: { status: "string", verdict: "string", file: "string", grep: "string", project: "string", limit: "number", fields: "string" },
    maxPositionals: 1,
    usage: `${BIN} list [report] --status <${VERDICTS.join("|")}> [--file <text>] [--grep <text>] [--limit <n>]`,
  },
  show: {
    name: "show",
    flags: { report: "string", artifacts: "string", full: "boolean" },
    maxPositionals: 1,
    usage: `${BIN} show <file:line[@project] | title text> [--report <path>] [--artifacts <dir>] [--full]`,
  },
  diff: {
    name: "diff",
    flags: { limit: "number" },
    maxPositionals: 2,
    usage: `${BIN} diff <base-report> <head-report> [--limit <n>]`,
  },
  trace: {
    name: "trace",
    flags: { all: "boolean", filter: "string", limit: "number" },
    maxPositionals: 1,
    usage: `${BIN} trace <trace.zip | unzipped dir> [--filter <text>] [--all] [--limit <n>]`,
  },
  setup: { name: "setup", flags: { project: "boolean" }, maxPositionals: 1, usage: `${BIN} setup hooks [--project]` },
} satisfies Record<string, CommandSpec>;

// ---------------------------------------------------------------------------
// Shared pieces.

/** Paths for agents: relative to the current folder when inside it, and always with `/`, on every OS. */
function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  const shown = rel && !rel.startsWith("..") && !isAbsolute(rel) ? `./${rel}` : path;
  return shown.replace(/\\/g, "/");
}

function requireReport(target: string | undefined): Report {
  const path = findReport(target);
  if (!path) {
    throw new AxiError(`no Playwright JSON report found in ${process.cwd()}`, "NOT_FOUND", [
      `Pass one: \`${cmd()} summary <path/to/results.json>\``,
      "Or write one: `npx playwright test --reporter=json > results.json`",
    ]);
  }
  return loadReport(path);
}

function reportLine(report: Report): string {
  const when = formatTime(report.startTime);
  return `${displayPath(report.path)}${when ? ` (${when}, ran ${formatDuration(report.durationMs)})` : ""}`;
}

function totalsLine(tests: TestRow[]): string {
  const c = countVerdicts(tests);
  const parts = VERDICTS.filter((v) => c[v] > 0 || v === "failed").map((v) => `${c[v]} ${v.replace(/-/g, " ")}`);
  return `${c.total} tests: ${parts.join(", ")}`;
}

/** Playwright's own counters, so "unexpected" questions map without guessing (unexpected = failed + interrupted). */
function statsLine(report: Report): string {
  const s = report.stats;
  return `expected ${s.expected}, unexpected ${s.unexpected} (= failed + interrupted), flaky ${s.flaky}, skipped ${s.skipped} (= skipped + did not run)`;
}

function filterTests(tests: TestRow[], file?: string, grep?: string, project?: string): TestRow[] {
  const g = grep?.toLowerCase();
  return tests.filter(
    (t) =>
      (!file || t.file.includes(file)) &&
      (!g || t.title.toLowerCase().includes(g) || t.describe.some((d) => d.toLowerCase().includes(g))) &&
      (!project || t.project === project),
  );
}

function failed(tests: TestRow[]): TestRow[] {
  return tests.filter((t) => t.verdict === "failed");
}

function shortTitle(t: TestRow, limit = 90): string {
  return t.title.length > limit ? `${t.title.slice(0, limit)}...` : t.title;
}

function reportArgHint(target: string | undefined): string {
  return target ? ` ${target}` : "";
}

// ---------------------------------------------------------------------------
// Home view: what the agent sees first, and what the session hook prints.

export function home(): Out {
  const path = findReport(undefined);
  if (!path) {
    return {
      report: `none found in ${process.cwd()}`,
      help: [
        `Run \`${cmd()} summary <path/to/results.json>\` to read a report elsewhere`,
        "Write one with `npx playwright test --reporter=json > results.json`",
      ],
    };
  }
  const report = loadReport(path);
  const groups = groupFailures(failed(report.tests));
  const out: Out = { report: reportLine(report), totals: totalsLine(report.tests), playwright_stats: statsLine(report) };
  if (report.globalErrors.length) out.global_errors = report.globalErrors.map((e) => truncate(e.split("\n")[0], 200).text);
  if (groups.length) {
    out.top_failures = groups.slice(0, 3).map((g, i) => ({ group: i + 1, tests: g.tests.length, error: g.signature }));
  }
  out.help = groups.length
    ? [`Run \`${cmd()} failures\` for all ${plural(groups.length, "failure group")}`, `Run \`${cmd()} show <file:line>\` for one test`]
    : [`Run \`${cmd()} list --status skipped\` to see what did not run`];
  return out;
}

let cached: string | undefined;
/** The command to suggest in help lines. */
export function cmd(): string {
  return (cached ??= invocation());
}

/** How this process can be run again: the bare name when PATH resolves to it, else `node "<file>"`. */
export function invocation(): string {
  const self = process.argv[1] ? safeRealpath(process.argv[1]) : undefined;
  if (!self) return BIN;
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir && safeRealpath(join(dir, BIN)) === self) return BIN;
  }
  return self.includes("'") ? `node "${self}"` : `node '${self}'`;
}

function safeRealpath(p: string): string | undefined {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
}

/** Session-start context: two lines when a report is here, nothing otherwise. Never fails: a hook must stay quiet. */
export function hook(): string {
  let path: string | undefined;
  try {
    path = findReport(undefined);
  } catch {
    return "";
  }
  if (!path) return tracesHint();
  try {
    const report = loadReport(path);
    const c = countVerdicts(report.tests);
    const run = cmd();
    return encode({
      playwright_results: `Playwright report ${reportLine(report)}: ${c.failed} failed, ${c.flaky} flaky of ${c.total}`,
      help: [`Run \`${run}\` for the top failures`, `Run \`${run} failures\` for all of them`, `Run \`${run} --help\` for every command`],
    }).trimEnd();
  } catch {
    return "";
  }
}

/** One line when the folder holds Playwright traces but no report; nothing otherwise. */
function tracesHint(): string {
  let traces: string[] = [];
  try {
    traces = readdirSync(process.cwd()).filter((n) => /trace.*\.zip$/i.test(n));
  } catch {
    return "";
  }
  if (traces.length === 0) return "";
  const shown = traces.slice(0, 3).join(", ") + (traces.length > 3 ? `, and ${traces.length - 3} more` : "");
  return encode({
    playwright_results: `Playwright trace${traces.length === 1 ? "" : "s"} here: ${shown}`,
    help: [`Run \`${cmd()} trace <file>\` for its API calls (failed first), failed steps and test errors`],
  }).trimEnd();
}

// ---------------------------------------------------------------------------

export function summary(args: string[]): Out {
  const p = parseArgs(args, SPECS.summary);
  const report = requireReport(p.positionals[0]);
  const out: Out = { report: reportLine(report), totals: totalsLine(report.tests), playwright_stats: statsLine(report) };
  if (report.projects.length > 1) {
    out.projects = report.projects.map((name) => {
      const c = countVerdicts(report.tests.filter((t) => t.project === name));
      return { project: name, total: c.total, failed: c.failed, flaky: c.flaky, skipped: c.skipped + c["did-not-run"] };
    });
  }
  if (report.globalErrors.length) out.global_errors = report.globalErrors.map((e) => truncate(e.split("\n")[0], 300).text);
  const groups = groupFailures(failed(report.tests));
  if (groups.length) {
    out.top_failures = groups.slice(0, 5).map((g, i) => ({
      group: i + 1,
      tests: g.tests.length,
      error: g.signature,
      example: g.tests[0].ref,
    }));
  }
  const slow = [...report.tests].sort((a, b) => b.durationMs - a.durationMs).slice(0, 3).filter((t) => t.durationMs > 0);
  if (slow.length) out.slowest = slow.map((t) => ({ ref: t.ref, took: formatDuration(t.durationMs), verdict: t.verdict }));
  const hint = reportArgHint(p.positionals[0]);
  out.help = groups.length
    ? [`Run \`${cmd()} failures${hint}\` for every failure group`, `Run \`${cmd()} list${hint} --status flaky\` for the flaky tests`]
    : [`Run \`${cmd()} list${hint} --status skipped\` to see what was skipped`];
  return out;
}

export function failures(args: string[]): Out | string {
  const p = parseArgs(args, SPECS.failures);
  const report = requireReport(p.positionals[0]);
  const pool = failed(filterTests(report.tests, str(p, "file"), str(p, "grep"), str(p, "project")));
  const hint = reportArgHint(p.positionals[0]);
  if (pool.length === 0) {
    const scoped = str(p, "file") || str(p, "grep") || str(p, "project") ? " matching these filters" : "";
    return `failures: 0 failed tests${scoped} in ${displayPath(report.path)} (${totalsLine(report.tests)})`;
  }
  const groups = groupFailures(pool);
  const groupNo = p.flags.group as number | undefined;
  if (groupNo !== undefined) {
    const g = groups[groupNo - 1];
    if (!g) {
      throw new AxiError(`there is no group ${groupNo}; this report has ${plural(groups.length, "failure group")}`, "VALIDATION_ERROR", [
        `Run \`${cmd()} failures${hint}\` to list the groups`,
      ]);
    }
    const limit = num(p, "limit", 50);
    const out: Out = {
      group: groupNo,
      error: g.signature,
      count: `${Math.min(limit, g.tests.length)} of ${g.tests.length} tests`,
      tests: g.tests.slice(0, limit).map((t) => ({ ref: t.ref, title: shortTitle(t), attempts: t.attempts.length })),
      help: [`Run \`${cmd()} show <ref>${p.positionals[0] ? ` --report ${p.positionals[0]}` : ""}\` for the full error and attachments`],
    };
    if (g.tests.length > limit) (out.help as string[]).push(`Run with \`--limit ${g.tests.length}\` to see all ${g.tests.length}`);
    return out;
  }
  const limit = num(p, "limit", 20);
  const out: Out = {
    report: reportLine(report),
    count: `${pool.length} failed tests in ${plural(groups.length, "group")}${groups.length > limit ? `, showing the ${limit} largest` : ""}`,
    groups: groups.slice(0, limit).map((g, i) => ({ group: i + 1, tests: g.tests.length, error: g.signature, example: g.tests[0].ref })),
    help: [
      `Run \`${cmd()} failures${hint} --group <n>\` to list the tests of a group`,
      `Run \`${cmd()} show <example>${p.positionals[0] ? ` --report ${p.positionals[0]}` : ""}\` for one test's error and trace`,
    ],
  };
  if (groups.length > limit) (out.help as string[]).push(`Run with \`--limit ${groups.length}\` to see every group`);
  return out;
}

export function list(args: string[]): Out | string {
  const p = parseArgs(args, SPECS.list);
  if (str(p, "status") && str(p, "verdict") && str(p, "status") !== str(p, "verdict")) {
    throw new AxiError("--status and --verdict name the same filter: pass one", "VALIDATION_ERROR", [`Usage: ${SPECS.list.usage}`]);
  }
  const status = str(p, "status") ?? str(p, "verdict");
  if (!status) {
    throw new AxiError("--status is required", "VALIDATION_ERROR", [`Usage: ${SPECS.list.usage}`]);
  }
  if (!VERDICTS.includes(status as Verdict)) {
    throw new AxiError(`unknown status "${status}"`, "VALIDATION_ERROR", [`Use one of: ${VERDICTS.join(", ")}`]);
  }
  const report = requireReport(p.positionals[0]);
  const fields = listFields(str(p, "fields"));
  const matched = filterTests(report.tests, str(p, "file"), str(p, "grep"), str(p, "project")).filter((t) => t.verdict === status);
  if (matched.length === 0) return `tests: 0 ${status.replace(/-/g, " ")} tests in ${displayPath(report.path)} (${totalsLine(report.tests)})`;
  const limit = num(p, "limit", 50);
  const out: Out = {
    count: `${Math.min(limit, matched.length)} of ${matched.length} ${status.replace(/-/g, " ")} tests`,
    tests: matched.slice(0, limit).map((t) => listRow(t, fields)),
  };
  if (matched.length > limit) out.help = [`Run with \`--limit ${matched.length}\` to see all ${matched.length}`];
  return out;
}

const LIST_FIELDS: Record<string, (t: TestRow) => unknown> = {
  ref: (t) => t.ref,
  title: (t) => shortTitle(t),
  attempts: (t) => t.attempts.join(" ") || "none",
  project: (t) => t.project,
  verdict: (t) => t.verdict,
  took: (t) => formatDuration(t.durationMs),
  file: (t) => t.file,
  describe: (t) => t.describe.join(" > "),
  error: (t) => (t.signature ? truncate(t.signature, 160).text : ""),
  error_at: (t) => t.errorLocation ?? "",
};
const DEFAULT_LIST_FIELDS = ["ref", "title", "attempts"];

/** `--fields title,took,error` (ref is always first); unknown names fail with the valid list. */
function listFields(value: string | undefined): string[] {
  if (!value) return DEFAULT_LIST_FIELDS;
  const asked = value.split(",").map((f) => f.trim()).filter(Boolean);
  const bad = asked.filter((f) => !(f in LIST_FIELDS));
  if (bad.length) {
    throw new AxiError(`unknown field${bad.length > 1 ? "s" : ""}: ${bad.join(", ")}`, "VALIDATION_ERROR", [`Valid fields: ${Object.keys(LIST_FIELDS).join(", ")}`]);
  }
  return ["ref", ...asked.filter((f) => f !== "ref")];
}

function listRow(t: TestRow, fields: string[]) {
  return Object.fromEntries(fields.map((f) => [f, LIST_FIELDS[f](t)]));
}

export function show(args: string[]): Out {
  const p = parseArgs(args, SPECS.show);
  const query = p.positionals[0];
  if (!query) throw new AxiError("a test is required", "VALIDATION_ERROR", [`Usage: ${SPECS.show.usage}`]);
  const report = requireReport(str(p, "report"));
  const rf = str(p, "report") ? ` --report ${str(p, "report")}` : "";
  const matches = findTests(report, query);
  if (matches.length === 0) {
    throw new AxiError(`no test matches "${query}" in ${displayPath(report.path)}`, "NOT_FOUND", [
      `Run \`${cmd()} failures${str(p, "report") ? ` ${str(p, "report")}` : ""}\` or \`${cmd()} list${str(p, "report") ? ` ${str(p, "report")}` : ""} --status <status>\` to find its file:line`,
    ]);
  }
  if (matches.length > 1) {
    throw new AxiError(`"${query}" matches ${matches.length} tests`, "AMBIGUOUS", [
      ...matches.slice(0, 5).map((t) => `${cmd()} show ${t.ref}${rf}  (${shortTitle(t, 60)})`),
      ...(matches.length > 5 ? [`and ${matches.length - 5} more: use file:line to pick one`] : []),
    ]);
  }
  const t = matches[0];
  const full = bool(p, "full");
  const artifacts = str(p, "artifacts");
  const test: Out = {
    ref: t.ref,
    title: t.title,
  };
  if (t.describe.length) test.describe = t.describe.join(" > ");
  test.project = t.project;
  test.verdict = t.verdict;
  test.attempts = t.attempts.join(" ") || "none";
  test.took = formatDuration(t.durationMs);
  if (t.errorLocation) test.error_at = t.errorLocation;
  const help: string[] = [];
  if (t.error) {
    const cut = full ? { text: t.error, truncated: false } : truncate(t.error, 1200);
    test.error = cut.text;
    if (cut.truncated) help.push(`Run \`${cmd()} show ${t.ref}${rf} --full\` for the whole error`);
  }
  const out: Out = { test };
  if (t.annotations.length) out.annotations = t.annotations.map((a) => ({ type: a.type, description: a.description ?? "" }));
  // The last attempt's files, plus a trace from any attempt (traces usually come from the first retry).
  const lastAttempt = Math.max(0, ...t.attachments.map((a) => a.attempt));
  const files = t.attachments
    .filter((a) => a.path && (a.attempt === lastAttempt || a.name === "trace"))
    .map((a) => {
      const local = localAttachmentPath(a.path, artifacts)!;
      return { name: a.name, attempt: a.attempt, path: displayPath(local), here: existsSync(local) };
    });
  if (files.length) out.attachments = files;
  const trace = files.find((f) => f.name === "trace");
  if (trace) help.push(`Run \`${cmd()} trace ${trace.path}\` for its API calls and failed steps`);
  if (files.length && !files.some((f) => f.here)) {
    help.push(`Attachments are not on this machine: download the CI artifact and pass \`--artifacts <dir>\``);
  }
  if (t.stdout.trim()) {
    const cut = full ? { text: t.stdout, truncated: false } : truncate(t.stdout.trim(), 500);
    out.stdout = cut.text;
  }
  if (help.length) out.help = help;
  return out;
}

export function diff(args: string[]): Out | string {
  const p = parseArgs(args, SPECS.diff);
  if (p.positionals.length !== 2) {
    throw new AxiError("two reports are required: the base (before) and the head (after)", "VALIDATION_ERROR", [
      `Usage: ${SPECS.diff.usage}`,
    ]);
  }
  const base = requireReport(p.positionals[0]);
  const head = requireReport(p.positionals[1]);
  const key = (t: TestRow) => `${t.file}::${t.describe.join(">")}::${t.title}::${t.project}`;
  const before = new Map(base.tests.map((t) => [key(t), t]));
  const after = new Map(head.tests.map((t) => [key(t), t]));
  const bad = (v: Verdict | undefined) => v === "failed";
  const newFailures: TestRow[] = [];
  const fixed: TestRow[] = [];
  const stillFailing: TestRow[] = [];
  const newlyFlaky: TestRow[] = [];
  for (const [k, t] of after) {
    const was = before.get(k)?.verdict;
    if (bad(t.verdict) && bad(was)) stillFailing.push(t);
    else if (bad(t.verdict)) newFailures.push(t);
    else if (bad(was) && (t.verdict === "passed" || t.verdict === "flaky")) fixed.push(t);
    if (t.verdict === "flaky" && was !== "flaky") newlyFlaky.push(t);
  }
  const added = [...after.keys()].filter((k) => !before.has(k)).length;
  const removed = [...before.keys()].filter((k) => !after.has(k)).length;
  if (!newFailures.length && !fixed.length && !stillFailing.length && !newlyFlaky.length) {
    return `diff: no change in failures between ${displayPath(base.path)} and ${displayPath(head.path)} (${totalsLine(head.tests)}; ${added} added, ${removed} removed)`;
  }
  const limit = num(p, "limit", 30);
  const rows = (list: TestRow[]) => list.slice(0, limit).map((t) => ({ ref: t.ref, title: shortTitle(t, 70) }));
  const out: Out = {
    base: reportLine(base),
    head: reportLine(head),
    change: `${plural(newFailures.length, "new failure")}, ${fixed.length} fixed, ${stillFailing.length} still failing, ${newlyFlaky.length} newly flaky, ${plural(added, "test")} added, ${removed} removed`,
  };
  if (newFailures.length) {
    out.new_failures = newFailures.slice(0, limit).map((t) => ({ ref: t.ref, error: t.signature ?? "" }));
  }
  if (fixed.length) out.fixed = rows(fixed);
  if (stillFailing.length) out.still_failing = rows(stillFailing);
  if (newlyFlaky.length) out.newly_flaky = rows(newlyFlaky);
  const longest = Math.max(newFailures.length, fixed.length, stillFailing.length, newlyFlaky.length);
  const help = [`Run \`${cmd()} show <ref> --report ${p.positionals[1]}\` for a new failure's error`];
  if (longest > limit) help.push(`Run with \`--limit ${longest}\` to see every row`);
  out.help = help;
  return out;
}

export function trace(args: string[]): Out | string {
  const p = parseArgs(args, SPECS.trace);
  const path = p.positionals[0];
  if (!path) throw new AxiError("a trace is required", "VALIDATION_ERROR", [`Usage: ${SPECS.trace.usage}`]);
  const t = readTrace(path);
  const filter = str(p, "filter");
  const all = bool(p, "all");
  const scoped = t.calls.filter((c) => (all || !isAsset(c.url)) && (!filter || c.url.includes(filter)));
  const problems = scoped.filter(isProblem);
  const limit = num(p, "limit", 40);
  // Problems first, then the latest calls: the end of a trace is where a failure happens.
  const shown = [...problems, ...scoped.filter((c) => !isProblem(c)).slice(-Math.max(0, limit - problems.length))].slice(0, limit);
  shown.sort((a, b) => a.at - b.at);
  const out: Out = {
    trace: path,
    requests: `${t.calls.length} total, ${scoped.length} ${all ? "shown" : "non-asset"}${filter ? ` matching "${filter}"` : ""}, ${problems.length} failed or unanswered`,
  };
  if (t.testErrors.length) out.test_errors = t.testErrors.map((e) => truncate(e, 300).text);
  if (t.failedSteps.length) out.failed_steps = t.failedSteps.slice(0, 10).map((s) => ({ step: s.step, error: truncate(s.error, 200).text }));
  if (shown.length) {
    out.calls = shown.map((c) => ({ at: `${c.at}s`, method: c.method, status: c.status <= 0 ? "no answer" : c.status, ms: c.ms, path: shortUrl(c.url) }));
  } else {
    out.calls = `0 requests${filter ? ` matching "${filter}"` : ""} in this trace`;
  }
  const help: string[] = [];
  if (problems.length > limit) {
    help.push(`Showing the first ${limit} of ${problems.length} failed calls; use \`--limit ${problems.length}\` to see them all`);
  } else if (scoped.length > shown.length) {
    help.push(`Showing ${shown.length} of ${scoped.length}: every failed call plus the latest; use \`--limit ${scoped.length}\` for all`);
  }
  if (!all) help.push("Add `--all` to include scripts, styles and images");
  if (!filter) help.push("Add `--filter /api/` to keep only matching URLs");
  out.help = help;
  return out;
}

export async function setup(args: string[]): Promise<Out> {
  const p = parseArgs(args, SPECS.setup);
  if (p.positionals[0] !== "hooks") {
    throw new AxiError(`unknown setup target "${p.positionals[0] ?? ""}"`, "VALIDATION_ERROR", [`Run \`${cmd()} setup hooks\``]);
  }
  const self = (process.argv[1] ?? "").replace(/\\/g, "/");
  if (self.endsWith(`/plugin/${BIN}.mjs`)) {
    // The plugin's path changes on every plugin update, and the plugin already has its own hook.
    return { setup: "nothing to do: the Claude Code plugin already shows this tool's context at session start" };
  }
  const scope = bool(p, "project") ? "project" : "user";
  const errors: string[] = [];
  await installSessionStartHooks({
    scope,
    marker: BIN,
    binaryNames: [BIN],
    distEntrypoints: [`dist/bin/${BIN}.js`],
    onError: (message) => errors.push(message),
  });
  const status = sessionStartHookStatus({ scope, marker: BIN });
  const installed = [status.claude, status.codex, status.opencode].filter((s) => s.installed).length;
  if (installed === 0) {
    throw new AxiError(`no session hook was installed (${scope} scope)`, "SETUP_FAILED", [
      ...errors.slice(0, 3),
      `Install the CLI globally first: \`npm i -g ${BIN}\`, then run \`${BIN} setup hooks\``,
    ]);
  }
  const out: Out = {
    setup: `session hooks installed or already up to date in ${installed} of 3 agents (${scope} scope)`,
    claude: status.claude.installed ? status.claude.path : "not installed",
    codex: status.codex.installed ? status.codex.path : "not installed",
    opencode: status.opencode.installed ? status.opencode.path : "not installed",
  };
  const notes = ["If you also use the Claude Code plugin, skip this: the plugin already adds a session hook"];
  if (scope === "project") notes.push("Codex reads project hooks only with `[features].hooks = true` in your user ~/.codex/config.toml, so that one line is set there");
  if (errors.length) notes.unshift(...errors.slice(0, 3).map((e) => `not installed: ${e}`));
  out.notes = notes;
  return out;
}
