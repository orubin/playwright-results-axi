import { runAxiCli } from "axi-sdk-js";
import { BIN, diff, failures, home, hook, list, setup, show, summary, trace } from "./commands.js";
import { VERSION } from "./version.js";

export const DESCRIPTION = "Read Playwright test results: failures grouped by cause, one test's error, run-to-run diffs, and trace API calls";

export const TOP_LEVEL_HELP = `usage: ${BIN} [command] [args] [flags]
commands[8]{command,description}:
  (none),"no command: the report in this directory, totals and top failures"
  summary,"totals, per-project counts, top failure groups, slowest tests"
  failures,"failed tests grouped by cause; --group <n> lists one group"
  list,"tests with one verdict: failed, flaky, skipped, did-not-run, ..."
  show,"one test: error, attempts, annotations, attachments"
  diff,"what changed between two reports: new failures, fixed, flaky"
  trace,a trace.zip's API calls (failed first) and failed steps
  setup,"setup hooks: show the home view at the start of Claude Code, Codex and OpenCode sessions"
report: a Playwright JSON report path or folder; default: search the current directory (or $PW_RESULTS_REPORT)
examples:
  ${BIN}
  ${BIN} failures results.json
  ${BIN} show login.spec.ts:12 --artifacts ./test-results
  ${BIN} trace test-results/login-chromium/trace.zip --filter /api/
`;

const COMMAND_HELP: Record<string, string> = {
  summary: `usage: ${BIN} summary [report]
Totals by verdict, per-project counts when there are several projects, the 5 largest failure groups and the 3 slowest tests.
examples:
  ${BIN} summary
  ${BIN} summary ci/results.json
`,
  failures: `usage: ${BIN} failures [report] [flags]
Failed tests (after retries) grouped by the cause of their error: first error line plus the locator, numbers and ids normalized.
flags[5]:
  --group <n>        list the tests of group n (numbered by size)
  --file <text>      only tests whose file path contains text
  --grep <text>      only tests whose title or describe contains text
  --project <name>   only one project
  --limit <n>        groups to show (default 20), or tests with --group (default 50)
examples:
  ${BIN} failures
  ${BIN} failures --group 2
  ${BIN} failures nightly.json --file checkout
`,
  list: `usage: ${BIN} list [report] --status <verdict> [flags]
Tests with one verdict. Verdicts: passed, failed, flaky, skipped, interrupted, did-not-run.
did-not-run = no attempt at all (max failures reached, job timeout); skipped = test.skip() or a skip annotation.
flags[7]:
  --status <verdict>  required (--verdict works too)
  --file <text>       only tests whose file path contains text
  --grep <text>       only tests whose title contains text
  --project <name>    only one project
  --limit <n>         tests to show (default 50)
  --fields <list>     columns after ref: title, attempts, project, verdict, took, file, describe, error, error_at (default: title,attempts)
examples:
  ${BIN} list --status flaky
  ${BIN} list --status failed --fields title,error_at,took
  ${BIN} list --status did-not-run --limit 200
`,
  show: `usage: ${BIN} show <test> [flags]
One test: verdict, every attempt's status, the last error (1200 chars unless --full), annotations, attachments and stdout.
<test> is file:line (a path suffix is fine), file:line@project, or part of the title.
flags[3]:
  --report <path>    report to read (default: search the current directory)
  --artifacts <dir>  a local copy of test-results/ (for example a downloaded CI artifact) to resolve attachment paths
  --full             do not truncate the error or stdout
examples:
  ${BIN} show login.spec.ts:12
  ${BIN} show "adds an item to the cart" --report ci/results.json --artifacts ./artifact
`,
  diff: `usage: ${BIN} diff <base-report> <head-report> [--limit <n>]
Compares two runs by test (file, describe, title, project): new failures, fixed, still failing, newly flaky, added and removed tests.
flags[1]:
  --limit <n>  rows per section (default 30)
examples:
  ${BIN} diff yesterday.json today.json
`,
  trace: `usage: ${BIN} trace <trace.zip | unzipped dir> [flags]
Network calls from every browser context in the trace (failed and unanswered first, then the latest), failed steps, and test errors.
Never prints headers, cookies or bodies.
flags[3]:
  --filter <text>  only URLs containing text, for example /api/
  --all            include scripts, styles, images and fonts
  --limit <n>      calls to show (default 40)
examples:
  ${BIN} trace test-results/cart-chromium-retry1/trace.zip
  ${BIN} trace ./trace-dir --filter /api/ --limit 100
`,
  setup: `usage: ${BIN} setup hooks [--project]
Installs a session-start hook in Claude Code, Codex and OpenCode that shows the home view. Safe to run again.
flags[1]:
  --project  install into this repository's agent config instead of your user config
examples:
  ${BIN} setup hooks
`,
};

export async function main(argv = process.argv.slice(2)): Promise<void> {
  // The plugin's session hook: plain text, silent when there is nothing to say.
  if (argv[0] === "hook") {
    const text = hook();
    if (text) process.stdout.write(`${text}\n`);
    return;
  }
  await runAxiCli({
    description: DESCRIPTION,
    version: VERSION,
    argv,
    topLevelHelp: TOP_LEVEL_HELP,
    getCommandHelp: (command) => (Object.hasOwn(COMMAND_HELP, command) ? COMMAND_HELP[command] : undefined),
    home: () => home(),
    // A null-prototype map, so `constructor` or `toString` is an unknown command, not an Object member.
    commands: Object.assign(Object.create(null) as Record<string, (args: string[]) => unknown>, {
      summary: (args: string[]) => summary(args),
      failures: (args: string[]) => failures(args),
      list: (args: string[]) => list(args),
      show: (args: string[]) => show(args),
      diff: (args: string[]) => diff(args),
      trace: (args: string[]) => trace(args),
      setup: (args: string[]) => setup(args),
    }) as Parameters<typeof runAxiCli>[0]["commands"],
  });
}
