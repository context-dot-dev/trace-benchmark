import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

// Failures: the comparison is missing from server HTML; a stale comparison stays on screen after
// the baseline or filter changes; the provider choice is lost on reload; a failed comparison
// takes down the report; an unscored protocol is offered as a baseline; phone layout overflows.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const providers = ["context", "exa", "firecrawl", "keenable"];
const categories = ["news", "commerce", "jobs", "finance_filings", "research", "legal_regulatory", "software_docs", "community_social"];
const id = (day) => `scraping-bench-v6:${day}`;
/** 100 pages per category on ten sites; Keenable reads `read` of every ten. */
function sample(day, read) {
  const pages = categories.flatMap((category) => Array.from({ length: 100 }, (_, i) => ({
    id: `${category}-${i}`, url: `https://site${Math.floor(i / 10)}.${category}.example/${day}/${i}`, category, source: "daily",
    results: Object.fromEntries(providers.map((p) => [p, i % 10 < (p === "keenable" ? read : 9) ? { success: true, ms: 900 } : { success: false, error: "REQUEST_TIMEOUT", ms: 30000 }])),
  })));
  const group = (useful) => ({ total: 100, useful, unknown: 0, completed: 100 });
  const summary = {
    id: id(day), day, protocol: "scraping-bench-v6", status: "completed", pages: 800, target: 800, finishedAt: `${day}T01:00:00Z`,
    categories: Object.fromEntries(categories.map((c) => [c, 100])),
    providers: providers.map((p) => { const useful = p === "keenable" ? read * 10 : 90; return {
      id: p, total: 800, useful: useful * 8, failed: 800 - useful * 8, unknown: 0, pending: 0, rate: useful / 100, ci: 0.01, p50: 900, p95: 30000, rateLimited: 0,
      categories: Object.fromEntries(categories.map((c) => [c, group(useful)])) }; }),
  };
  return { pages, summary };
}
const samples = { [id("2026-12-25")]: sample("2026-12-25", 6), [id("2026-12-18")]: sample("2026-12-18", 9), [id("2026-12-11")]: sample("2026-12-11", 6) };
const old = { ...sample("2026-12-04", 9).summary, protocol: "scraping-bench-v5" };
const history = [...Object.values(samples).map((s) => s.summary), old];
const fixture = createServer((req, res) => {
  const run = new URL(req.url, "http://x").searchParams.get("run") || id("2026-12-25");
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ pages: samples[run].pages, report: { latest: samples[run].summary, history, collecting: null, records: [], totalRecords: 0, page: 0,
    health: { lastTick: null, error: null, sources: 0, healthySources: 0, evidenceBytes: 0 } } }));
});
await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
const port = process.env.TEST_PORT || "3196", base = `http://localhost:${port}`;
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", process.env.BENCHMARK_E2E_SERVER || "dev", "--port", port], {
  env: { ...process.env, BENCHMARK_DATA_ORIGIN: `http://127.0.0.1:${fixture.address().port}`, TRACE_WORKER_ENABLED: "0" }, stdio: "ignore",
});
const checks = [];
let browser;
try {
  let html = "";
  for (let i = 0; i < 90 && !html; i++) {
    html = await fetch(base, { signal: AbortSignal.timeout(30000) }).then((r) => (r.ok ? r.text() : "")).catch(() => "");
    if (!html) await new Promise((r) => setTimeout(r, 500));
  }
  assert.match(html, /Keenable fell 30\.0 points to 60\.0%/);
  checks.push("The comparison is in the server-rendered HTML");

  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base);
  const section = page.locator("#changes");
  await section.getByText("Keenable fell 30.0 points").waitFor();
  const bars = section.getByRole("table", { name: /^Score change since/ });
  assert.equal(await bars.locator(".is-dot.is-called").count(), 1);
  assert.match(await bars.getByRole("row").filter({ hasText: "Keenable" }).innerText(), /−30\.0[\s\S]*Declined/);
  assert.equal(await section.locator(".bench-heat-cell.is-called").count(), 8);
  await section.getByRole("tab", { name: "Table" }).first().click();
  await section.getByRole("columnheader", { name: "vs. others" }).waitFor();
  checks.push("The charts mark only real changes, and the table is one click away");

  const fixes = page.locator("#fixes");
  // Keenable misses 4 of 10 pages on every site; the others read 3 of those 4.
  assert.match((await fixes.locator(".bench-fix-summary").innerText()).replace(/\s+/g, " "), /40\.0 points lost, on 320 pages 30\.0 on pages another provider read 10\.0 on pages nobody else read/);
  await fixes.locator("summary").first().click();
  assert.equal(await fixes.locator("details[open] li a").count(), 4);
  const [file] = await Promise.all([page.waitForEvent("download"), fixes.getByRole("button", { name: "Failed pages as CSV" }).click()]);
  assert.equal(file.suggestedFilename(), "trace-keenable-failures-2026-12-25.csv");
  assert.equal(readFileSync(await file.path(), "utf8").trim().split("\n").length, 321);
  checks.push("What to fix ranks lost points by site, lists failing pages, and exports all of them");

  await section.getByRole("button", { name: "Compare with sample" }).or(section.getByRole("combobox", { name: "Compare with sample" })).first().click();
  assert.deepEqual((await page.getByRole("option").allInnerTexts()).map((t) => t.slice(0, 10)), ["2026-12-18", "2026-12-11"]);
  await page.getByRole("option", { name: /2026-12-11/ }).click();
  await section.getByText("No clear change for context.dev, Exa, Firecrawl, and Keenable.").waitFor();
  assert.equal(await section.getByText("Keenable fell").count(), 0);
  assert.equal(new URL(page.url()).searchParams.get("compare"), id("2026-12-11"));
  checks.push("Changing the baseline replaces the comparison and offers only samples under the same rule");

  await section.getByRole("tab", { name: "Exa" }).click();
  await page.waitForURL(/provider=exa/);
  await page.reload();
  assert.equal(await section.getByRole("tab", { name: "Exa" }).getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#history").getByRole("tab", { name: "Exa" }).getAttribute("aria-selected"), "true");
  checks.push("The provider choice is shared by both sections and survives a reload");

  await page.route("**/api/changes?*", (route) => route.fulfill({ status: 503, json: { error: "Unavailable" } }));
  await page.locator("#sample").getByRole("combobox", { name: "Category" }).or(page.locator("#sample").getByRole("button", { name: "Category" })).first().click();
  await page.getByRole("option", { name: "News" }).click();
  await section.getByText("This comparison is unavailable.").waitFor();
  assert.ok(await page.locator('#useful-content [data-score="keenable"]').innerText());
  checks.push("A failed comparison is reported in place and leaves the rest of the report working");

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await phone.goto(`${base}/?provider=keenable`);
  await phone.locator("#changes").getByText("Keenable fell").waitFor();
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(await phone.evaluate(() => [...document.querySelectorAll("#changes td, #history td")].filter((c) => c.scrollWidth > c.clientWidth + 1).length), 0);
  checks.push("Phone tables fit without clipped cells");
  console.log(JSON.stringify({ checks }, null, 2));
} finally {
  await browser?.close();
  app.kill();
  fixture.close();
}
