import { benchmarkChanges } from "@/lib/benchmark/changes-report";
import { benchmarkDataset } from "@/lib/benchmark/dataset";
import { loadBenchmarkQuery } from "@/lib/benchmark/query";

export const dynamic = "force-dynamic";
/** What changed between a run and an earlier sample: run, compare, source, and category are optional. */
export async function GET(request: Request) {
  try {
    const { run, compare, source, category } = loadBenchmarkQuery(request);
    const dataset = await benchmarkDataset(run === "latest" ? undefined : run);
    const known = (id: string) => dataset.report.history.some((r) => r.id === id);
    if (!dataset.report.latest || (compare !== "previous" && !known(compare)))
      return Response.json({ error: "Sample not found" }, { status: 404 });
    return Response.json(
      { changes: await benchmarkChanges(dataset, { source, category, compare }) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "Results are temporarily unavailable" }, { status: 503 });
  }
}
