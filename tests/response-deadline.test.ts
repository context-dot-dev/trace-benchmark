// A provider that sends part of a body and then stalls must end at the deadline. No database needed:
//   npx tsx tests/response-deadline.test.ts
import assert from "node:assert/strict";
import { responseJson } from "../src/lib/benchmark/providers";

/** A body that ignores the request's abort signal, as a stalled body does on Node 22. */
const body = (parts: string[], end: boolean) =>
  new Response(new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      if (end) controller.close();
    },
  }));
const limit = <T>(work: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Still waiting after the deadline")), 2000); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

assert.deepEqual(await limit(responseJson(body(['{"a":', "1}"], true), AbortSignal.timeout(1000))), { a: 1 });
// Even a stalled body that is already valid JSON is a timeout, never a result.
for (const parts of [["{"], ['{"a":1}'], []])
  await assert.rejects(limit(responseJson(body(parts, false), AbortSignal.timeout(50))), { name: "TimeoutError" });
await assert.rejects(limit(responseJson(body(["{}"], true), AbortSignal.abort(new DOMException("Late", "TimeoutError")))), { name: "TimeoutError" });
console.log(JSON.stringify({ ok: true, checks: ["Stalled bodies end at the deadline, and complete bodies still parse"] }, null, 2));
