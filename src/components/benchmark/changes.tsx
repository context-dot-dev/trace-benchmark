"use client";

// What changed since an earlier sample, and one provider followed across samples.
import type { CSSProperties, ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ProviderId } from "@/lib/benchmark/analysis";
import { signedPoints, type ChangesReport, type ProviderChange, type Shift, type TimelinePoint } from "@/lib/benchmark/changes";
import { benchmarkCategories } from "@/lib/benchmark/combined";
import { percent } from "@/lib/benchmark/format";
import { failureReasons } from "@/lib/benchmark/outcomes";
import { providers } from "@/lib/benchmark/types";
import { categoryName, providerName } from "@/lib/benchmark/view";
import { Name, Table, integer, seconds } from "./charts";

const shortDate = (day: string) =>
  new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** A signed change in points. Only changes beyond noise get a color. */
function Delta({ shift, interval = false }: { shift: Shift | null | undefined; interval?: boolean }) {
  if (!shift) return <>—</>;
  return (
    <span className="bench-delta" data-direction={shift.direction}>
      {signedPoints(shift.delta)}
      {interval && <small> ±{(shift.ci * 100).toFixed(1)}</small>}
    </span>
  );
}
/** The new value with the old one under it. */
function Was({ before, after }: { before: string; after: string }) {
  return (
    <span className="bench-site-cell">
      <span className="is-best">{after}</span>
      <small>was {before}</small>
    </span>
  );
}

export function ChangeFindings({ changes }: { changes: ChangesReport }) {
  return (
    <div className="bench-findings">
      <ol>
        {changes.findings.map((f) => (
          <li key={f.lead}>
            <span>
              <strong>{f.lead}</strong> {f.detail}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const verdicts: Record<ProviderChange["cause"], (c: ProviderChange) => string> = {
  provider: (c) => (c.score.direction === "up" ? "Improved" : "Declined"),
  sample: () => "Moved with the field",
  flat: () => "No clear change",
};
export function ChangeTable({ changes, order }: { changes: ChangesReport; order: ProviderId[] }) {
  const { comparison } = changes;
  return (
    <Table
      className="bench-pairs-table bench-change-table"
      label={`Changes since ${changes.baseline.day}`}
      headers={["Provider", "Verdict", "Score", "Change", "vs. others", "Timeouts", "Median time", "p95 time"]}
      rows={order.map((id) => {
        const c = comparison.providers.find((p) => p.id === id);
        if (!c) return { id, cells: [<Name key={id} id={id} />, "Results pending", "—", "—", "—", "—", "—", "—"] };
        return {
          id,
          cells: [
            <Name key={id} id={id} />,
            <span key="v" className={cn("bench-chip", c.cause === "provider" && "is-called")}>{verdicts[c.cause](c)}</span>,
            <Was key="s" before={percent(c.score.before)} after={percent(c.score.after)} />,
            <Delta key="d" shift={c.score} interval />,
            // One provider's big move shifts everyone else's lead, so this is colored only for a provider that moved itself.
            <Delta key="f" shift={c.field && c.cause === "flat" ? { ...c.field, direction: "flat" } : c.field} interval />,
            <Was key="t" before={percent(c.timeouts.before)} after={percent(c.timeouts.after)} />,
            <Was key="m" before={seconds(c.latency.before.p50)} after={seconds(c.latency.after.p50)} />,
            <Was key="p" before={seconds(c.latency.before.p95)} after={seconds(c.latency.after.p95)} />,
          ],
        };
      })}
    />
  );
}

export function CategoryChangeTable({ changes, order }: { changes: ChangesReport; order: ProviderId[] }) {
  return (
    <Table
      className="bench-pairs-table bench-change-table"
      label={`Change by category since ${changes.baseline.day}, in points`}
      headers={["Category", ...order.map(providerName)]}
      rows={changes.comparison.categories.map((c) => ({
        id: c.id,
        cells: [
          categoryName(c.id),
          ...order.map((id) => {
            const shift = c.providers[id];
            return (
              <span key={id} title={shift ? `${percent(shift.before)} to ${percent(shift.after)}` : undefined}>
                <Delta shift={shift} />
              </span>
            );
          }),
        ],
      }))}
    />
  );
}

/** Each provider's score change as a dot on its 95% interval. Solid means the change is called. */
export function ChangePlot({ changes, order }: { changes: ChangesReport; order: ProviderId[] }) {
  const rows = order.map((id) => ({ id, c: changes.comparison.providers.find((p) => p.id === id) }));
  const reach = Math.max(0.05, ...rows.map(({ c }) => (c ? Math.abs(c.score.delta) + c.score.ci : 0)));
  const step = reach <= 0.1 ? 0.05 : reach <= 0.3 ? 0.1 : 0.25;
  const max = Math.ceil(reach / step) * step;
  const x = (v: number) => `${((v + max) / (2 * max)) * 100}%`;
  const ticks = Array.from({ length: Math.round((2 * max) / step) + 1 }, (_, i) => Math.round((i * step - max) * 100) / 100);
  return (
    <div className="bench-change-plot" role="table" aria-label={`Score change since ${changes.baseline.day}, in points`}>
      {rows.map(({ id, c }) => {
        const called = c != null && c.score.direction !== "flat";
        return (
          <div role="row" className="bench-change-row" key={id}>
            <span role="rowheader"><Name id={id} /></span>
            <span
              role="cell"
              className="bench-change-track"
              style={{ color: providers.find((p) => p.id === id)?.color }}
              title={c ? `${providerName(id)}: ${signedPoints(c.score.delta)} points, 95% interval ${signedPoints(c.score.delta - c.score.ci)} to ${signedPoints(c.score.delta + c.score.ci)}` : undefined}
            >
              {ticks.map((t) => <i key={t} className={cn("is-grid", t === 0 && "is-zero")} style={{ left: x(t) }} />)}
              {c && (
                <>
                  <i className="is-range" style={{ left: x(c.score.delta - c.score.ci), width: `${(c.score.ci / max) * 100}%` }} />
                  <i className={cn("is-dot", called && "is-called")} style={{ left: x(c.score.delta) }} />
                </>
              )}
              <span className="sr-only">{c ? `95% interval plus or minus ${(c.score.ci * 100).toFixed(1)}` : "Results pending"}</span>
            </span>
            <span role="cell" className="bench-change-value">
              <strong>{c ? signedPoints(c.score.delta) : "—"}</strong>
              <small>{c ? `${percent(c.score.before)} → ${percent(c.score.after)}` : "Results pending"}</small>
            </span>
            <span role="cell" className="bench-change-verdict">
              {c && <span className={cn("bench-chip", c.cause === "provider" && "is-called")}>{verdicts[c.cause](c)}</span>}
            </span>
          </div>
        );
      })}
      <div className="bench-change-row is-axis" aria-hidden="true">
        <span />
        <span className="bench-change-track">
          {ticks.map((t) => <span key={t} style={{ left: x(t) }}>{t === 0 ? "0" : `${t > 0 ? "+" : "−"}${Math.abs(Math.round(t * 100))}`}</span>)}
        </span>
      </div>
    </div>
  );
}

/** Shade for a called change: blue for gains, red for losses, deeper for larger, full at 25 points. */
const shade = (shift: Shift) =>
  shift.direction === "flat"
    ? undefined
    : `color-mix(in srgb, var(${shift.direction === "up" ? "--ds-color-brand" : "--ds-color-status-danger"}) ${Math.round(14 + Math.min(1, Math.abs(shift.delta) / 0.25) * 34)}%, transparent)`;
/** Category by provider grid. Only changes beyond noise are shaded, so quiet weeks look quiet. */
export function CategoryChangeGrid({ changes, order }: { changes: ChangesReport; order: ProviderId[] }) {
  return (
    <div className="bench-heat" role="table" aria-label={`Change by category since ${changes.baseline.day}, in points`}>
      <div role="row" className="bench-heat-row is-head" style={{ "--heat-columns": order.length } as CSSProperties}>
        <span role="columnheader">Category</span>
        {order.map((id) => <span role="columnheader" key={id}>{providerName(id)}</span>)}
      </div>
      {changes.comparison.categories.map((c) => (
        <div role="row" className="bench-heat-row" key={c.id} style={{ "--heat-columns": order.length } as CSSProperties}>
          <span role="rowheader">{categoryName(c.id)}</span>
          {order.map((id) => {
            const shift = c.providers[id];
            return (
              <span
                role="cell"
                key={id}
                className={cn("bench-heat-cell", shift && shift.direction !== "flat" && "is-called")}
                style={shift ? { backgroundColor: shade(shift) } : undefined}
                title={shift ? `${providerName(id)}, ${categoryName(c.id)}: ${percent(shift.before)} to ${percent(shift.after)}` : undefined}
              >
                {shift ? signedPoints(shift.delta) : "—"}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Tabs that pick the provider for a detail view; the choice lives in the URL. */
export function ProviderTabs({
  value,
  onChange,
  label,
  children,
}: {
  value: ProviderId;
  onChange: (id: ProviderId) => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as ProviderId)} className="bench-tabs">
      <TabsList variant="segmented" aria-label={label} className="max-w-full overflow-x-auto">
        {providers.map((p) => (
          <TabsTrigger key={p.id} value={p.id}>
            {p.name}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={value}>{children}</TabsContent>
    </Tabs>
  );
}

const SITE_ROWS = 10;
export function ProviderChangeDetail({ changes, provider }: { changes: ChangesReport; provider: ProviderId }) {
  const c = changes.comparison.providers.find((p) => p.id === provider);
  if (!c) return <p className="bench-notice">{providerName(provider)} still has pending results, so it cannot be compared yet.</p>;
  const before = shortDate(changes.baseline.day), after = shortDate(changes.run.day);
  return (
    <div className="bench-change-detail">
      <p className="bench-note">
        Of the {signedPoints(c.score.delta)}-point change, {signedPoints(c.sameSites)} comes from sites in both samples and{" "}
        {signedPoints(c.mix)} from sites that entered, left, or changed their share of the sample.
      </p>
      <Table
        className="bench-pairs-table bench-change-table"
        label={`${providerName(provider)} failures by reason, before and after`}
        headers={["Failure reason", before, after, "Change"]}
        rows={c.reasons.map((r) => ({
          id: r.id,
          cells: [
            failureReasons.find((x) => x.id === r.id)?.name,
            `${integer(r.before)} (${percent(r.beforeTotal ? r.before / r.beforeTotal : null)})`,
            `${integer(r.after)} (${percent(r.afterTotal ? r.after / r.afterTotal : null)})`,
            `${signedPoints(r.delta)} pts`,
          ],
        }))}
      />
      {c.sites.length > 0 ? (
        <Table
          className="bench-pairs-table bench-change-table"
          label={`Sites that moved ${providerName(provider)}'s score most`}
          headers={["Site", `Read ${before}`, `Read ${after}`, "Effect on score", "Main failure now"]}
          rows={c.sites.slice(0, SITE_ROWS).map((s) => ({
            id: s.host,
            cells: [
              s.host,
              `${integer(s.beforeRead)} of ${integer(s.beforePages)}`,
              `${integer(s.afterRead)} of ${integer(s.afterPages)}`,
              `${s.impact > 0 ? "+" : "−"}${Math.abs(s.impact * 100).toFixed(2)} pts`,
              failureReasons.find((r) => r.id === s.reason)?.name ?? "None",
            ],
          }))}
        />
      ) : (
        <p className="bench-note">No site with at least five pages in both samples changed for {providerName(provider)}.</p>
      )}
    </div>
  );
}

/** One provider's scores and timings, a column per sample, with the change from the sample before. */
export function TimelineTable({ points, provider }: { points: TimelinePoint[]; provider: ProviderId }) {
  if (points.length < 2) return <p className="bench-notice">At least two completed samples are needed to show a history.</p>;
  const found = new Set(points.flatMap((p) => Object.keys(p.categories)));
  const categories = benchmarkCategories.map((c) => c.id).filter((id) => found.has(id));
  const rate = (read: (p: TimelinePoint) => number | null | undefined) =>
    points.map((p, i) => {
      const value = read(p), previous = i ? read(points[i - 1]) : null;
      return (
        <span key={p.run.id} className="bench-site-cell">
          {percent(value)}
          <small>{value != null && previous != null ? signedPoints(value - previous) : "\u00a0"}</small>
        </span>
      );
    });
  const hasTimings = points.some((p) => p.p50 != null);
  return (
    <Table
      className="bench-pairs-table bench-change-table"
      label={`${providerName(provider)} across samples`}
      headers={["Measure", ...points.map((p) => shortDate(p.run.day))]}
      rows={[
        { id: "score", cells: ["Score", ...rate((p) => p.rate)] },
        { id: "field", cells: ["Lead over the other providers' average", ...points.map((p) => signedPoints(p.field))] },
        ...(hasTimings
          ? [
              { id: "p50", cells: ["Median time", ...points.map((p) => seconds(p.p50))] },
              { id: "p95", cells: ["p95 time", ...points.map((p) => seconds(p.p95))] },
            ]
          : []),
        ...categories.map((id) => ({ id, cells: [categoryName(id), ...rate((p) => p.categories[id])] })),
      ]}
    />
  );
}
