import { normalizeCreatorName } from "./companion-meta";
import { normalizeSocialUrl } from "./import-parsers";

export interface ClientInstagramFallbackResult {
  caption?: string | undefined;
  title?: string | undefined;
  author?: string | undefined;
  thumbnailUrl?: string | null | undefined;
  errorReason?: string | undefined;
}

const CLIENT_FETCH_TIMEOUT_MS = 5_500;

function isGenericOrLoginTitle(title?: string | null): boolean {
  if (!title) return true;
  const trimmed = title.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (
    /^(?:instagram|media|reel|post|login(?:\s*[•|-]\s*instagram)?)$/i.test(trimmed) ||
    lower.includes("login • instagram") ||
    lower.includes("log in to instagram") ||
    lower.includes("page isn't available") ||
    lower.includes("post isn't available") ||
    lower.includes("see posts, photos and more") ||
    /^https?:\/\//i.test(trimmed)
  ) {
    return true;
  }
  const onIgMatch = trimmed.match(/^.+?\s+on\s+instagram\b(?:\s*:\s*(.*))?$/i);
  if (onIgMatch) {
    const trailing = (onIgMatch[1] ?? "").replace(/["'“”‘’\s•|_-]+/g, "");
    return trailing.length < 6;
  }
  return trimmed.replace(/[\s•|_-]+/g, "").length < 6;
}

function isBoilerplateOrBlockedText(text?: string | null): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 15) return true;
  const lower = trimmed.toLowerCase();
  if (
    lower === "instagram" ||
    lower.startsWith("create an account or log in to instagram") ||
    lower.startsWith("welcome back to instagram") ||
    lower.startsWith("log in to instagram") ||
    lower.startsWith("see instagram photos and videos") ||
    lower.startsWith("see posts, photos and more on instagram") ||
    lower.includes("post isn't available") ||
    lower.includes("this page isn't available") ||
    lower.includes("the link you followed may be broken") ||
    lower.includes("join instagram") ||
    lower.includes("warning: target url returned error") ||
    lower.includes("captcha")
  ) {
    return true;
  }
  const likesHeaderWithColon = trimmed.match(
    /^[\d.,kmb]+\s+likes?(?:,\s*[\d.,kmb]+\s+comments?)?\s*-\s*[^:]+:\s*(.*)$/i,
  );
  if (likesHeaderWithColon) {
    const inner = (likesHeaderWithColon[1] ?? "").replace(/["'“”‘’\s.]+/g, "");
    if (inner.length < 8) return true;
  }
  return false;
}

function isGenericInstagramIcon(url?: string | null): boolean {
  return Boolean(!url || !url.trim() || /static\.cdninstagram\.com\/rsrc\.php/i.test(url));
}

function cleanJinaText(raw: string): string {
  return raw
    .replace(/^Title:.*$/gim, "")
    .replace(/^URL Source:.*$/gim, "")
    .replace(/^Published Time:.*$/gim, "")
    .replace(/^Markdown Content:\s*/gim, "")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function fetchWithClientTimeout(url: string, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), CLIENT_FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Browser-side CORS-proof fallback for Instagram URLs when the datacenter server IP hits a login wall:
 * 1. api.microlink.io (returns OG title, description caption, author, and image with CORS headers)
 * 2. r.jina.ai reader proxy (returns public page text with CORS headers)
 */
export async function tryClientCorsInstagramFallback(
  rawUrl: string,
): Promise<ClientInstagramFallbackResult> {
  if (typeof window === "undefined") {
    return { errorReason: "Browser fallback unavailable in SSR" };
  }

  const cleanUrl = normalizeSocialUrl(rawUrl);
  const reasons: string[] = [];
  let title: string | undefined;
  let author: string | undefined;
  let caption: string | undefined;
  let thumbnailUrl: string | null = null;

  // Step 1: CORS-enabled Microlink endpoint
  try {
    const res = await fetchWithClientTimeout(
      `https://api.microlink.io/?url=${encodeURIComponent(cleanUrl)}`,
      { headers: { Accept: "application/json" } },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        status?: string;
        data?: {
          title?: string | null;
          description?: string | null;
          author?: string | null;
          image?: { url?: string | null } | null;
        };
      };
      const data = json?.data;
      if (data) {
        if (data.title && !isGenericOrLoginTitle(data.title)) {
          title = data.title.trim();
        }
        if (data.author) {
          author = normalizeCreatorName(data.author) ?? undefined;
        }
        if (data.image?.url && !isGenericInstagramIcon(data.image.url)) {
          thumbnailUrl = data.image.url;
        }
        if (data.description && !isBoilerplateOrBlockedText(data.description)) {
          caption = data.description.trim();
        } else {
          reasons.push("browser-microlink:no-caption");
        }
      } else {
        reasons.push("browser-microlink:empty");
      }
    } else {
      reasons.push(`browser-microlink:HTTP ${res.status}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[SyncChef Browser Microlink] Failed:", cleanUrl, msg);
    reasons.push("browser-microlink:failed");
  }

  // Step 2: CORS-enabled Jina Reader fallback if caption is still missing
  if (!caption) {
    try {
      const res = await fetchWithClientTimeout(`https://r.jina.ai/${cleanUrl}`, {
        headers: { Accept: "text/plain" },
      });
      if (res.ok) {
        const rawText = (await res.text()).slice(0, 20_000);
        const cleaned = cleanJinaText(rawText);
        if (!isBoilerplateOrBlockedText(cleaned) && cleaned.length >= 30) {
          const lower = cleaned.toLowerCase();
          if (!lower.includes("log in") && !lower.includes("sign up")) {
            caption = cleaned.slice(0, 6_000);
          } else {
            reasons.push("browser-jina:login-wall");
          }
        } else {
          reasons.push("browser-jina:empty");
        }
      } else {
        reasons.push(`browser-jina:HTTP ${res.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[SyncChef Browser Jina] Failed:", cleanUrl, msg);
      reasons.push("browser-jina:failed");
    }
  }

  if (!caption && !title) {
    return {
      ...(author ? { author } : {}),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      errorReason: reasons.join(" | ") || "Browser CORS fallbacks returned no caption",
    };
  }

  return {
    ...(caption ? { caption } : {}),
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
  };
}
