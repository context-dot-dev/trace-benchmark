// Where one provider loses its points, site by site, so its team knows what to look at first.
import { scored, type ProviderId } from "./analysis";
import { MIN_CHANGED_SITE_PAGES, type SiteBaseline } from "./changes";
import type { BenchmarkPage } from "./combined";
import { failureReason, hostOf, type FailureReason } from "./outcomes";
import { providers } from "./types";

const ids = providers.map((p) => p.id) as ProviderId[];

export type FailedPage = {
  url: string;
  category: string;
  reason: FailureReason | null;
  error: string | null;
  ms: number | null;
  /** Points of the overall score this page cost, as a fraction of 1. */
  lost: number;
  /** Other providers that read this page. */
  readBy: ProviderId[];
};
export type SiteFix = {
  host: string;
  category: string;
  pages: number;
  read: number;
  /** Score lost on this site, as a fraction of 1. */
  lost: number;
  /** The part of `lost` on pages that at least one other provider read. */
  recoverable: number;
  reason: FailureReason | null;
  reasonPages: number;
  /** How many of the failed pages each other provider read. */
  others: { id: ProviderId; read: number }[];
  /** Pages read and tested on this site in the baseline sample; null when it was not sampled. */
  before: { read: number; pages: number } | null;
  /** "new": fell by 50 points or more. "ongoing": already missed a quarter of its pages. */
  status: "new" | "ongoing" | null;
  /** Failed pages, the ones another provider read first. */
  failed: FailedPage[];
};
export type FixList = { provider: ProviderId; lost: number; recoverable: number; failedPages: number; pages: number; sites: SiteFix[] };

/**
 * Splits everything a provider lost by site. Categories have equal weight in the score, so a page in
 * a small category costs more. The `lost` values add up to 100% minus the provider's score
 * once its results are complete.
 */
export function fixList(pages: BenchmarkPage[], provider: ProviderId, baseline?: SiteBaseline | null): FixList {
  // A result still being collected is not a failure yet.
  const tested = pages.filter((p) => scored(p.results[provider]) && p.results[provider]!.state === "done");
  const size = new Map<string, number>();
  for (const p of tested) size.set(p.category, (size.get(p.category) ?? 0) + 1);
  const bySite = new Map<string, BenchmarkPage[]>();
  for (const p of tested) {
    const host = hostOf(p.url);
    const group = bySite.get(host);
    if (group) group.push(p);
    else bySite.set(host, [p]);
  }
  const top = <T,>(values: T[]) => {
    const counts = new Map<T, number>();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0];
  };
  const sites = [...bySite].flatMap(([host, group]): SiteFix[] => {
    const failed = group
      .filter((p) => p.results[provider]!.success !== true)
      .map((p): FailedPage => {
        const o = p.results[provider]!;
        return {
          url: p.url,
          category: p.category,
          reason: failureReason({ ...o, elapsedMs: o.ms }),
          error: o.error,
          ms: o.ms ?? null,
          lost: 1 / (size.get(p.category)! * size.size),
          readBy: ids.filter((id) => id !== provider && p.results[id]?.success === true),
        };
      })
      .sort((a, b) => b.readBy.length - a.readBy.length || a.url.localeCompare(b.url));
    if (!failed.length) return [];
    const read = group.length - failed.length;
    const [beforeRead, beforePages] = baseline?.[host]?.[provider] ?? [0, 0];
    const [reason, reasonPages] = top(failed.map((f) => f.reason));
    const sum = (list: FailedPage[]) => list.reduce((s, f) => s + f.lost, 0);
    const comparable = beforePages >= MIN_CHANGED_SITE_PAGES && group.length >= MIN_CHANGED_SITE_PAGES;
    const was = beforeRead / beforePages, now = read / group.length;
    return [{
      host,
      category: top(failed.map((f) => f.category))[0],
      pages: group.length,
      read,
      lost: sum(failed),
      recoverable: sum(failed.filter((f) => f.readBy.length)),
      reason,
      reasonPages,
      others: ids.filter((id) => id !== provider).map((id) => ({ id, read: failed.filter((f) => f.readBy.includes(id)).length })),
      before: beforePages ? { read: beforeRead, pages: beforePages } : null,
      status: !comparable ? null : was - now >= 0.5 ? "new" : was <= 0.75 && now <= 0.75 ? "ongoing" : null,
      failed,
    }];
  }).sort((a, b) => b.lost - a.lost || a.host.localeCompare(b.host));
  return {
    provider,
    lost: sites.reduce((s, x) => s + x.lost, 0),
    recoverable: sites.reduce((s, x) => s + x.recoverable, 0),
    failedPages: sites.reduce((s, x) => s + x.failed.length, 0),
    pages: tested.length,
    sites,
  };
}

/** Every failed page as CSV, for a provider's own debugging. */
export function fixesCsv(list: FixList) {
  const cell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["site", "url", "category", "reason", "error", "ms", "points_lost", "read_by", "site_status"];
  const rows = list.sites.flatMap((s) =>
    s.failed.map((f) => [s.host, f.url, f.category, f.reason, f.error, f.ms, (f.lost * 100).toFixed(4), f.readBy.join(" "), s.status]),
  );
  return [header, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
