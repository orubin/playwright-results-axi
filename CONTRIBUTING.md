# Contributing

Issues and pull requests are welcome.

1. `npm ci`
2. Make the change in `src/`, with a test in `test/` (fixtures are synthetic: build them in `test/helpers.ts`).
3. `npm run build:skill && npm run build:plugin` when the help text or the code changed.
4. `npm run check` and `claude plugin validate .` must pass.

Never add a real Playwright report, trace or screenshot to the repo. They contain URLs, names and data from the system under test.
