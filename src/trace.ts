import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { AxiError } from "axi-sdk-js";
import { readZip } from "./zip.js";
import { stripAnsi } from "./util.js";

export interface NetworkCall {
  /** Seconds since the first request in the trace. */
  at: number;
  method: string;
  /** HTTP status; -1 or 0 means the request never got an answer. */
  status: number;
  ms: number;
  url: string;
}

export interface FailedStep {
  step: string;
  error: string;
}

export interface TraceSummary {
  calls: NetworkCall[];
  failedSteps: FailedStep[];
  testErrors: string[];
  actions: number;
}

/** Reads a `trace.zip` or a folder it was unzipped into. */
export function readTrace(path: string): TraceSummary {
  if (!existsSync(path)) {
    throw new AxiError(`no trace at ${path}`, "NOT_FOUND", [
      "Pass a trace.zip from test-results/, or a folder it was unzipped into",
    ]);
  }
  const files = new Map<string, () => string>();
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path)) {
      if (/(^|-)trace\.(network|trace)$/.test(name) || name === "test.trace") {
        files.set(name, () => readFileSync(join(path, name), "utf8"));
      }
    }
  } else {
    let zip: Map<string, () => Buffer>;
    try {
      zip = readZip(readFileSync(path));
    } catch (e) {
      throw new AxiError(`${path} is not a readable trace zip (${(e as Error).message})`, "INVALID_TRACE", [
        "Pass the trace.zip Playwright saved next to the failed test's screenshot",
      ]);
    }
    for (const [name, read] of zip) {
      if (/(^|-)trace\.(network|trace)$/.test(name) || name === "test.trace") files.set(name, () => read().toString("utf8"));
    }
  }
  if (files.size === 0) {
    throw new AxiError(`${path} holds no trace data`, "INVALID_TRACE", [
      "Record traces with `use: { trace: \"on-first-retry\" }` or `--trace on`",
    ]);
  }
  return summarize(files);
}

function* jsonLines(text: string): Generator<Record<string, unknown>> {
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      yield JSON.parse(line) as Record<string, unknown>;
    } catch {
      // a truncated last line in a trace killed mid-write: skip it
    }
  }
}

function summarize(files: Map<string, () => string>): TraceSummary {
  const raw: { started: number; method: string; status: number; ms: number; url: string }[] = [];
  const titles = new Map<string, string>();
  const failedSteps: FailedStep[] = [];
  const testErrors: string[] = [];
  let actions = 0;

  // Every context writes its own N-trace.network: read them all.
  for (const [name, read] of files) {
    if (!name.endsWith(".network")) continue;
    for (const e of jsonLines(read())) {
      if (e.type !== "resource-snapshot") continue;
      const s = e.snapshot as {
        startedDateTime?: string;
        time?: number;
        request?: { method?: string; url?: string };
        response?: { status?: number };
      };
      const url = s.request?.url ?? "";
      if (!url || url.startsWith("data:")) continue;
      raw.push({
        started: Date.parse(s.startedDateTime ?? "") || 0,
        method: s.request?.method ?? "GET",
        status: s.response?.status ?? -1,
        ms: Math.round(s.time ?? -1),
        url,
      });
    }
  }
  for (const [name, read] of files) {
    if (!name.endsWith(".trace")) continue;
    for (const e of jsonLines(read())) {
      if (e.type === "before") {
        const title =
          (e.title as string | undefined) ??
          [e.class, e.method].filter(Boolean).join(".");
        titles.set(e.callId as string, title);
        if (e.class !== "Test" || e.method === "pw:api" || e.method === "expect") actions += 1;
      } else if (e.type === "after" && e.error) {
        const err = e.error as { message?: string };
        const message = firstLines(err.message ?? "", 2);
        if (!failedSteps.some((f) => f.error === message && f.step === titles.get(e.callId as string))) {
          failedSteps.push({ step: titles.get(e.callId as string) ?? (e.callId as string), error: message });
        }
      } else if (e.type === "error") {
        testErrors.push(firstLines((e.message as string) ?? "", 2));
      }
    }
  }
  raw.sort((a, b) => a.started - b.started);
  const t0 = raw.find((r) => r.started > 0)?.started ?? 0;
  return {
    calls: raw.map((r) => ({
      at: r.started && t0 ? Math.round((r.started - t0) / 100) / 10 : 0,
      method: r.method,
      status: r.status,
      ms: r.ms,
      url: r.url,
    })),
    failedSteps,
    testErrors: [...new Set(testErrors)],
    actions,
  };
}

function firstLines(text: string, n: number): string {
  return stripAnsi(text)
    .split("\n")
    .map((l) => l.trim().replace(/^- /, ""))
    .filter((l) => l && !/^Call log:?$/i.test(l))
    .slice(0, n)
    .join(" | ");
}

const ASSET = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|map|webm|mp4)(\?|$)/i;

/** True for scripts, styles, images and fonts: the noise around the calls that matter. */
export function isAsset(url: string): boolean {
  try {
    return ASSET.test(new URL(url).pathname);
  } catch {
    return ASSET.test(url);
  }
}

export function isProblem(c: NetworkCall): boolean {
  return c.status <= 0 || c.status >= 400;
}

const SECRET_KEY = /token|code|sig|signature|secret|password|passwd|pwd|auth|session|apikey|api_key|key|credential|^x-amz-/i;

/**
 * Path and a short query, origin dropped (the host is the same on every line). Values of secret-looking
 * query keys (tokens, OAuth codes, presigned signatures) are replaced by `***`.
 */
export function shortUrl(url: string, queryLimit = 80): string {
  try {
    const u = new URL(url);
    const pairs = [...u.searchParams.entries()].map(([k, v]) => `${k}=${SECRET_KEY.test(k) ? "***" : v}`);
    const search = pairs.length ? `?${pairs.join("&")}` : "";
    const q = search.length > queryLimit ? `${search.slice(0, queryLimit)}...` : search;
    return `${u.pathname}${q}`;
  } catch {
    return url.split("?")[0].slice(0, 200);
  }
}
