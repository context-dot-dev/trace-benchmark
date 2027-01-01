import { createLoader, createParser, parseAsStringLiteral } from "nuqs/server";
import { categories, providers } from "./types";

export const benchmarkQueryParsers = {
  source: parseAsStringLiteral(["all", "wikipedia_daily"]).withDefault("all"),
  category: parseAsStringLiteral([
    "all",
    ...categories.map((category) => category.id),
    "other",
  ]).withDefault("all"),
  run: createParser<string>({
    parse: (value) => value || null,
    serialize: (value) => value,
  }).withDefault("latest"),
  /** The sample to compare with: "previous" or a run id. */
  compare: createParser<string>({
    parse: (value) => value || null,
    serialize: (value) => value,
  }).withDefault("previous"),
  /** The provider shown in provider-level detail; without one, the biggest mover is shown. */
  provider: parseAsStringLiteral(providers.map((provider) => provider.id)),
};

export const loadBenchmarkQuery = createLoader(benchmarkQueryParsers);
