import { benchmarkChanges } from "@/lib/benchmark/changes-report";
import { signedPoints } from "@/lib/benchmark/changes";
import { benchmarkDataset } from "@/lib/benchmark/dataset";
import { buildView, categoryName, defaultFilters, faqItems, providerName } from "@/lib/benchmark/view";
import { percent } from "@/lib/benchmark/format";
import { ACCESS_PROTOCOL } from "@/lib/benchmark/types";

export const dynamic = "force-dynamic";

const seconds = (ms: number | null) => (ms == null ? "n/a" : `${(ms / 1000).toFixed(2)} s`);

/** A Markdown summary of the latest results for AI assistants and crawlers. */
export async function GET() {
  try {
    const dataset = await benchmarkDataset();
    const view = buildView(dataset, defaultFilters);
    const run = view.run;
    const changes = await benchmarkChanges(dataset, defaultFilters).catch(() => null);
    const ranked = [...view.rows].filter((r) => r.rate != null).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));
    const lines = [
      "# TRACE",
      "",
      "> Weekly benchmark of web scraping APIs (context.dev, Exa, Firecrawl, Keenable). Every Friday at 00:15 UTC a new fresh sample of about 2,500 never-tested web pages goes to all four providers with caching turned off. A provider-blind automated judge grades each response. Published by context.dev, which is also one of the providers tested.",
      "",
      run ? `Latest sample: ${run.day} UTC; run ID: ${run.id}; protocol: ${run.protocol}; status: ${run.status}; scored for ${run.protocol === ACCESS_PROTOCOL ? "page access" : "useful content"}; ${view.selected.length} pages.` : "No sample is available yet.",
      "",
      `## ${view.accessOnly ? "Pages accessed" : "Pages with useful content"} (95% confidence interval)`,
      ...ranked.map((r) => {
        const rank = view.ranks.get(r.id);
        return `- ${rank?.place ?? "?"}${rank?.tied ? " (tied)" : ""}. ${providerName(r.id)}: ${percent(r.rate)} ±${((r.ci ?? 0) * 100).toFixed(1)}`;
      }),
      "",
      "## Key findings",
      ...view.findings.map((f) => `- ${f.lead} ${f.detail}`),
      "",
      ...(changes
        ? [
            `## Changes since ${changes.baseline.day}`,
            ...changes.findings.map((f) => `- ${f.lead} ${f.detail}`),
            ...changes.comparison.providers.map(
              (p) => `- ${providerName(p.id)}: ${percent(p.score.before)} to ${percent(p.score.after)} (${signedPoints(p.score.delta)} ±${(p.score.ci * 100).toFixed(1)} points); timeouts ${percent(p.timeouts.before)} to ${percent(p.timeouts.after)}`,
            ),
            "",
          ]
        : []),
      "## Latency (all requests, caching off)",
      ...view.lat.map((l) => `- ${providerName(l.id)}: median ${seconds(l.p50)}, p90 ${seconds(l.p90)}, p95 ${seconds(l.p95)}, p99 ${seconds(l.p99)}, timeouts ${percent(l.timeoutRate)}`),
      "",
      "## By category",
      ...view.cats.map((c) => `- ${categoryName(c.id)}: ${ranked.map((r) => `${providerName(r.id)} ${percent(c.rates[r.id as keyof typeof c.rates])}`).join(", ")}; ${c.verdict === "leads" && c.leader ? `${providerName(c.leader)} leads` : "statistically tied"}`),
      "",
      `## Cost per 1,000 ${view.accessOnly ? "accessed" : "useful-content"} pages (published prices)`,
      ...view.costs.map((c) => `- ${providerName(c.id)}: $${c.perAccessed1k?.toFixed(2) ?? "n/a"}${c.assumed ? " (assumes failed requests are billed)" : ""}`),
      "",
      "## Questions",
      ...faqItems(view).flatMap((item) => [`### ${item.q}`, item.a, ""]),
      "## Links",
      "- [Full report](https://trace.context.dev/)",
      "- [Run summaries API](https://trace.context.dev/api/report)",
      ...(run ? [`- [Page-level records for ${run.day}](https://trace.context.dev/api/download?run=${encodeURIComponent(run.id)})`] : []),
      "- [Source code](https://github.com/context-dot-dev/trace-benchmark)",
    ];
    return new Response(lines.join("\n") + "\n", {
      headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=900", "X-Content-Type-Options": "nosniff" },
    });
  } catch {
    return new Response("Results are temporarily unavailable.\n", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}
