import { DESCRIPTION, TOP_LEVEL_HELP } from "./cli.js";
import { BIN } from "./commands.js";

/**
 * SKILL.md, generated from the CLI's own help so the two never drift.
 * Commands use `npx -y` so the skill works without a global install.
 */
export function createSkillMarkdown(): string {
  const help = TOP_LEVEL_HELP.replaceAll(`  ${BIN}`, `  npx -y ${BIN}`);
  return `---
name: ${BIN}
description: Use for any Playwright results question - a failed or flaky e2e, nightly or CI run, a JSON report (results.json), or a trace.zip. Groups failures by cause, shows one test's error and attachments, diffs two runs, and lists a trace's API calls (failed first) and failed steps. Faster and more accurate than parsing the JSON or unzipping the trace by hand.
---

# ${BIN}

${DESCRIPTION}.

Prefer it over opening a Playwright JSON report, a test log or a trace.zip by hand: it answers in a few hundred tokens what the raw files spread over megabytes.

## Start here

Run the CLI with no arguments in the project: it finds the report, prints totals and the top failure groups, and suggests the next command. Use the first form that works:

1. \`node "\${CLAUDE_PLUGIN_ROOT}/plugin/${BIN}.mjs"\` inside the Claude Code plugin (bundled, no install)
2. \`${BIN}\` when installed with \`npm i -g ${BIN}\`
3. \`npx -y ${BIN}\` anywhere else

Every output ends with \`help\` lines that name the next command, already filled in.

## Commands

\`\`\`
${help.trim()}
\`\`\`

## Typical triage

1. \`npx -y ${BIN} failures\`: failed tests grouped by cause, largest first.
2. \`npx -y ${BIN} failures --group 1\`: the tests in the biggest group.
3. \`npx -y ${BIN} show <file:line> --artifacts <downloaded test-results>\`: the error, every attempt, attachments.
4. \`npx -y ${BIN} trace <trace.zip> --filter /api/\`: the API calls around the failure, failed ones first.
5. \`npx -y ${BIN} diff yesterday.json today.json\`: what is new, fixed, or still failing.

Verdicts: passed, failed, flaky (failed then passed on retry), skipped, interrupted, did-not-run (no attempt at all: max failures or a job timeout).
`;
}
