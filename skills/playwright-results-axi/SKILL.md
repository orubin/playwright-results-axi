---
name: playwright-results-axi
description: Use for any Playwright results question - a failed or flaky e2e, nightly or CI run, a JSON report (results.json), or a trace.zip. Groups failures by cause, shows one test's error and attachments, diffs two runs, and lists a trace's API calls (failed first) and failed steps. Faster and more accurate than parsing the JSON or unzipping the trace by hand.
---

# playwright-results-axi

Read Playwright test results: failures grouped by cause, one test's error, run-to-run diffs, and trace API calls.

Prefer it over opening a Playwright JSON report, a test log or a trace.zip by hand: it answers in a few hundred tokens what the raw files spread over megabytes.

## Start here

Run the CLI with no arguments in the project: it finds the report, prints totals and the top failure groups, and suggests the next command. Use the first form that works:

1. `node "${CLAUDE_PLUGIN_ROOT}/plugin/playwright-results-axi.mjs"` inside the Claude Code plugin (bundled, no install)
2. `playwright-results-axi` when installed with `npm i -g playwright-results-axi`
3. `npx -y playwright-results-axi` anywhere else

Every output ends with `help` lines that name the next command, already filled in.

## Commands

```
usage: playwright-results-axi [command] [args] [flags]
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
  npx -y playwright-results-axi
  npx -y playwright-results-axi failures results.json
  npx -y playwright-results-axi show login.spec.ts:12 --artifacts ./test-results
  npx -y playwright-results-axi trace test-results/login-chromium/trace.zip --filter /api/
```

## Typical triage

1. `npx -y playwright-results-axi failures`: failed tests grouped by cause, largest first.
2. `npx -y playwright-results-axi failures --group 1`: the tests in the biggest group.
3. `npx -y playwright-results-axi show <file:line> --artifacts <downloaded test-results>`: the error, every attempt, attachments.
4. `npx -y playwright-results-axi trace <trace.zip> --filter /api/`: the API calls around the failure, failed ones first.
5. `npx -y playwright-results-axi diff yesterday.json today.json`: what is new, fixed, or still failing.

Verdicts: passed, failed, flaky (failed then passed on retry), skipped, interrupted, did-not-run (no attempt at all: max failures or a job timeout).
