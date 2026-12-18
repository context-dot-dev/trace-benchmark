import assert from "node:assert/strict";
import { classifyResponse } from "../src/lib/benchmark/probe.ts";
import { discoverSource } from "../src/lib/benchmark/discovery.ts";
import { summarize } from "../src/lib/benchmark/report.ts";
import { HARD_PROTOCOL, providers } from "../src/lib/benchmark/types.ts";

// 1. Plain-HTTP classification
assert.equal(classifyResponse(404, "text/html", "<html>Not found</html>"), "dead");
assert.equal(classifyResponse(410, "text/html", "<html>Gone</html>"), "dead");
assert.equal(classifyResponse(403, "text/html", "<html>Forbidden</html>"), "hard");
assert.equal(classifyResponse(401, "text/html", "<html>Unauthorized</html>"), "hard");
assert.equal(classifyResponse(429, "text/html", "<html>Too many requests</html>"), "hard");
assert.equal(classifyResponse(503, "text/html", "<html>Service Unavailable</html>"), "hard");
assert.equal(
  classifyResponse(
    200,
    "text/html",
    `<html><head><title>Just a moment...</title></head><body>${"Enable JavaScript ".repeat(200)}</body></html>`,
  ),
  "hard",
);
assert.equal(
  classifyResponse(200, "text/html", "<html><body><div id='root'></div><script>boot()</script></body></html>"),
  "hard",
);
assert.equal(
  classifyResponse(200, "text/html", `<html><body><article>${"Readable paragraph content. ".repeat(80)}</article></body></html>`),
  "easy",
);
assert.equal(classifyResponse(200, "application/pdf", "%PDF-1.7"), "easy");

// 2. Outbound HN discovery emits item.url with hostname as organization and skips self-links
const hnCandidates = await discoverSource(
  {
    source_id: "hn-links",
    url: "https://hacker-news.firebaseio.com/v0/newstories.json",
    kind: "hn",
    category: "software_docs",
    organization: "Hacker News",
    outbound: true,
    poll_interval_hours: 1,
  },
  {
    read: async (url) => {
      if (url.endsWith("newstories.json")) return JSON.stringify([1, 2, 3]);
      if (url.endsWith("/1.json")) return JSON.stringify({ id: 1, title: "Docs", url: "https://www.example.dev/docs/intro" });
      if (url.endsWith("/2.json")) return JSON.stringify({ id: 2, title: "Ask HN" });
      return JSON.stringify({ id: 3, title: "Self", url: "https://news.ycombinator.com/item?id=99" });
    },
  },
);
assert.equal(hnCandidates.length, 1);
assert.equal(hnCandidates[0].url, "https://www.example.dev/docs/intro");
assert.equal(hnCandidates[0].organization, "example.dev");

// 3. Outbound Bluesky feed discovery emits external embed URIs and skips bsky.app
const bskyCandidates = await discoverSource(
  {
    source_id: "bluesky-verified-news",
    url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?feed=test",
    kind: "bluesky",
    category: "news",
    organization: "Bluesky",
    outbound: true,
    poll_interval_hours: 1,
  },
  {
    read: async () =>
      JSON.stringify({
        feed: [
          { post: { embed: { external: { uri: "https://www.reuters.com/world/story", title: "World story" } } } },
          { post: { embed: { external: { uri: "https://bsky.app/profile/someone/post/1", title: "Self" } } } },
          { post: { record: { text: "No embed" } } },
        ],
      }),
  },
);
assert.equal(bskyCandidates.length, 1);
assert.equal(bskyCandidates[0].url, "https://www.reuters.com/world/story");
assert.equal(bskyCandidates[0].organization, "reuters.com");

// 4. HARD_PROTOCOL (v7) scores over observed categories so missing commerce does not withhold the overall rate
const v7Summary = summarize(
  `${HARD_PROTOCOL}:2026-12-18`,
  "2026-12-18",
  HARD_PROTOCOL,
  providers.flatMap((p) => [
    { provider: p.id, pageId: "p1", category: "news", state: "done", success: true, elapsedMs: 500, error: null },
    { provider: p.id, pageId: "p2", category: "research", state: "done", success: p.id === "context", elapsedMs: 600, error: null },
  ]),
  200,
  new Date("2026-12-18T01:00:00Z"),
);
assert.equal(v7Summary.providers.find((p) => p.id === "context")?.rate, 1);
assert.equal(v7Summary.providers.find((p) => p.id === "exa")?.rate, 0.5);

console.log(JSON.stringify({ passed: true, checks: 4 }));
