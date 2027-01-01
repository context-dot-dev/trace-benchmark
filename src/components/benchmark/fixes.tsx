"use client";

// One provider's lost points by site, with the failing pages to debug.
import { ChevronRight, Download } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ProviderId } from "@/lib/benchmark/analysis";
import type { ChangesReport } from "@/lib/benchmark/changes";
import type { BenchmarkPage } from "@/lib/benchmark/combined";
import { fixesCsv, fixList, type SiteFix } from "@/lib/benchmark/fixes";
import { failureReasons } from "@/lib/benchmark/outcomes";
import { categoryName, providerName } from "@/lib/benchmark/view";
import { cn } from "@/lib/utils";
import { Swatch, integer, seconds } from "./charts";

const ROWS = 10;
const URLS = 5;
const points = (v: number, digits = 1) => (v * 100).toFixed(digits);
const reasonName = (id: SiteFix["reason"]) => failureReasons.find((r) => r.id === id)?.name ?? "Unresolved";
const path = (url: string) => {
  const u = new URL(url);
  return u.pathname + u.search;
};

function SiteRow({ site, max, baselineDay }: { site: SiteFix; max: number; baselineDay?: string }) {
  const width = (v: number) => `${(v / max) * 100}%`;
  return (
    <li>
      <details className="bench-fix">
        <summary>
          <ChevronRight aria-hidden="true" className="bench-fix-chevron" strokeWidth={1.5} />
          <span className="bench-site-host">
            {site.host}
            <small>{categoryName(site.category)}</small>
          </span>
          <span className="bench-fix-bar" aria-hidden="true">
            {site.recoverable > 0 && <i style={{ width: width(site.recoverable) }} />}
            {site.lost - site.recoverable > 1e-9 && <i className="is-none" style={{ width: width(site.lost - site.recoverable) }} />}
          </span>
          <span className="bench-fix-points">
            <strong>−{points(site.lost, 2)}</strong>
            <small>{integer(site.pages - site.read)} of {integer(site.pages)} missed</small>
          </span>
          <span className="bench-fix-status">
            {site.status && <span className={cn("bench-chip", site.status === "new" && "is-called")}>{site.status === "new" ? "New" : "Ongoing"}</span>}
          </span>
        </summary>
        <div className="bench-fix-body">
          <dl>
            <div>
              <dt>Main failure</dt>
              <dd>{reasonName(site.reason)}, {integer(site.reasonPages)} of {integer(site.failed.length)} pages</dd>
            </div>
            <div>
              <dt>Same pages, other providers</dt>
              <dd>
                {site.others.map((o) => (
                  <span key={o.id} className="bench-fix-other">
                    <Swatch id={o.id} /> {providerName(o.id)} read {integer(o.read)}
                  </span>
                ))}
              </dd>
            </div>
            {baselineDay && (
              <div>
                <dt>On {baselineDay}</dt>
                <dd>{site.before ? `Read ${integer(site.before.read)} of ${integer(site.before.pages)}` : "Not in that sample"}</dd>
              </div>
            )}
          </dl>
          <ul aria-label={`Failed pages on ${site.host}`}>
            {site.failed.slice(0, URLS).map((f) => (
              <li key={f.url}>
                <a href={f.url} target="_blank" rel="noreferrer nofollow" title={f.url}>{path(f.url)}</a>
                <small>{[f.error ?? reasonName(f.reason), f.ms != null && seconds(f.ms)].filter(Boolean).join(", ")}</small>
              </li>
            ))}
          </ul>
          {site.failed.length > URLS && <p>{integer(site.failed.length - URLS)} more in the CSV.</p>}
        </div>
      </details>
    </li>
  );
}

export function FixDetail({ pages, provider, changes, day }: { pages: BenchmarkPage[]; provider: ProviderId; changes: ChangesReport | null; day?: string }) {
  const [all, setAll] = useState(false);
  const list = useMemo(() => fixList(pages, provider, changes?.siteBaseline), [pages, provider, changes]);
  const name = providerName(provider);
  if (!list.pages) return <p className="bench-notice">{name} has no scored pages in this selection yet.</p>;
  if (!list.sites.length) return <p className="bench-notice">{name} read every page in this selection.</p>;
  const max = list.sites[0].lost;
  const top = list.sites.slice(0, ROWS);
  const baselineDay = changes
    ? new Date(changes.baseline.day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
    : undefined;
  function download() {
    const href = URL.createObjectURL(new Blob([fixesCsv(list)], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href, download: `trace-${provider}-failures-${day ?? "sample"}.csv` }).click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return (
    <div className="bench-fixes">
      <div className="bench-fix-summary">
        <div>
          <strong>{points(list.lost)}</strong>
          <span>points lost, on {integer(list.failedPages)} pages</span>
        </div>
        <div>
          <strong><i aria-hidden="true" />{points(list.recoverable)}</strong>
          <span>on pages another provider read</span>
        </div>
        <div>
          <strong><i aria-hidden="true" className="is-none" />{points(list.lost - list.recoverable)}</strong>
          <span>on pages nobody else read</span>
        </div>
        <div>
          <strong>{points(top.reduce((s, x) => s + x.lost, 0))}</strong>
          <span>from the {top.length === 1 ? "top site" : `top ${top.length} sites`}</span>
        </div>
      </div>
      <ol className="bench-fix-list" aria-label={`Sites that cost ${name} the most points`}>
        {(all ? list.sites : top).map((site) => <SiteRow key={site.host} site={site} max={max} baselineDay={baselineDay} />)}
      </ol>
      <div className="bench-fix-actions">
        {list.sites.length > ROWS && (
          <Button variant="outline" size="sm" className="max-sm:min-h-11" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? `Show the top ${ROWS}` : `Show all ${integer(list.sites.length)} sites`}
          </Button>
        )}
        <Button variant="outline" size="sm" className="max-sm:min-h-11" onClick={download}>
          <Download aria-hidden="true" strokeWidth={1.5} /> Failed pages as CSV
        </Button>
      </div>
      <p className="bench-note">
        Open a site for its failing pages. Categories count equally, so a page in a small category costs more. “New” means the
        site fell by 50 points or more since the sample compared above; “ongoing” means at least a quarter of its pages were missed in both. Both need five pages in each sample.
      </p>
    </div>
  );
}
