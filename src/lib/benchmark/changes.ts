// What changed between two samples. Every sample uses different pages, so the paired tests used
// inside one sample do not apply here. These functions compare two independent samples and try to
// separate a provider that changed from a sample that was simply harder.
import { failures, latency, scored, type Finding, type ProviderId, list, phrase } from "./analysis";
import type { BenchmarkPage, PageOutcome } from "./combined";
import { failureReason, failureReasons, hostOf, type FailureReason } from "./outcomes";
import { providers, type RunSummary } from "./types";

const ids = providers.map((p) => p.id) as ProviderId[];
const Z95 = 1.96;
/** The category table tests up to 36 cells at once, so each cell needs 99% rather than 95%. */
const Z99 = 2.576;

export type Direction = "up" | "down" | "flat";
/** A difference between two samples, as fractions. `ci` is the half-width of its interval. */
export type Shift = { before: number; after: number; delta: number; ci: number; direction: Direction };

type Estimate = { mean: number; variance: number; n: number };
/**
 * Mean of a per-page value and its variance. Pages from one site pass or fail together, so the
 * variance treats each site as one cluster, and never drops below the independent-pages variance.
 */
function estimate(pages: BenchmarkPage[], value: (page: BenchmarkPage) => number | null): Estimate | null {
  const sites = new Map<string, number[]>();
  let n = 0, sum = 0;
  for (const page of pages) {
    const v = value(page);
    if (v == null) continue;
    n++;
    sum += v;
    const host = hostOf(page.url);
    const values = sites.get(host);
    if (values) values.push(v);
    else sites.set(host, [v]);
  }
  if (!n) return null;
  const mean = sum / n;
  let clustered = 0, independent = 0;
  for (const values of sites.values()) {
    const residual = values.reduce((s, v) => s + v - mean, 0);
    clustered += residual * residual;
    independent += values.reduce((s, v) => s + (v - mean) ** 2, 0);
  }
  const g = sites.size;
  return { mean, variance: Math.max((g > 1 ? g / (g - 1) : 1) * clustered, independent) / (n * n), n };
}
/** Averages categories with equal weight, as the score does. Null when any category is empty. */
function weighted(pages: Map<string, BenchmarkPage[]>, categoryIds: string[], value: (page: BenchmarkPage) => number | null): Estimate | null {
  const parts = categoryIds.map((id) => estimate(pages.get(id) ?? [], value));
  if (!parts.length || parts.some((p) => !p)) return null;
  const k = parts.length;
  return {
    mean: parts.reduce((s, p) => s + p!.mean, 0) / k,
    variance: parts.reduce((s, p) => s + p!.variance, 0) / (k * k),
    n: parts.reduce((s, p) => s + p!.n, 0),
  };
}
function shift(before: Estimate | null, after: Estimate | null, z = Z95): Shift | null {
  if (!before || !after) return null;
  const delta = after.mean - before.mean;
  const ci = z * Math.sqrt(before.variance + after.variance);
  return { before: before.mean, after: after.mean, delta, ci, direction: Math.abs(delta) > ci ? (delta > 0 ? "up" : "down") : "flat" };
}

/** The scored value of one result: account-limit rejections are left out, as in the score. */
const success = (o: PageOutcome | undefined) => (scored(o) ? (o.success === true ? 1 : 0) : null);

export type SiteChange = {
  host: string;
  beforePages: number;
  beforeRead: number;
  afterPages: number;
  afterRead: number;
  /** How far this site moved the overall score, as a fraction of 1. */
  impact: number;
  /** The most common failure on this site in the newer sample. */
  reason: FailureReason | null;
};
export type ReasonChange = { id: FailureReason; before: number; beforeTotal: number; after: number; afterTotal: number; delta: number };
export type ProviderChange = {
  id: ProviderId;
  score: Shift;
  /** Change relative to the average of the other providers on the same pages. */
  field: Shift | null;
  /**
   * "provider": it moved, and moved against the other providers. "sample": it moved about as much
   * as they did, so the sample is the likelier cause. "flat": no change beyond noise.
   */
  cause: "provider" | "sample" | "flat";
  /** Part of the change that comes from sites present in both samples. */
  sameSites: number;
  /** The rest: sites that entered, left, or changed their share of the sample. */
  mix: number;
  latency: { before: { p50: number | null; p95: number | null }; after: { p50: number | null; p95: number | null } };
  timeouts: { before: number | null; after: number | null };
  reasons: ReasonChange[];
  sites: SiteChange[];
};
export type CategoryChange = { id: string; providers: Partial<Record<ProviderId, Shift | null>> };
export type Comparison = {
  providers: ProviderChange[];
  /** Providers with pending results in either sample; they have no comparison yet. */
  incomplete: ProviderId[];
  categories: CategoryChange[];
  /** Categories found in only one of the samples, which the comparison leaves out. */
  skippedCategories: string[];
  sharedSites: number;
};

function byCategory(pages: BenchmarkPage[]) {
  const groups = new Map<string, BenchmarkPage[]>();
  for (const page of pages) {
    const group = groups.get(page.category);
    if (group) group.push(page);
    else groups.set(page.category, [page]);
  }
  return groups;
}

/** Splits a score change by site: each shared site contributes its own rate change at its average share. */
function siteChanges(id: ProviderId, before: Map<string, BenchmarkPage[]>, after: Map<string, BenchmarkPage[]>, categoryIds: string[]) {
  type Tally = { n: number; read: number; reasons: Map<FailureReason, number> };
  const tally = (pages: BenchmarkPage[]) => {
    const sites = new Map<string, Tally>();
    let total = 0;
    for (const page of pages) {
      const o = page.results[id];
      const v = success(o);
      if (v == null) continue;
      total++;
      const host = hostOf(page.url);
      const t = sites.get(host) ?? { n: 0, read: 0, reasons: new Map() };
      t.n++;
      t.read += v;
      const reason = failureReason({ ...o!, elapsedMs: o!.ms });
      if (reason) t.reasons.set(reason, (t.reasons.get(reason) ?? 0) + 1);
      sites.set(host, t);
    }
    return { sites, total };
  };
  const sites = new Map<string, SiteChange & { reasons: Map<FailureReason, number> }>();
  let same = 0;
  for (const category of categoryIds) {
    const a = tally(before.get(category) ?? []), b = tally(after.get(category) ?? []);
    for (const [host, x] of a.sites) {
      const y = b.sites.get(host);
      if (!y) continue;
      const share = (x.n / a.total + y.n / b.total) / 2;
      const impact = (share * (y.read / y.n - x.read / x.n)) / categoryIds.length;
      same += impact;
      const s = sites.get(host) ?? { host, beforePages: 0, beforeRead: 0, afterPages: 0, afterRead: 0, impact: 0, reason: null, reasons: new Map() };
      s.beforePages += x.n;
      s.beforeRead += x.read;
      s.afterPages += y.n;
      s.afterRead += y.read;
      s.impact += impact;
      for (const [reason, count] of y.reasons) s.reasons.set(reason, (s.reasons.get(reason) ?? 0) + count);
      sites.set(host, s);
    }
  }
  const rows = [...sites.values()].map(({ reasons, ...site }): SiteChange => ({
    ...site,
    reason: [...reasons].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null,
  }));
  return { same, rows: rows.sort((x, y) => Math.abs(y.impact) - Math.abs(x.impact) || x.host.localeCompare(y.host)) };
}

export function compareSamples(before: BenchmarkPage[], after: BenchmarkPage[]): Comparison {
  const a = byCategory(before), b = byCategory(after);
  const all = [...new Set([...a.keys(), ...b.keys()])];
  const shared = all.filter((id) => a.has(id) && b.has(id));
  const keep = (pages: BenchmarkPage[]) => pages.filter((p) => shared.includes(p.category));
  const from = keep(before), to = keep(after);
  const finished = (pages: BenchmarkPage[], id: ProviderId) => pages.length > 0 && pages.every((p) => p.results[id]?.state === "done");
  const ready = ids.filter((id) => finished(from, id) && finished(to, id));
  const latBefore = latency(from), latAfter = latency(to);
  const failBefore = failures(from), failAfter = failures(to);

  const changes = ready.flatMap((id): ProviderChange[] => {
    const own = (p: BenchmarkPage) => success(p.results[id]);
    const score = shift(weighted(a, shared, own), weighted(b, shared, own));
    if (!score) return [];
    const others = ready.filter((o) => o !== id);
    // Subtracting the other providers page by page removes the difficulty they all share.
    const relative = (p: BenchmarkPage) => {
      const mine = own(p);
      const theirs = others.map((o) => success(p.results[o])).filter((v): v is 0 | 1 => v != null);
      return mine == null || !theirs.length ? null : mine - theirs.reduce<number>((s, v) => s + v, 0) / theirs.length;
    };
    const field = shift(weighted(a, shared, relative), weighted(b, shared, relative));
    const split = siteChanges(id, a, b, shared);
    const lb = latBefore.find((l) => l.id === id)!, la = latAfter.find((l) => l.id === id)!;
    const fb = failBefore.find((f) => f.id === id)!, fa = failAfter.find((f) => f.id === id)!;
    return [{
      id,
      score,
      field,
      cause: score.direction === "flat" ? "flat" : !field || field.direction === score.direction ? "provider" : "sample",
      sameSites: split.same,
      mix: score.delta - split.same,
      latency: { before: { p50: lb.p50, p95: lb.p95 }, after: { p50: la.p50, p95: la.p95 } },
      timeouts: { before: lb.timeoutRate, after: la.timeoutRate },
      reasons: failureReasons
        .map((r) => ({
          id: r.id,
          before: fb.reasons[r.id],
          beforeTotal: fb.total,
          after: fa.reasons[r.id],
          afterTotal: fa.total,
          delta: (fa.total ? fa.reasons[r.id] / fa.total : 0) - (fb.total ? fb.reasons[r.id] / fb.total : 0),
        }))
        .filter((r) => r.before || r.after),
      sites: split.rows,
    }];
  });

  const hosts = new Set(from.map((p) => hostOf(p.url)));
  return {
    providers: changes,
    incomplete: ids.filter((id) => !ready.includes(id)),
    categories: shared.map((id) => ({
      id,
      providers: Object.fromEntries(
        ready.map((provider) => {
          const own = (p: BenchmarkPage) => success(p.results[provider]);
          return [provider, shift(estimate(a.get(id)!, own), estimate(b.get(id)!, own), Z99)];
        }),
      ),
    })),
    skippedCategories: all.filter((id) => !shared.includes(id)),
    sharedSites: new Set(to.map((p) => hostOf(p.url)).filter((h) => hosts.has(h))).size,
  };
}

/** Earlier completed samples scored under the same rule, newest first. */
export function baselines(history: RunSummary[], run: RunSummary | null | undefined) {
  if (!run) return [];
  return history
    .filter((r) => r.day < run.day && r.protocol === run.protocol && r.status === "completed" && r.pages > 0)
    .sort((x, y) => y.day.localeCompare(x.day));
}
/** The requested baseline when it can be compared with this run, otherwise the sample before it. */
export function pickBaseline(history: RunSummary[], run: RunSummary | null | undefined, requested?: string | null) {
  const options = baselines(history, run);
  return options.find((r) => r.id === requested) ?? options[0] ?? null;
}

/** Sites worth naming: enough pages in both samples and a real change in the rate. */
export const MIN_CHANGED_SITE_PAGES = 5;
export function notableSites(change: ProviderChange) {
  return change.sites.filter(
    (s) => s.impact !== 0 && s.beforePages >= MIN_CHANGED_SITE_PAGES && s.afterPages >= MIN_CHANGED_SITE_PAGES,
  );
}
/**
 * Sites that fell by 50 points or more to a quarter read or less. Losing one site entirely can hide
 * behind a steady overall score, so these are reported even when the score did not change.
 */
export function brokenSites(change: ProviderChange) {
  return notableSites(change).filter((s) => {
    const before = s.beforeRead / s.beforePages, after = s.afterRead / s.afterPages;
    return after <= 0.25 && before - after >= 0.5;
  });
}

const name = (id: string) => providers.find((p) => p.id === id)?.name ?? id;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const pts = (v: number) => Math.abs(v * 100).toFixed(1);
export const signedPoints = (v: number | null | undefined) => {
  if (v == null) return "—";
  const text = Math.abs(v * 100).toFixed(1);
  return text === "0.0" ? "0.0" : `${v > 0 ? "+" : "−"}${text}`;
};

/** Plain-language summary of a comparison, biggest real change first. */
export function changeFindings(c: Comparison, categoryName: (id: string) => string): Finding[] {
  const out: Finding[] = [];
  const moved = c.providers.filter((p) => p.cause !== "flat").sort((x, y) => Math.abs(y.score.delta) - Math.abs(x.score.delta));
  for (const p of moved) {
    const down = p.score.direction === "down";
    const sign = down ? 1 : -1;
    const details: string[] = [];
    const reason = [...p.reasons].sort((x, y) => sign * (y.delta - x.delta))[0];
    if (reason && sign * reason.delta > 0) {
      const label = failureReasons.find((r) => r.id === reason.id)!.name.toLowerCase().replace(/^http/, "HTTP");
      details.push(`The largest shift was in “${label}” failures: ${pct(reason.before / reason.beforeTotal)} to ${pct(reason.after / reason.afterTotal)} of pages.`);
    }
    const cats = c.categories
      .filter((x) => x.providers[p.id]?.direction === p.score.direction)
      .sort((x, y) => sign * (x.providers[p.id]!.delta - y.providers[p.id]!.delta))
      .slice(0, 3);
    if (cats.length)
      details.push(`Clearest category ${down ? "drops" : "gains"}: ${list(cats.map((x) => `${phrase(categoryName(x.id))} (${signedPoints(x.providers[p.id]!.delta)})`))}.`);
    if (p.cause === "sample") details.push("Other providers moved the same way, so a different mix of pages is the likelier cause.");
    else if (p.field) details.push(`Against the other providers on the same pages it ${p.field.delta < 0 ? "lost" : "gained"} ${pts(p.field.delta)} points.`);
    out.push({ lead: `${name(p.id)} ${down ? "fell" : "rose"} ${pts(p.score.delta)} points to ${pct(p.score.after)}.`, detail: details.join(" ") });
  }
  const flat = c.providers.filter((p) => p.cause === "flat");
  if (flat.length)
    out.push({
      lead: `No clear change for ${list(flat.map((p) => name(p.id)))}.`,
      detail: `${flat.length === 1 ? "Its difference is" : "Their differences are"} within what a new set of pages can produce.`,
    });
  for (const p of c.providers) {
    const broken = brokenSites(p);
    if (!broken.length) continue;
    out.push({
      lead: `${name(p.id)} now misses most pages on ${list([...broken.slice(0, 3).map((s) => s.host), ...(broken.length > 3 ? [`${broken.length - 3} more`] : [])])}.`,
      detail: `${broken.slice(0, 3).map((s) => `${broken.length > 1 ? `${s.host}: ` : ""}${s.beforeRead} of ${s.beforePages} pages read before, ${s.afterRead} of ${s.afterPages} now`).join("; ")}.`,
    });
  }
  return out;
}

export type TimelinePoint = { run: RunSummary; rate: number | null; field: number | null; p50: number | null; p95: number | null; categories: Record<string, number | null> };
/** One provider across samples scored under the same rule, oldest first, from saved run summaries. */
export function timeline(history: RunSummary[], provider: ProviderId, protocol: string, limit = 8): TimelinePoint[] {
  return history
    .filter((r) => r.status === "completed" && r.protocol === protocol && r.pages > 0)
    .sort((x, y) => x.day.localeCompare(y.day))
    .slice(-limit)
    .flatMap((run) => {
      const own = run.providers.find((p) => p.id === provider);
      if (!own) return [];
      const others = run.providers.filter((p) => p.id !== provider && p.rate != null).map((p) => p.rate!);
      return [{
        run,
        rate: own.rate,
        field: own.rate != null && others.length ? own.rate - others.reduce((s, v) => s + v, 0) / others.length : null,
        p50: own.p50,
        p95: own.p95,
        categories: Object.fromEntries(Object.entries(own.categories).map(([id, g]) => [id, g.total ? g.useful / g.total : null])),
      }];
    });
}

/** Pages read and tested per site and provider in the baseline sample. */
export type SiteBaseline = Record<string, Partial<Record<ProviderId, [read: number, pages: number]>>>;
function siteBaseline(before: BenchmarkPage[], after: BenchmarkPage[]): SiteBaseline {
  const current = new Set(after.map((p) => hostOf(p.url)));
  const out: SiteBaseline = {};
  for (const page of before) {
    const host = hostOf(page.url);
    if (!current.has(host)) continue;
    for (const id of ids) {
      const v = success(page.results[id]);
      if (v == null) continue;
      const tally = ((out[host] ??= {})[id] ??= [0, 0]);
      tally[0] += v;
      tally[1]++;
    }
  }
  return out;
}

export type ChangeFilters = { source: string; category: string };
export type ChangesReport = {
  run: { id: string; day: string };
  baseline: { id: string; day: string };
  filters: ChangeFilters;
  findings: Finding[];
  /** Each provider lists its sites with the most impact, at most SITE_LIMIT. */
  comparison: Comparison;
  /** Sites in both samples, as they were read in the baseline. */
  siteBaseline: SiteBaseline;
};
const SITE_LIMIT = 20;
/** Builds the published comparison: findings use every site, and the payload keeps the largest. */
export function changesReport(
  run: RunSummary,
  baseline: RunSummary,
  filters: ChangeFilters,
  before: BenchmarkPage[],
  after: BenchmarkPage[],
  categoryName: (id: string) => string,
): ChangesReport {
  const comparison = compareSamples(before, after);
  return {
    run: { id: run.id, day: run.day },
    baseline: { id: baseline.id, day: baseline.day },
    filters,
    findings: changeFindings(comparison, categoryName),
    siteBaseline: siteBaseline(before, after),
    comparison: {
      ...comparison,
      providers: comparison.providers.map((p) => ({ ...p, sites: notableSites(p).slice(0, SITE_LIMIT) })),
    },
  };
}
