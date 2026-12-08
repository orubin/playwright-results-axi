import { deflateRawSync } from "node:zlib";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Synthetic reports in Playwright's JSON reporter shape. Every name here is made up.

const ROOT = "/ci/work/shop/tests";
const RESULTS = "/ci/work/shop/test-results";
const red = (s: string) => `\u001b[31m${s}\u001b[39m`;

type Result = Record<string, unknown>;
const pass = (duration = 1200): Result => ({ status: "passed", duration, errors: [], attachments: [], stdout: [] });
const fail = (message: string, extra: Result = {}): Result => ({
  status: "failed",
  duration: 5300,
  error: { message },
  errors: [{ message }],
  attachments: [],
  stdout: [],
  ...extra,
});

function spec(title: string, file: string, line: number, tests: Record<string, unknown>[]) {
  return { title, ok: tests.every((t) => t.status !== "unexpected"), tags: [], id: `${file}-${line}`, file, line, column: 3, tests };
}
function test(project: string, status: string, results: Result[], annotations: unknown[] = []) {
  return { timeout: 30000, annotations, expectedStatus: "passed", projectId: project, projectName: project, status, results };
}

const cartCount = (ms: number) =>
  `Error: ${red("expect(locator).toBeVisible()")} failed\n\nLocator: getByTestId('cart-count')\nExpected: visible\nTimeout: ${ms}ms\n\nCall log:\n  - waiting for getByTestId('cart-count')\n\n    at ${ROOT}/cart.spec.ts:14:5`;

/** Base run: 8 tests, every verdict, two projects, nested describes. */
export function baseReport() {
  return {
    config: { rootDir: ROOT, configFile: "/ci/work/shop/playwright.config.ts", projects: [] },
    suites: [
      {
        title: "cart.spec.ts",
        file: "cart.spec.ts",
        line: 0,
        column: 0,
        specs: [],
        suites: [
          {
            title: "cart",
            file: "cart.spec.ts",
            line: 3,
            column: 1,
            specs: [
              spec("adds an item", "cart.spec.ts", 10, [
                test("chromium", "expected", [pass()]),
                test(
                  "firefox",
                  "unexpected",
                  [
                    fail(cartCount(5000), {
                      attachments: [{ name: "screenshot", contentType: "image/png", path: `${RESULTS}/cart-adds-firefox/test-failed-1.png` }],
                    }),
                    fail(cartCount(5000), {
                      attachments: [{ name: "trace", contentType: "application/zip", path: `${RESULTS}/cart-adds-firefox-retry1/trace.zip` }],
                    }),
                    fail(cartCount(5000), {
                      errorLocation: { file: `${ROOT}/cart.spec.ts`, line: 14, column: 5 },
                      attachments: [{ name: "screenshot", contentType: "image/png", path: `${RESULTS}/cart-adds-firefox-retry2/test-failed-1.png` }],
                      stdout: [{ text: "cart has 0 items\n" }],
                    }),
                  ],
                  [{ type: "issue", description: "SHOP-12" }],
                ),
              ]),
            ],
            suites: [
              {
                title: "checkout",
                file: "cart.spec.ts",
                line: 18,
                column: 3,
                specs: [spec("removes an item", "cart.spec.ts", 20, [test("chromium", "unexpected", [fail(cartCount(7000))])])],
                suites: [],
              },
            ],
          },
        ],
      },
      {
        title: "login.spec.ts",
        file: "login.spec.ts",
        line: 0,
        column: 0,
        specs: [
          spec("logs in", "login.spec.ts", 5, [test("chromium", "flaky", [fail("Error: net::ERR_CONNECTION_RESET"), pass()])]),
          spec("rejects a bad password", "login.spec.ts", 12, [
            test("chromium", "skipped", [{ status: "skipped", duration: 0, errors: [], attachments: [], stdout: [] }], [
              { type: "skip", description: "flow under rework" },
            ]),
          ]),
          spec("locks after five tries", "login.spec.ts", 20, [test("chromium", "skipped", [])]),
        ],
        suites: [],
      },
      {
        title: "search.spec.ts",
        file: "search.spec.ts",
        line: 0,
        column: 0,
        specs: [
          spec("finds by name", "search.spec.ts", 8, [
            test("chromium", "unexpected", [{ status: "interrupted", duration: 900, errors: [], attachments: [], stdout: [] }]),
          ]),
          spec("pages the results", "search.spec.ts", 30, [
            test("chromium", "unexpected", [
              {
                status: "timedOut",
                duration: 30000,
                error: { message: "Test timeout of 30000ms exceeded." },
                errors: [
                  { message: "Test timeout of 30000ms exceeded." },
                  { message: "Error: locator.click: Test timeout of 30000ms exceeded.\nCall log:\n  - waiting for getByRole('button', { name: 'Next' })\n" },
                ],
                attachments: [],
                stdout: [],
              },
            ]),
          ]),
        ],
        suites: [],
      },
    ],
    errors: [],
    stats: { startTime: "2026-01-05T02:00:00.000Z", duration: 61000, expected: 1, skipped: 2, unexpected: 4, flaky: 1 },
  };
}

/** Next run: adds-an-item on firefox fixed, chromium now fails; a bad password test turns flaky; one test added, one removed. */
export function headReport() {
  const r = baseReport();
  const cart = r.suites[0].suites[0];
  const adds = cart.specs[0].tests;
  adds[0] = test("chromium", "unexpected", [fail("Error: price mismatch: expected 10, got 12")]);
  adds[1] = test("firefox", "expected", [pass()]);
  const login = r.suites[1];
  login.specs[1] = spec("rejects a bad password", "login.spec.ts", 12, [test("chromium", "flaky", [fail("Error: flaky"), pass()])]);
  const search = r.suites[2];
  search.specs.splice(0, 1);
  search.specs.push(spec("filters by price", "search.spec.ts", 44, [test("chromium", "expected", [pass()])]));
  r.stats = { startTime: "2026-01-06T02:00:00.000Z", duration: 59000, expected: 2, skipped: 1, unexpected: 3, flaky: 2 };
  return r;
}

export function emptyReport() {
  return { config: { rootDir: ROOT }, suites: [], errors: [], stats: { startTime: "2026-01-05T02:00:00.000Z", duration: 10, expected: 0, skipped: 0, unexpected: 0, flaky: 0 } };
}

export function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "pw-results-axi-"));
}

export function writeJson(dir: string, name: string, data: unknown): string {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

// ---------------------------------------------------------------------------
// A tiny zip writer, enough to build trace fixtures (stored and deflated entries).

export function makeZip(files: Record<string, string>, deflate = true): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const body = deflate ? deflateRawSync(data) : data;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const line = (o: unknown) => JSON.stringify(o);

/** A trace with two contexts (the first empty, like real traces), assets, a 500 and an unanswered call. */
export function traceFiles(): Record<string, string> {
  const req = (t: string, method: string, url: string, status: number, time: number) =>
    line({ type: "resource-snapshot", snapshot: { startedDateTime: t, time, request: { method, url, headers: [{ name: "authorization", value: "Bearer secret-token" }] }, response: { status } } });
  return {
    "0-trace.network": "",
    "1-trace.network": [
      req("2026-01-05T02:00:00.000Z", "GET", "https://shop.example/", 200, 300),
      req("2026-01-05T02:00:00.500Z", "GET", "https://shop.example/assets/app.js", 200, 80),
      req("2026-01-05T02:00:01.000Z", "GET", "https://shop.example/api/cart?user=1", 200, 120),
      req("2026-01-05T02:00:02.000Z", "POST", "https://shop.example/api/cart/items", 500, 950),
      req("2026-01-05T02:00:03.000Z", "GET", "https://shop.example/api/recommendations", -1, -1),
      line({ type: "resource-snapshot", snapshot: { startedDateTime: "2026-01-05T02:00:03.100Z", time: 1, request: { method: "GET", url: "data:image/png;base64,AAAA" }, response: { status: 200 } } }),
      '{"type":"resource-snapshot","snapshot":', // a line cut off mid-write
    ].join("\n"),
    "1-trace.trace": [
      line({ type: "before", callId: "call@1", class: "Frame", method: "click", title: "Click getByTestId('add-to-cart')" }),
      line({ type: "after", callId: "call@1" }),
    ].join("\n"),
    "test.trace": [
      line({ type: "before", callId: "expect@2", class: "Test", method: "expect", title: "Expect toBeVisible" }),
      line({ type: "after", callId: "expect@2", error: { message: `Error: ${red("expect(locator).toBeVisible()")} failed\n\nLocator: getByTestId('cart-count')` } }),
      line({ type: "error", message: red("Test timeout of 30000ms exceeded.") }),
    ].join("\n"),
  };
}
