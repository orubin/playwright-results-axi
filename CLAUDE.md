# playwright-results-axi

An [AXI](https://axi.md) CLI that reads Playwright test results for agents. Read `README.md` first.

- Source in `src/`, entry `src/bin/playwright-results-axi.ts` (version fast path, then `src/cli.ts`). Commands in `src/commands.ts`, report parsing in `src/report.ts`, traces in `src/trace.ts` and `src/zip.ts`.
- Output is TOON via `axi-sdk-js` `runAxiCli`. Usage errors throw `AxiError(..., "VALIDATION_ERROR")` (exit 2); every other error exits 1. Errors go to stdout, never stderr.
- Generated files, never edited by hand: `skills/playwright-results-axi/SKILL.md` (`npm run build:skill`, from `src/skill.ts`) and `plugin/playwright-results-axi.mjs` (`npm run build:plugin`). `npm run check` fails when either is stale.
- Test fixtures are synthetic (`test/helpers.ts`). Never commit a real report, trace or screenshot: they hold other people's data. `test/real-reports.test.ts` runs against local reports only when `PW_RESULTS_REAL_DIR` is set.
- Before a commit: `npm run check` (build, skill check, bundle check, tests) and `claude plugin validate .`.
