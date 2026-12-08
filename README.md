<h1 align="center">playwright-results-axi</h1>

<h3 align="center">Your agent should read test results, not test reports</h3>

<p align="center">
  <a href="https://github.com/orubin/playwright-results-axi/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/orubin/playwright-results-axi/ci.yml?style=flat-square&label=ci" /></a>
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" />
  <img alt="AXI validate: 12/12" src="https://img.shields.io/badge/axi--axi%20validate-12%2F12-brightgreen?style=flat-square" />
  <img alt="Node 20+" src="https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square" />
</p>

Playwright test results for coding agents, designed with [AXI](https://axi.md) (Agent eXperience Interface).

A nightly Playwright run leaves a JSON report of several megabytes and a trace.zip per failed test. Agents read them by writing throwaway `jq` and Python one after another, and they still miss things: the locator that a timeout waited on sits in the test's *second* error, a test with no attempt looks like a skip, and 85 failures with one cause hide among 116.

`playwright-results-axi` turns those files into a few lines of [TOON](https://toonformat.dev): what failed, grouped by cause, one test's error and attachments, what changed since yesterday, and which API calls in a trace failed. Every answer ends with the next command to run.

- **One call instead of a script.** `failures` reads all tests, takes the last attempt, strips colours, and groups by cause.
- **Correct counts.** Every verdict is counted and checked against Playwright's own `stats`: passed, failed, flaky, skipped, interrupted, and **did-not-run** (no attempt at all, for example after `maxFailures` or a job timeout).
- **Small output.** A 4.3 MB report becomes an 870-byte home view, and a 3.5 MB trace becomes a 5 KB list of calls.
- **Read only and local.** It reads files on disk and never prints headers, cookies, bodies or secret query values. Its only network call is to npm, and only when you run `update`.

## How it works

<p align="center"><img src="https://raw.githubusercontent.com/orubin/playwright-results-axi/main/docs/architecture.svg" alt="results.json, trace.zip and test-results go into playwright-results-axi, which returns a 1-5 KB TOON answer to the agent" width="860"></p>

<details><summary>The same flow as a Mermaid diagram, with the session hook</summary>

```mermaid
flowchart LR
  subgraph run["A Playwright run leaves"]
    R["results.json<br/>(JSON reporter)"]
    T["trace.zip<br/>(per failed test)"]
    A["test-results/<br/>screenshots, error-context"]
  end
  subgraph cli["playwright-results-axi"]
    P["parse every test<br/>last attempt, all errors"]
    G["group failures<br/>by cause"]
    N["trace: API calls,<br/>failed steps"]
  end
  R --> P --> G
  T --> N
  A -. "--artifacts" .-> P
  G --> O["a few lines of TOON<br/>+ next-step hints"]
  N --> O
  O --> AG["Claude Code, Codex,<br/>OpenCode, any agent"]
  H["session-start hook"] -. "2-line summary" .-> AG
```

</details>

## Benchmark

<!-- bench:start -->
<p align="center"><img src="https://raw.githubusercontent.com/orubin/playwright-results-axi/main/docs/benchmark.svg" alt="With playwright-results-axi: 20% cheaper, 39% faster, 27% fewer tokens, 20% fewer turns" width="760"></p>

I ran the same headless Claude Code agent (Sonnet 5.5) 50 times on real data: a nightly Playwright report with 879 tests and 116 failures, and a 37 MB trace of a test that hung. That is 5 questions, each asked 5 times with the plugin and 5 times without. Both conditions got the identical prompt and the same tools: Bash, Read, Grep and Glob. The only difference was `--plugin-dir`, which adds this plugin's session hook and skill. The prompt never mentions the tool. Each answer was graded against the known right answer.

| Question (5 runs each) | Correct: without / with | Cost per question | Time | Tokens read |
| --- | --- | --- | --- | --- |
| Count failed, flaky and never-run tests | 100% / 80% → 100% after fix | $0.044 / **$0.045** | 7.2s / **7.1s** | 69k / **53k** |
| Find the biggest failure cause | 100% / 100% | $0.069 / **$0.053** | 18.0s / **7.7s** | 121k / **81k** |
| Group every failure by cause | 100% / 100% | $0.101 / **$0.068** | 24.5s / **13.7s** | 127k / **84k** |
| Explain one test's failure | 100% / 100% | $0.054 / **$0.049** | 9.1s / **6.3s** | 79k / **67k** |
| Find failed API calls in a trace | 100% / 100% | $0.061 / **$0.050** | 9.9s / **6.9s** | 74k / **55k** |
| **All 50 runs** | 100% / 96% | $0.066 / **$0.053** (-20%) | 13.8s / **8.3s** (-39%) | 94k / **68k** (-27%) |

**Cost per question** is the API cost Claude Code reports for one whole session (`total_cost_usd` at Sonnet 5.5 prices, prompt caching included), from the question to the final answer.

What the numbers say:

- **The more work a question needs, the bigger the gain.** Grouping 116 failures by cause took the agent 24.5 s and $0.10 with `jq` and Python, against 13.7 s and $0.068 with `failures` (33% cheaper, 44% faster). Simple counting is a tie, since one `jq` line already answers it.
- **The agent with the plugin used the tool in 21 of 25 runs.** It skipped the tool only on the counting question.
- **One run with the plugin answered wrong, and it exposed a real flaw.** The tool showed "112 failed, 4 interrupted", while the question asked for Playwright's "unexpected", which is 116. The home view and `summary` now also print Playwright's own counters (`playwright_stats`). With that change, the counting question passed 5 of 5.
- **In an earlier 30-run pilot**, the agent without the plugin got 3 of 15 answers wrong: it counted 83 instead of 85, said the report doesn't name the element a timed-out click waited for (it sits in the second error), and merged an 8-test cause into a vague group. The pilot ran an older version of the tool, so the table above uses only the final run.

You can reproduce this on your own reports with `node bench/run.mjs --tasks <your tasks.json> --out <dir>`: each task is a prompt, the files to copy in, and regexes for the right answer. The run used Claude Code 2.1.339 on 08.12.2026.
<!-- bench:end -->

## Quick start

### Claude Code plugin (no install)

```text
/plugin marketplace add orubin/playwright-results-axi
/plugin install playwright-results-axi@playwright-results-axi
```

The plugin brings the CLI (bundled, one file), a skill that teaches the commands, and a session-start hook. When a session starts in a folder with a report, Claude sees two lines like:

```text
playwright-results-axi: Playwright report ./results.json (2026-01-05 02:00 UTC, ran 1m 1s): 3 failed, 1 flaky of 8.
Run `playwright-results-axi` for the top failures, `playwright-results-axi failures` for all of them, `playwright-results-axi --help` for every command.
```

In a folder with no report and no trace, the hook prints nothing.

### Any agent

```sh
npx -y playwright-results-axi            # run it once, no install
npm install -g playwright-results-axi    # or install it
playwright-results-axi setup hooks       # optional: session hook for Claude Code, Codex and OpenCode
npx skills add orubin/playwright-results-axi --skill playwright-results-axi   # or only the skill
```

Install either the plugin or `setup hooks`, not both, or the summary shows twice. The plugin's hook is the quieter one: it prints only in a folder with a report or trace. A `setup hooks` hook runs the plain home view, which in other folders prints four lines saying no report was found.

The tool reads Playwright's JSON reporter output. If your config doesn't write one yet:

```ts
// playwright.config.ts
reporter: [["list"], ["json", { outputFile: "results.json" }]],
```

## Usage

With no arguments it finds the report in the current folder (`results.json`, `playwright-results.json`, `test-results/results.json` and other common names, or any report-shaped JSON) and shows the state:

```text
$ playwright-results-axi
bin: ~/.npm-global/bin/playwright-results-axi
description: "Read Playwright test results: failures grouped by cause, one test's error, run-to-run diffs, and trace API calls"
report: "./results.json (2026-01-05 02:00 UTC, ran 1m 1s)"
totals: "8 tests: 1 passed, 3 failed, 1 flaky, 1 skipped, 1 interrupted, 1 did not run"
top_failures[2]{group,tests,error}:
  1,2,"Error: expect(locator).toBeVisible() failed | Locator: getByTestId('cart-count')"
  2,1,"Test timeout of Nms exceeded. | waiting for getByRole('button', { name: 'Next' })"
help[2]: Run `playwright-results-axi failures` for all 2 failure groups,"Run `playwright-results-axi show <file:line>` for one test"
```

The examples here use made-up reports from the test fixtures.

### Failures, grouped by cause

```text
$ playwright-results-axi failures --group 1
group: 1
error: "Error: expect(locator).toBeVisible() failed | Locator: getByTestId('cart-count')"
count: 2 of 2 tests
tests[2]{ref,title,attempts}:
  "cart.spec.ts:10@firefox",adds an item,3
  "cart.spec.ts:20",removes an item,1
help[1]: Run `playwright-results-axi show <ref>` for the full error and attachments
```

A cause is the first error line, plus the locator for generic timeouts and `expect` failures. Numbers, UUIDs and long ids are normalized, so the same failure on different records lands in one group.

### One test

```text
$ playwright-results-axi show cart.spec.ts:10@firefox
test:
  ref: "cart.spec.ts:10@firefox"
  title: adds an item
  describe: cart
  project: firefox
  verdict: failed
  attempts: failed failed failed
  took: 15.9s
  error_at: "cart.spec.ts:14"
  error: "Error: expect(locator).toBeVisible() failed\n\nLocator: getByTestId('cart-count')\nExpected: visible\nTimeout: 5000ms\n\nCall log:\n  - waiting for getByTestId('cart-count')\n\n    at cart.spec.ts:14:5"
annotations[1]{type,description}:
  issue,SHOP-12
attachments[2]{name,attempt,path,here}:
  trace,2,./test-results/cart-adds-firefox-retry1/trace.zip,false
  screenshot,3,./test-results/cart-adds-firefox-retry2/test-failed-1.png,false
stdout: cart has 0 items
help[2]: Run `playwright-results-axi trace ./test-results/cart-adds-firefox-retry1/trace.zip` for its API calls and failed steps,"Attachments are not on this machine: download the CI artifact and pass `--artifacts <dir>`"
```

Attachment paths from CI are rebased onto a local copy with `--artifacts <dir>`, for example a downloaded `test-results` artifact. The trace from the first retry is kept even when the last attempt has none.

### What changed since the last run

```text
$ playwright-results-axi diff results.json today.json
base: "./results.json (2026-01-05 02:00 UTC, ran 1m 1s)"
head: "./today.json (2026-01-06 02:00 UTC, ran 59.0s)"
change: "1 new failure, 1 fixed, 2 still failing, 1 newly flaky, 1 test added, 1 removed"
new_failures[1]{ref,error}:
  "cart.spec.ts:10@chromium","Error: price mismatch: expected N, got N"
fixed[1]{ref,title}:
  "cart.spec.ts:10@firefox",adds an item
still_failing[2]{ref,title}:
  "cart.spec.ts:20",removes an item
  "search.spec.ts:30",pages the results
newly_flaky[1]{ref,title}:
  "login.spec.ts:12",rejects a bad password
help[1]: Run `playwright-results-axi show <ref> --report today.json` for a new failure's error
```

### Inside a trace

```text
$ playwright-results-axi trace trace.zip
trace: trace.zip
requests: "5 total, 4 non-asset, 2 failed or unanswered"
test_errors[1]: Test timeout of 30000ms exceeded.
failed_steps[1]{step,error}:
  Expect toBeVisible,"Error: expect(locator).toBeVisible() failed | Locator: getByTestId('cart-count')"
calls[4]{at,method,status,ms,path}:
  0s,GET,200,300,/
  1s,GET,200,120,/api/cart?user=1
  2s,POST,500,950,/api/cart/items
  3s,GET,no answer,-1,/api/recommendations
help[2]: "Add `--all` to include scripts, styles and images",Add `--filter /api/` to keep only matching URLs
```

It reads every browser context's network log in the trace, so calls from a second context aren't missed. Failed and unanswered calls come first, then the latest ones, since the end of a trace is where a test hangs. A zip or an unzipped folder both work.

### Commands

| Command | What it answers |
| --- | --- |
| *(none)* | Where is the report, how did the run go, what are the top causes? |
| `summary [report]` | Totals, per-project counts, the 5 biggest failure groups, the 3 slowest tests. |
| `failures [report]` | Failed tests grouped by cause. `--group <n>`, `--file`, `--grep`, `--project`, `--limit`. |
| `list [report] --status <verdict>` | Every test with one verdict: `passed`, `failed`, `flaky`, `skipped`, `interrupted`, `did-not-run`. `--fields` picks columns (title, attempts, project, took, error, error_at, ...). |
| `show <file:line \| title>` | One test: every attempt, the last error, annotations, attachments, stdout. `--report`, `--artifacts`, `--full`. |
| `diff <base> <head>` | New failures, fixed, still failing, newly flaky, added and removed tests. |
| `trace <trace.zip \| dir>` | API calls (failed first), failed steps, test errors. `--filter`, `--all`, `--limit`. |
| `setup hooks [--project]` | Adds the home view to Claude Code, Codex and OpenCode session start. |
| `update` | Self-update, built into every AXI. |

Every command has `--help`. An unknown flag fails with exit code 2 and lists the valid flags. Errors go to stdout as TOON, with a suggested fix.

## Privacy

The tool only reads local files (the one exception: `update` asks the npm registry for the latest version). Reports and traces can contain real data from the system under test, so:

- `trace` prints method, status, time and path. It never prints headers, cookies or bodies. The values of secret-looking query keys (`token`, `code`, `signature`, `key`, `X-Amz-*` and similar) show as `***`.
- Stack paths are made relative to the test root, so CI machine paths don't leak.
- This repository's test fixtures are synthetic. Keep real reports out of issues and pull requests.

## Development

```sh
npm ci
npm run check              # build, skill and bundle freshness, 73 tests
npm run build:skill        # regenerate skills/playwright-results-axi/SKILL.md from the CLI help
npm run build:plugin       # regenerate plugin/playwright-results-axi.mjs (the plugin's bundled CLI)
claude plugin validate .   # Claude Code plugin manifest, hook and skill
npx -y axi-axi validate "node dist/bin/playwright-results-axi.js" --dir .   # AXI compliance: 12/12
```

`PW_RESULTS_REAL_DIR=<folder of runs> npx vitest run test/real-reports.test.ts` checks that the counts add up to Playwright's own `stats` on your real reports, without committing them. It passed on 9 real nightly reports with 75 to 879 tests each.

The benchmark harness is `bench/run.mjs`. It takes a private tasks file, so your reports and questions never enter the repo.

## License

MIT
