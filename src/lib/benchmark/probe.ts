import { fetch as publicFetch } from "undici";
import { canonical, publicDispatcher } from "./discovery";

// Stateless neutral difficulty gate: one plain HTTP GET (no JS, browser, proxy, cookies,
// or retries) decides whether a candidate needs real scraping. Never inspects provider data.
//
// easy  2xx static HTML with >= 1,500 readable chars (no bot challenge), or a downloaded file
// dead  404/410 or unresolvable/invalid destination; excluded from sampling
// hard  401/403, 429, WAF challenge interstitial, thin JS shell (< 1,500 chars), 5xx, or timeout

export type ProbeVerdict = "hard" | "easy" | "dead";
export const EASY_TEXT_CHARS = 1500;
const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 10_000;

const CHALLENGE_RE =
  /<title>\s*just a moment\.\.\.\s*<\/title>|cdn-cgi\/challenge-platform|cf-chl-|cf_chl_|cf-browser-verification|<title>\s*attention required! \| cloudflare|captcha-delivery\.com|geo\.captcha-delivery|px-captcha|_pxcaptcha|perimeterx|_incapsula_resource|incapsula incident id|awswaf|aws-waf-token|kpsdk|kasada|<title>\s*(are you a robot|robot or human|verify you are human|security check)\b|enable javascript and cookies to continue|<title>\s*access denied\s*<\/title>[\s\S]{0,4000}reference\s*#\s*[0-9a-f.]+/i;

export function readableText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|head|iframe|canvas)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function classifyResponse(status: number, contentType: string, body: string): ProbeVerdict {
  if (status === 404 || status === 410) return "dead";
  if (CHALLENGE_RE.test(body.slice(0, 200_000))) return "hard";
  if (status < 200 || status >= 300) return "hard";
  const html = /html|xml/i.test(contentType) || (!contentType && /<html|<!doctype html/i.test(body.slice(0, 2000)));
  if (!html) return "easy";
  return readableText(body).length < EASY_TEXT_CHARS ? "hard" : "easy";
}

export async function probeHard(
  url: string,
  options: { fetch?: typeof publicFetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProbeVerdict> {
  const fetcher = options.fetch ?? publicFetch;
  const signal = AbortSignal.any([
    AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    ...(options.signal ? [options.signal] : []),
  ]);
  try {
    let target = canonical(url);
    for (let hop = 0; hop < 6; hop++) {
      const response = await fetcher(target, {
        dispatcher: publicDispatcher,
        signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Context.dev Research (https://context.dev)",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const next = response.headers.get("location");
        await response.body?.cancel();
        if (!next) return "hard";
        target = canonical(new URL(next, target).href);
        continue;
      }
      const contentType = response.headers.get("content-type") ?? "";
      let body = "";
      if (response.body && !/^(image|video|audio|font)\//i.test(contentType)) {
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of response.body) {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= MAX_BYTES) break;
        }
        body = Buffer.concat(chunks).toString("utf8");
      } else await response.body?.cancel();
      return classifyResponse(response.status, contentType, body);
    }
    return "hard";
  } catch (error) {
    const err = error as { message?: string; code?: string; cause?: { code?: string; message?: string } };
    const info = `${err.code ?? ""} ${err.cause?.code ?? ""} ${err.message ?? ""} ${err.cause?.message ?? ""}`;
    if (/ENOTFOUND|PRIVATE_DESTINATION|INVALID_URL/.test(info)) return "dead";
    return "hard";
  }
}
