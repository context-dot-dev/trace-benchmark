// Unit checks for the statistics behind every published number. No database needed:
//   npx tsx tests/analysis.test.ts
import assert from "node:assert/strict";
import { mcnemarP, pairwise, places, categoryResults, latency, failures, funnel, cost, findings, sites, failureDetail, failureSignal, withinBudget, latencyByCategory, fallbacks, clustered } from "../src/lib/benchmark/analysis";
import { baselines, changeFindings, compareSamples, pickBaseline, timeline } from "../src/lib/benchmark/changes";
import { fixesCsv, fixList } from "../src/lib/benchmark/fixes";
import { normalizePages, scorePages, type BenchmarkPage, type PageOutcome } from "../src/lib/benchmark/combined";
import { failureReason, hostOf, providerFailed, redirected } from "../src/lib/benchmark/outcomes";
import { categories } from "../src/lib/benchmark/types";

const checks: string[] = [];

// Exact McNemar: 10 to 0 is significant, 6 to 4 is not, and the test is symmetric.
assert.ok(mcnemarP(10, 0) < 0.01);
assert.ok(mcnemarP(6, 4) > 0.5);
assert.equal(mcnemarP(3, 9), mcnemarP(9, 3));
assert.equal(mcnemarP(0, 0), 1);
checks.push("Exact McNemar p-values are symmetric and separate clear from noisy differences");

// Failure labels: deadlines count as timeouts whatever the provider reports; account limits are not failures.
assert.equal(failureReason({ state: "done", success: false, error: "HTTP_408", elapsedMs: 27_000 }), "timeout");
assert.equal(failureReason({ state: "done", success: null, error: "INVALID_CONTENT_RESPONSE", elapsedMs: 26_100 }), "timeout");
assert.equal(failureReason({ state: "done", success: null, error: "INVALID_CONTENT_RESPONSE", elapsedMs: 900 }), "no_content");
assert.equal(failureReason({ state: "done", success: null, error: "HTTP_429", elapsedMs: 100 }), null);
assert.equal(failureReason({ state: "done", success: false, error: null, access: "not_accessed" }), "barrier");
assert.equal(providerFailed({ state: "done", success: null, error: "INVALID_CONTENT_RESPONSE" }), true);
assert.equal(providerFailed({ state: "done", success: null, error: "CACHED_RESPONSE" }), false);
checks.push("Timeouts, empty responses, barriers, and account limits are labeled consistently");

assert.equal(redirected("https://example.com/a/", "http://www.example.com/a?x=1"), false);
assert.equal(redirected("https://example.com/a", "https://example.com/"), true);
assert.equal(redirected("https://example.com/a", null), null);
checks.push("Redirect detection ignores scheme, www, query, and trailing slash");

// A synthetic sample with 100 pages per category. Context gets 95 and Keenable 94, but on partly
// different pages, so their gap is within the noise; Exa (80) and Firecrawl (79) likewise.
const ids = ["context", "keenable", "exa", "firecrawl"] as const;
const ok: Record<(typeof ids)[number], (i: number) => boolean> = {
  context: (i) => i < 95,
  keenable: (i) => i >= 3 && i <= 96,
  exa: (i) => i < 80,
  firecrawl: (i) => i >= 2 && i < 81,
};
const pages: BenchmarkPage[] = [];
for (const c of categories)
  for (let i = 0; i < 100; i++)
    pages.push({
      id: `${c.id}-${i}`,
      url: `https://example.org/${c.id}/${i}`,
      category: c.id,
      source: "daily",
      day: "2026-11-07",
      protocol: "scraping-bench-v6",
      results: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            state: "done",
            success: ok[id](i),
            error: ok[id](i) ? null : id === "exa" ? "INVALID_CONTENT_RESPONSE" : null,
            ms: 1000 + i * 10,
            access: ok[id](i) ? "accessed" : "not_accessed",
            quality: "substantive",
            identity: ok[id](i) && i % 50 !== 0 ? "match" : "wrong_target",
          } satisfies PageOutcome,
        ]),
      ),
    });
// One account-limited request must not count against keenable.
pages[0].results.keenable = { state: "done", success: null, error: "HTTP_429" };
const ids8 = categories.map((c) => c.id);
const rows = scorePages(pages, ids8);
const keenable = rows.find((r) => r.id === "keenable")!;
assert.equal(keenable.excluded, 1);
assert.equal(keenable.total, pages.length - 1);
assert.ok(keenable.ci! > 0 && keenable.ci! < 0.03);
checks.push("Account-limited requests leave the denominator and every score carries a confidence interval");

const pairs = pairwise(pages);
const ranks = places(rows, pairs);
assert.equal(ranks.get("context")?.place, 1);
assert.equal(ranks.get("keenable")?.place, 1, "a 1-point gap with disagreements both ways is a tie");
assert.equal(ranks.get("exa")?.place, 3);
assert.equal(ranks.get("firecrawl")?.place, 3);
checks.push("Places are shared unless a paired test separates neighbors");

const cats = categoryResults(pages, ids8);
assert.ok(cats.every((c) => c.verdict === "tied" && c.nobody === 3));
const lat = latency(pages);
assert.equal(lat.find((l) => l.id === "context")!.p50, 1490);
const fails = failures(pages);
assert.equal(fails.find((f) => f.id === "exa")!.reasons.no_content, 160);
const fun = funnel(pages, true);
const ctx = fun.find((f) => f.id === "context")!;
assert.equal(ctx.accessed, 760);
assert.equal(ctx.rightPage, 744);
const costs = cost(rows);
assert.equal(costs.find((c) => c.id === "context")!.perAccessed1k, 0.9, "Context does not bill failures");
assert.ok(costs.find((c) => c.id === "exa")!.assumed);
checks.push("Category verdicts, latency percentiles, failure reasons, the quality funnel, and cost agree with the sample");

const text = findings({ rows, pairs, categories: cats, categoryName: (id) => id, latency: lat, measure: "accessed", pages: pages.length });
assert.match(text[0].detail, /margin of error|share first place/);
checks.push("Generated findings never claim a lead the statistics do not support");

// Deeper views on a small hand-built sample: two sites, one of which only context.dev can read.
assert.equal(hostOf("https://WWW.Example.com/a?b=1"), "example.com");
const mk = (url: string, category: string, results: Record<string, Partial<PageOutcome>>): BenchmarkPage => ({
  id: url,
  url,
  category,
  source: "daily",
  day: "2026-11-07",
  protocol: "scraping-bench-v6",
  results: Object.fromEntries(
    Object.entries(results).map(([id, o]) => [id, { state: "done", error: null, success: null, ...o } as PageOutcome]),
  ),
});
const allOk = (ms: number) => ({ context: { success: true, ms }, exa: { success: true, ms }, firecrawl: { success: true, ms }, keenable: { success: true, ms } });
const small: BenchmarkPage[] = [
  mk("https://a.com/1", "news", allOk(500)),
  mk("https://www.a.com/2", "news", allOk(1500)),
  mk("https://b.com/1", "news", {
    context: { success: true, ms: 3000 },
    exa: { success: null, error: "INVALID_CONTENT_RESPONSE", ms: 900 },
    firecrawl: { success: false, ms: 800, quality: "thin" },
    keenable: { success: null, error: "REQUEST_TIMEOUT", ms: 30_000 },
  }),
  mk("https://b.com/2", "news", {
    context: { success: false, ms: 700, quality: "blocked" },
    exa: { success: false, ms: 700, quality: "blocked" },
    firecrawl: { success: false, ms: 700, quality: "blocked" },
    keenable: { success: null, error: "HTTP_429", ms: 100 },
  }),
];
const siteRows = sites(small);
assert.deepEqual(siteRows.map((s) => [s.host, s.pages]), [["a.com", 2], ["b.com", 2]]);
const b = siteRows[1];
assert.equal(b.providers.context.rate, 0.5);
assert.equal(b.providers.keenable.n, 1, "Account-limited results are left out of a site's rate");
assert.equal(b.providers.keenable.topReason, "timeout");
assert.equal(b.nobody, 0, "A page with an account-limited result is not counted as defeating everyone");
assert.equal(b.spread, 0.5);
const detail = failureDetail(small);
const fc = detail.find((d) => d.id === "firecrawl")!;
assert.deepEqual([fc.failed, fc.recoverable, fc.universal, fc.exclusive], [2, 1, 1, 0]);
assert.deepEqual(fc.hosts[0], { host: "b.com", failed: 2, pages: 2, recoverable: 1 });
assert.equal(fc.concentration, 1);
assert.equal(failureSignal({ state: "done", success: false, error: null, quality: "substantive", identity: "wrong_target" }), "judge: wrong page");
const budget = withinBudget(small, [1000, 5000]);
assert.deepEqual(budget.find((r) => r.id === "context")!.rates, [0.25, 0.75]);
assert.equal(budget.find((r) => r.id === "context")!.any, 0.75);
assert.equal(latencyByCategory(small, ["news"])[0].providers.keenable.n, 3);
const fb = fallbacks(small);
const pair = fb.pairs.find((p) => p.a === "exa" && p.b === "firecrawl")!;
assert.equal(pair.rate, 0.5);
assert.equal(fb.pages, 3, "The ceiling only uses pages every provider completed without an account limit");
assert.equal(fb.ceiling, 1);
checks.push("Site results, failure detail, latency budgets, and fallbacks agree with a hand-checked sample");

// Clustering: identical outcomes within each site widen the interval; independent pages leave it close.
const clusteredPages: BenchmarkPage[] = [];
for (let site = 0; site < 10; site++)
  for (let i = 0; i < 20; i++)
    clusteredPages.push(mk(`https://s${site}.org/${i}`, "news", { context: { success: site < 5 }, exa: { success: i % 2 === 0 } }));
const cl = clustered(clusteredPages, ["news"]);
const ctxCl = cl.find((c) => c.id === "context")!, exaCl = cl.find((c) => c.id === "exa")!;
assert.ok(ctxCl.ci! > 3 * ctxCl.naiveCi!, "Whole sites passing or failing together widen the interval");
assert.ok(exaCl.ci! < 1.1 * exaCl.naiveCi!, "Outcomes that vary within sites barely change the interval");
assert.equal(ctxCl.sites, 10);
assert.equal(ctxCl.siteWeighted, 0.5);
checks.push("Site-clustered intervals widen only when outcomes cluster by site");

// Compact transport: omitted state, error, and success come back with their defaults.
const restored = normalizePages([{ id: "p", url: "https://example.org", category: "news", source: "daily", results: { context: {} } } as unknown as BenchmarkPage], { day: "2026-11-07", protocol: "scraping-bench-v6" });
assert.deepEqual(restored[0].results.context, { state: "done", error: null, success: null });
assert.equal(restored[0].day, "2026-11-07");
checks.push("Compact page data is restored before any statistic is computed");

// Comparing samples. Each sample has 20 sites with 10 pages per category; `read` decides each result.
type Read = (provider: string, site: number, page: number, category: string) => boolean;
const sampleOf = (day: string, read: Read, cats: string[] = ids8): BenchmarkPage[] =>
  cats.flatMap((category) =>
    Array.from({ length: 200 }, (_, i) => {
      const site = Math.floor(i / 10), page = i % 10;
      return {
        id: `${day}-${category}-${i}`, url: `https://site${site}.${category}.example/${day}/${page}`, category,
        source: "daily", day, protocol: "scraping-bench-v6",
        results: Object.fromEntries(ids.map((id) => {
          const success = read(id, site, page, category);
          return [id, { state: "done", success, error: success ? null : "REQUEST_TIMEOUT", ms: success ? 1000 : 30_000 }];
        })),
      } as BenchmarkPage;
    }),
  );
const steady: Read = (_, site, page) => (site + page) % 10 !== 0;
const change = (c: ReturnType<typeof compareSamples>, id: string) => c.providers.find((p) => p.id === id)!;
const label = (id: string) => id;
{
  const same = compareSamples(sampleOf("2026-12-04", steady), sampleOf("2026-12-11", steady));
  assert.ok(same.providers.every((p) => p.cause === "flat" && Math.abs(p.score.delta) < 1e-9));
  assert.match(changeFindings(same, label)[0].lead, /^No clear change/);

  // One provider starts timing out everywhere: the change is its own, and timeouts explain it.
  const outage = compareSamples(sampleOf("2026-12-04", steady), sampleOf("2026-12-11", (id, s, p) => steady(id, s, p, "") && !(id === "keenable" && p < 3)));
  const k = change(outage, "keenable");
  assert.equal(k.cause, "provider");
  assert.equal(k.score.direction, "down");
  assert.ok(Math.abs(k.sameSites + k.mix - k.score.delta) < 1e-9 && Math.abs(k.mix) < 1e-9);
  assert.ok(Math.abs(k.sites.reduce((sum, x) => sum + x.impact, 0) - k.sameSites) < 1e-9);
  assert.ok(k.reasons.find((r) => r.id === "timeout")!.delta > 0.2);
  assert.ok(["context", "exa", "firecrawl"].every((id) => change(outage, id).cause === "flat"));
  assert.match(changeFindings(outage, label)[0].lead, /^Keenable fell/);

  // Everyone falls together: the sample got harder, no provider got worse.
  const harder = compareSamples(sampleOf("2026-12-04", steady), sampleOf("2026-12-11", (id, s, p) => steady(id, s, p, "") && p >= 3));
  assert.ok(harder.providers.every((p) => p.cause === "sample" && p.score.direction === "down" && Math.abs(p.field!.delta) < 1e-9));

  // Losing one site is reported even though the overall score stays within noise.
  const lost = compareSamples(sampleOf("2026-12-04", steady), sampleOf("2026-12-11", (id, s, p, c) => steady(id, s, p, c) && !(id === "exa" && s === 7 && c === "news")));
  assert.equal(change(lost, "exa").cause, "flat");
  assert.ok(changeFindings(lost, label).some((f) => f.lead === "Exa now misses most pages on site7.news.example."));

  // Different sites each time: the whole change is attributed to the mix of sites.
  const moved = sampleOf("2026-12-11", (_, s) => s > 4).map((p) => ({ ...p, url: p.url.replace("site", "other") }));
  const mix = change(compareSamples(sampleOf("2026-12-04", () => true), moved), "exa");
  assert.equal(mix.sameSites, 0);
  assert.ok(Math.abs(mix.mix + 0.25) < 1e-9);

  // Pending providers are withheld, and categories in only one sample are skipped.
  const partial = sampleOf("2026-12-11", steady);
  partial[0].results.exa = { state: "queued", success: null, error: null };
  const c = compareSamples(sampleOf("2026-12-04", steady, [...ids8, "other"]), partial);
  assert.deepEqual(c.incomplete, ["exa"]);
  assert.deepEqual(c.skippedCategories, ["other"]);
  assert.equal(change(c, "exa"), undefined);
}
checks.push("Sample comparisons separate provider changes, harder samples, lost sites, and site mix");

// What to fix: lost points add up to 1 minus the score; pending and account-limited results are not failures.
{
  const ok: PageOutcome = { success: true, state: "done", error: null }, bad: PageOutcome = { success: false, state: "done", error: "HTTP_502" };
  const at = (url: string, category: string, keenable: PageOutcome, exa: PageOutcome): BenchmarkPage =>
    ({ id: url, url, category, source: "daily", day: "2026-12-25", protocol: "scraping-bench-v6", results: { keenable, exa } });
  const a = [0, 1, 2, 3, 4, 5].map((i) => at(`https://a.com/${i}`, "news", bad, i < 4 ? ok : bad));
  const rest = [0, 1, 2, 3].map((i) => at(`https://b.com/${i}`, "news", ok, ok));
  const jobs = [at("https://c.com/1", "jobs", bad, bad), at("https://c.com/2", "jobs", ok, ok)];
  const ignored = [at("https://d.com/1", "jobs", { success: null, state: "pending", error: null }, ok), at("https://d.com/2", "jobs", { success: false, state: "done", error: "HTTP_429" }, ok)];
  const list = fixList([...a, ...rest, ...jobs, ...ignored], "keenable", { "a.com": { keenable: [9, 10] }, "c.com": { keenable: [0, 9] } });
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 1e-9, `${x} vs ${y}`);
  const score = scorePages([...a, ...rest, ...jobs], ["news", "jobs"]).find((r) => r.id === "keenable")!.rate!;
  near(list.lost, 1 - score);
  near(list.recoverable, 0.2);
  assert.deepEqual(list.sites.map((s) => [s.host, s.status]), [["a.com", "new"], ["c.com", null]]);
  assert.equal(list.sites[0].others.find((o) => o.id === "exa")!.read, 4);
  assert.deepEqual(list.sites[0].failed.map((f) => f.readBy.length), [1, 1, 1, 1, 0, 0]);
  assert.equal(fixList(a, "keenable", { "a.com": { keenable: [3, 10] } }).sites[0].status, "ongoing");
  assert.equal(fixesCsv(list).trim().split("\n").length, 8);
}
checks.push("Lost points by site add up to the score and leave out pending and account-limited results");

{
  const summary = (day: string, protocol = "scraping-bench-v6", status = "completed", rate = 0.9) => ({
    id: day, day, protocol, status, pages: 10, target: 10, finishedAt: null, categories: {},
    providers: ids.map((id) => ({ id, total: 10, useful: 9, failed: 1, unknown: 0, pending: 0, rate: id === "keenable" ? rate : 0.8, p50: 1, p95: 2, rateLimited: 0,
      categories: { news: { total: 10, useful: 9, unknown: 0, completed: 10 } } })),
  });
  const history = [summary("2026-12-25", undefined, "collecting"), summary("2026-12-18"), summary("2026-12-11"), summary("2026-12-04", "scraping-bench-v5")];
  assert.deepEqual(baselines(history, history[0]).map((r) => r.id), ["2026-12-18", "2026-12-11"]);
  assert.equal(pickBaseline(history, history[0], "previous")?.id, "2026-12-18");
  assert.equal(pickBaseline(history, history[0], "2026-12-11")?.id, "2026-12-11");
  assert.equal(pickBaseline(history, history[0], "2026-12-04")?.id, "2026-12-18", "another protocol is never a baseline");
  assert.equal(pickBaseline(history, history[3]), null);
  const points = timeline(history, "keenable", "scraping-bench-v6");
  assert.deepEqual(points.map((p) => p.run.id), ["2026-12-11", "2026-12-18"]);
  assert.ok(Math.abs(points[0].field! - 0.1) < 1e-9);
}
checks.push("Baselines and timelines use earlier completed samples under the same scoring rule");

console.log(JSON.stringify({ ok: true, checks }, null, 2));
