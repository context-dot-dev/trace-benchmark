import type { BenchmarkDataset } from "./combined";
import { changesReport, pickBaseline, type ChangeFilters, type ChangesReport } from "./changes";
import { benchmarkDataset } from "./dataset";
import { firstSampleDay } from "./history";
import { categoryName, samplePages } from "./view";

/** Compares the dataset's run with an earlier sample. Null when there is nothing to compare with. */
export async function benchmarkChanges(
  dataset: BenchmarkDataset,
  options: ChangeFilters & { compare?: string },
): Promise<ChangesReport | null> {
  const run = dataset.report.latest;
  const baseline = pickBaseline(dataset.report.history.filter((r) => r.day >= firstSampleDay), run, options.compare);
  if (!run || !baseline) return null;
  const previous = await benchmarkDataset(baseline.id);
  if (previous.report.latest?.id !== baseline.id) return null;
  const filters = { source: options.source, category: options.category };
  const before = samplePages(previous, filters).selected, after = samplePages(dataset, filters).selected;
  // Page records expire; a partial baseline would look like a change.
  const expected = filters.source === "all" && filters.category === "all" ? baseline.pages : 1;
  if (!after.length || before.length < expected * 0.95) return null;
  return changesReport(run, baseline, filters, before, after, categoryName);
}
