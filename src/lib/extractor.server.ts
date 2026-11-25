import { Type } from "@google/genai";
import type { Platform } from "./recipes";
import {
  encodeRecipeMeta,
  normalizeCreatorName,
  normalizeSmartTags,
  type NutritionEstimate,
} from "./companion-meta";
import {
  generateContentWithModelFallback,
  getGeminiClient,
  type GeminiPartInput,
} from "./gemini.server";
import {
  extractInstagramCode,
  extractPinterestPinId,
  extractYoutubePlaylistId,
  extractYoutubeVideoId,
  normalizeSocialUrl,
} from "./import-parsers";
import {
  extractInnertubeConfig,
  extractPlaylistVideosAndContinuation,
  parseYoutubeDataApiPlaylistItemsPage,
} from "./playlist-parser";

export interface ExtractedIngredient {
  canonical_name: string;
  display_text: string;
  category: string;
}

export interface ExtractedRecipe {
  title: string;
  platform: Platform;
  cuisine: string[];
  meal_type: string[];
  prep_time_minutes: number;
  difficulty: "Easy" | "Medium" | "Hard";
  equipment: string[];
  dietary_tags: string[];
  smart_tags?: string[] | undefined;
  ingredients: ExtractedIngredient[];
  instructions: string[];
  flavor_profile: string;
  thumbnail_url: string | null;
  source_url: string;
  raw_text: string;
  creator_name?: string | null;
}

export interface ExtractRecipeResult {
  ok: true;
  recipe: ExtractedRecipe;
  skippedNonRecipe?: boolean;
}

export interface ExtractRecipeErrorResult {
  ok: false;
  needsNotes?: boolean;
  blockedOrPrivate?: boolean;
  failureReason?: string | undefined;
  partialAuthor?: string | undefined;
  partialTitle?: string | undefined;
  partialThumbnail?: string | null | undefined;
  error: string;
}

export interface PlaylistVideoEntry {
  videoId: string;
  url: string;
  title: string;
  thumbnailUrl: string;
}

export interface PlaylistFetchResult {
  playlistId: string;
  playlistTitle: string;
  videos: PlaylistVideoEntry[];
}

const MAX_HTML_CHARS = 3_000_000;
export const SCRAPE_TIMEOUT_MS = 8_000;
export const GEMINI_RECIPE_TIMEOUT_MS = 25_000;
const FETCH_TIMEOUT_MS = SCRAPE_TIMEOUT_MS;

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  // Reject IPv4 literals or IPv6 literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":")) {
    return true;
  }
  return false;
}

function isAllowedSocialHost(hostname: string): Platform | null {
  const h = hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  if (isPrivateOrDisallowedHost(h)) return null;

  if (h === "youtube.com" || h === "music.youtube.com" || h === "youtu.be") {
    return "youtube";
  }
  if (h === "instagram.com") {
    return "instagram";
  }
  if (h === "pin.it" || /^([a-z0-9-]+\.)?pinterest\.[a-z]{2,6}(\.[a-z]{2,3})?$/.test(h)) {
    return "pinterest";
  }
  return null;
}

function validateAndParseAllowedUrl(rawUrl: string): { url: URL; platform: Platform } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL format. Please enter a complete https:// link.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only HTTP/HTTPS links are supported.");
  }
  const platform = isAllowedSocialHost(parsed.hostname);
  if (!platform) {
    throw new Error("Unsupported host. Only Instagram, YouTube, and Pinterest links are allowed.");
  }
  return { url: parsed, platform };
}

async function fetchWithAbortTimeout(
  url: string | URL,
  init: RequestInit = {},
  timeoutMs: number = SCRAPE_TIMEOUT_MS,
): Promise<Response> {
  const effectiveMs = Math.max(250, Math.min(SCRAPE_TIMEOUT_MS, timeoutMs));
  const timeoutSignal = AbortSignal.timeout(effectiveMs);
  const combinedSignal = init.signal
    ? AbortSignal.any([init.signal, timeoutSignal])
    : timeoutSignal;
  return await fetch(url, {
    ...init,
    signal: combinedSignal,
  });
}

async function safeFetchText(
  initialUrl: string,
  extraHeaders: Record<string, string> = {},
  deadlineMs?: number,
  externalSignal?: AbortSignal,
): Promise<{ finalUrl: string; text: string; status: number } | null> {
  const hardDeadline = deadlineMs ?? Date.now() + SCRAPE_TIMEOUT_MS;
  let current = initialUrl;
  for (let hop = 0; hop < 4; hop++) {
    if (externalSignal?.aborted) return null;
    const remainingMs = hardDeadline - Date.now();
    if (remainingMs <= 100) return null;

    validateAndParseAllowedUrl(current);
    const hasCustomUa = Boolean(extraHeaders["User-Agent"] ?? extraHeaders["user-agent"]);
    const baseHeaders: Record<string, string> = hasCustomUa
      ? {
          "Accept-Language": "en-US,en;q=0.9",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        }
      : {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "Sec-Ch-Ua": '"Not/A)Brand";v="8", "Chromium";v="126", "Google Chrome";v="126"',
          "Sec-Ch-Ua-Mobile": "?0",
          "Sec-Ch-Ua-Platform": '"Windows"',
        };
    let res: Response;
    try {
      res = await fetchWithAbortTimeout(
        current,
        {
          method: "GET",
          redirect: "manual",
          ...(externalSignal ? { signal: externalSignal } : {}),
          headers: {
            ...baseHeaders,
            ...extraHeaders,
          },
        },
        remainingMs,
      );
    } catch {
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return null;
      try {
        const nextUrl = new URL(loc, current).toString();
        validateAndParseAllowedUrl(nextUrl);
        current = nextUrl;
        continue;
      } catch {
        return null;
      }
    }

    if (!res.ok) {
      return { finalUrl: current, text: "", status: res.status };
    }

    try {
      const raw = await res.text();
      return {
        finalUrl: current,
        text: raw.slice(0, MAX_HTML_CHARS),
        status: res.status,
      };
    } catch {
      return null;
    }
  }
  return null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function isAllowedImageHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (isPrivateOrDisallowedHost(h)) return false;
  return (
    h === "pinimg.com" ||
    h.endsWith(".pinimg.com") ||
    /^([a-z0-9-]+\.)*pinterest\.[a-z]{2,6}(\.[a-z]{2,3})?$/.test(h) ||
    h === "ytimg.com" ||
    h.endsWith(".ytimg.com") ||
    h.endsWith(".ggpht.com") ||
    h.endsWith(".cdninstagram.com") ||
    h.endsWith(".fbcdn.net")
  );
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

async function safeFetchImageAsBase64(
  initialUrl: string,
): Promise<{ mimeType: string; data: string } | null> {
  let current = initialUrl;
  for (let hop = 0; hop < 3; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(current);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (!isAllowedImageHost(parsed.hostname)) return null;

    let res: Response;
    try {
      res = await fetchWithAbortTimeout(
        current,
        {
          method: "GET",
          redirect: "manual",
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
          },
        },
        8_000,
      );
    } catch {
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return null;
      try {
        current = new URL(loc, current).toString();
        continue;
      } catch {
        return null;
      }
    }

    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (
      !contentType ||
      !["image/jpeg", "image/jpg", "image/png", "image/webp", "image/gif"].includes(contentType)
    ) {
      return null;
    }

    try {
      const lenHeader = Number(res.headers.get("content-length") ?? "0");
      if (lenHeader > MAX_IMAGE_BYTES) return null;

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) return null;

      return {
        mimeType: contentType === "image/jpg" ? "image/jpeg" : contentType,
        data: buf.toString("base64"),
      };
    } catch {
      return null;
    }
  }
  return null;
}

function extractMetaTags(html: string): {
  title?: string;
  description?: string;
  image?: string;
  video?: string;
} {
  const getMeta = (attr: string, name: string): string | undefined => {
    const patterns: Array<{ re: RegExp; valGroup: number }> = [
      {
        re: new RegExp(`<meta[^>]+${attr}=(["'])${name}\\1[^>]+content="([^"]+)"`, "i"),
        valGroup: 2,
      },
      {
        re: new RegExp(`<meta[^>]+${attr}=(["'])${name}\\1[^>]+content='([^']+)'`, "i"),
        valGroup: 2,
      },
      {
        re: new RegExp(`<meta[^>]+content="([^"]+)"[^>]+${attr}=(["'])${name}\\2`, "i"),
        valGroup: 1,
      },
      {
        re: new RegExp(`<meta[^>]+content='([^']+)'[^>]+${attr}=(["'])${name}\\2`, "i"),
        valGroup: 1,
      },
    ];
    for (const { re, valGroup } of patterns) {
      const m = html.match(re);
      const val = m?.[valGroup]?.trim();
      if (val) return decodeHtmlEntities(val);
    }
    return undefined;
  };

  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const title =
    getMeta("property", "og:title") ??
    getMeta("name", "twitter:title") ??
    (titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).trim() : undefined);

  const description =
    getMeta("property", "og:description") ??
    getMeta("name", "description") ??
    getMeta("name", "twitter:description");

  const image =
    getMeta("property", "og:image:secure_url") ??
    getMeta("property", "og:image") ??
    getMeta("name", "twitter:image:src") ??
    getMeta("name", "twitter:image");

  const video =
    getMeta("property", "og:video:secure_url") ??
    getMeta("property", "og:video:url") ??
    getMeta("property", "og:video") ??
    getMeta("name", "twitter:player:stream");

  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(image ? { image } : {}),
    ...(video ? { video } : {}),
  };
}

function extractJsonLdRecipes(html: string): string[] {
  const results: string[] = [];
  const regex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      const text = JSON.stringify(parsed);
      if (text.toLowerCase().includes("recipe") || text.toLowerCase().includes("ingredient")) {
        results.push(text.slice(0, 8000));
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return results;
}

function extractBalancedJson(source: string, marker: string, maxChars = 2_500_000): string | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf("{", idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length && i < start + maxChars; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return null;
}

async function fetchYoutubeMetadata(videoId: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
  transcript?: string;
  thumbnailUrl: string;
}> {
  const canonicalWatchUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const fallbackThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  let title: string | undefined;
  let author: string | undefined;
  let thumbnailUrl = fallbackThumb;
  let description: string | undefined;
  let transcript: string | undefined;

  const deadlineMs = Date.now() + SCRAPE_TIMEOUT_MS;

  // 1. YouTube oEmbed (fast & reliable)
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatchUrl)}&format=json`;
    const oembedRes = await fetchWithAbortTimeout(oembedUrl, {}, deadlineMs - Date.now());
    if (oembedRes.ok) {
      const data = (await oembedRes.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      if (data.title) title = data.title;
      if (data.author_name) author = data.author_name;
      if (data.thumbnail_url) thumbnailUrl = data.thumbnail_url;
    }
  } catch {
    // continue to HTML scrape
  }

  // 2. Watch page HTML for description & captionTracks
  const page = await safeFetchText(canonicalWatchUrl, {}, deadlineMs);
  if (page?.text) {
    const meta = extractMetaTags(page.text);
    if (!title && meta.title) title = meta.title.replace(/\s*-\s*YouTube$/, "");
    if (meta.image) thumbnailUrl = meta.image;
    if (meta.description) description = meta.description;

    const playerJsonStr = extractBalancedJson(page.text, "var ytInitialPlayerResponse =");
    if (playerJsonStr) {
      try {
        const player = JSON.parse(playerJsonStr) as {
          videoDetails?: { title?: string; shortDescription?: string; author?: string };
          captions?: {
            playerCaptionsTracklistRenderer?: {
              captionTracks?: Array<{ baseUrl?: string; languageCode?: string }>;
            };
          };
        };
        if (player.videoDetails?.title) title = player.videoDetails.title;
        if (player.videoDetails?.author) author = player.videoDetails.author;
        if (player.videoDetails?.shortDescription) {
          description = player.videoDetails.shortDescription;
        }
        const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
        const preferred = tracks.find((t) => t.languageCode?.startsWith("en")) ?? tracks[0];
        if (preferred?.baseUrl && preferred.baseUrl.startsWith("https://")) {
          const capUrl = new URL(preferred.baseUrl);
          if (capUrl.hostname === "www.youtube.com" || capUrl.hostname.endsWith(".youtube.com")) {
            const capRes = await fetchWithAbortTimeout(
              capUrl.toString(),
              {},
              Math.max(2000, deadlineMs - Date.now()),
            );
            if (capRes.ok) {
              const capXml = await capRes.text();
              const textMatches = [...capXml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)];
              const pMatches =
                textMatches.length === 0 ? [...capXml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)] : [];
              const segments = (textMatches.length > 0 ? textMatches : pMatches)
                .map((m) =>
                  decodeHtmlEntities(m[1] ?? "")
                    .replace(/<[^>]+>/g, " ")
                    .replace(/\s+/g, " ")
                    .trim(),
                )
                .filter(Boolean);
              if (segments.length > 0) {
                transcript = segments.join(" ").slice(0, 12_000);
              }
            }
          }
        }
      } catch {
        // ignore player JSON parse error
      }
    }
  }

  // 3. Optional YouTube Data API v3 snippet fallback if description/title still blank
  const ytApiKey = process.env["YOUTUBE_API_KEY"]?.trim();
  if (ytApiKey && (!description || description.trim().length < 40)) {
    try {
      const apiUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      apiUrl.searchParams.set("part", "snippet");
      apiUrl.searchParams.set("id", videoId);
      apiUrl.searchParams.set("key", ytApiKey);
      const apiRes = await fetchWithAbortTimeout(
        apiUrl,
        {},
        Math.max(2500, deadlineMs - Date.now()),
      );
      if (apiRes.ok) {
        const data = (await apiRes.json()) as {
          items?: Array<{
            snippet?: {
              title?: string;
              channelTitle?: string;
              description?: string;
              thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
            };
          }>;
        };
        const snippet = data.items?.[0]?.snippet;
        if (snippet) {
          if (!title && snippet.title) title = snippet.title;
          if (!author && snippet.channelTitle) author = snippet.channelTitle;
          if (snippet.description && snippet.description.length > (description?.length ?? 0)) {
            description = snippet.description;
          }
          const apiThumb = snippet.thumbnails?.high?.url ?? snippet.thumbnails?.medium?.url;
          if (apiThumb && thumbnailUrl === fallbackThumb) thumbnailUrl = apiThumb;
        }
      }
    } catch {
      // ignore optional API enrichment failure
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(transcript ? { transcript } : {}),
    thumbnailUrl,
  };
}

async function fetchPinterestMetadata(rawUrl: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
  videoUrl?: string;
  jsonLd?: string[];
  thumbnailUrl: string | null;
  finalUrl: string;
}> {
  const browserHeaders = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  };

  const deadlineMs = Date.now() + SCRAPE_TIMEOUT_MS;
  const page = await safeFetchText(rawUrl, browserHeaders, deadlineMs);
  let finalUrl = normalizeSocialUrl(page?.finalUrl || rawUrl);
  const resolvedPinId = extractPinterestPinId(page?.finalUrl || rawUrl);
  if (resolvedPinId) {
    finalUrl = `https://www.pinterest.com/pin/${resolvedPinId}/`;
  }

  let title: string | undefined;
  let author: string | undefined;
  let description: string | undefined;
  let thumbnailUrl: string | null = null;
  let videoUrl: string | undefined;
  let jsonLd: string[] = [];

  if (page?.text) {
    const meta = extractMetaTags(page.text);
    title = meta.title?.replace(/\s*\|\s*Pinterest.*$/i, "").trim();
    if (title && /^pinterest$/i.test(title)) title = undefined;
    description = meta.description;
    if (meta.image) thumbnailUrl = meta.image;
    if (meta.video) videoUrl = meta.video;
    jsonLd = extractJsonLdRecipes(page.text);

    const pinnerMatch =
      page.text.match(/"full_name"\s*:\s*"([^"]{2,60})"/) ??
      page.text.match(/"username"\s*:\s*"([A-Za-z0-9_.-]{2,40})"/);
    if (pinnerMatch?.[1]) {
      author = normalizeCreatorName(pinnerMatch[1]) ?? undefined;
    }

    // Fallback extraction from Pinterest embedded JSON blobs if og:image or description was sparse
    if (!thumbnailUrl) {
      const pinimgMatch = page.text.match(
        /https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/[A-Za-z0-9/_.-]+\.(?:jpg|jpeg|png|webp)/i,
      );
      if (pinimgMatch?.[0]) thumbnailUrl = pinimgMatch[0];
    }
    if (!videoUrl) {
      const videoMatch = page.text.match(/https:\/\/v1\.pinimg\.com\/videos\/[^"'\s\\]+\.mp4/i);
      if (videoMatch?.[0]) videoUrl = videoMatch[0];
    }
  }

  // Query Pinterest public oEmbed endpoint as extra fallback for title, author_name & thumbnail_url
  if ((!thumbnailUrl || !title || !author) && deadlineMs - Date.now() > 1500) {
    try {
      const oembedEndpoint = `https://www.pinterest.com/oembed.json?url=${encodeURIComponent(finalUrl)}`;
      const oRes = await fetchWithAbortTimeout(
        oembedEndpoint,
        {
          headers: { "User-Agent": browserHeaders["User-Agent"] },
        },
        deadlineMs - Date.now(),
      );
      if (oRes.ok) {
        const data = (await oRes.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        if (!title && data.title?.trim() && !/^pinterest$/i.test(data.title.trim())) {
          title = data.title.trim();
        }
        if (!author && data.author_name?.trim()) {
          author = normalizeCreatorName(data.author_name) ?? undefined;
        }
        if (!thumbnailUrl && data.thumbnail_url?.startsWith("http")) {
          thumbnailUrl = data.thumbnail_url;
        }
      }
    } catch {
      // ignore oEmbed fallback failures
    }
  }

  return {
    ...(title ? { title } : {}),
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(videoUrl ? { videoUrl } : {}),
    ...(jsonLd.length > 0 ? { jsonLd } : {}),
    thumbnailUrl,
    finalUrl,
  };
}

function extractInstagramCreatorFromMeta(title?: string, description?: string): string | undefined {
  const sources = [title ?? "", description ?? ""];
  for (const s of sources) {
    const parenHandle = s.match(/\((@[A-Za-z0-9._]{2,35})\)\s+on Instagram/i);
    if (parenHandle?.[1]) return parenHandle[1].trim();
    const directHandle = s.match(/(@[A-Za-z0-9._]{2,35})\s+on Instagram/i);
    if (directHandle?.[1]) return directHandle[1].trim();
    const nameBeforeOnIg = s.match(/^([A-Za-z0-9._\s]{2,40})\s+on Instagram:/i);
    if (nameBeforeOnIg?.[1]) {
      const clean = normalizeCreatorName(nameBeforeOnIg[1]);
      if (clean) return clean;
    }
  }
  return undefined;
}

function cleanHtmlToPlainText(fragment: string): string {
  return decodeHtmlEntities(
    fragment
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|span)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function unescapeJsonStringLiteral(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function isGenericInstagramIconUrl(url?: string | null): boolean {
  if (!url || !url.trim()) return true;
  return /static\.cdninstagram\.com\/rsrc\.php/i.test(url);
}

function isInstagramBoilerplateDescription(desc?: string): boolean {
  if (!desc) return true;
  const trimmed = desc.trim();
  if (!trimmed) return true;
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
    lower.includes("warning: target url returned error")
  ) {
    return true;
  }

  // Reject empty likes/comments headers like `12K likes, 45 comments - chef on June 10: ""`
  const likesHeaderWithColon = trimmed.match(
    /^[\d.,kmb]+\s+likes?(?:,\s*[\d.,kmb]+\s+comments?)?\s*-\s*[^:]+:\s*(.*)$/i,
  );
  if (likesHeaderWithColon) {
    const inner = (likesHeaderWithColon[1] ?? "").replace(/["'“”‘’\s.]+/g, "");
    if (inner.length < 8) return true;
  }
  if (/^[\d.,kmb]+\s+likes?(?:,\s*[\d.,kmb]+\s+comments?)?\s*-\s*[^:]{1,120}$/i.test(trimmed)) {
    return true;
  }

  return false;
}

function isGeminiSearchRefusalText(text?: string): boolean {
  if (!text) return true;
  const trimmed = text.trim();
  if (trimmed.length < 25) return true;
  const lower = trimmed.toLowerCase();
  return (
    lower.includes("i cannot access") ||
    lower.includes("i'm unable to access") ||
    lower.includes("i am unable to access") ||
    lower.includes("unable to access instagram") ||
    lower.includes("unable to retrieve") ||
    lower.includes("could not find any") ||
    lower.includes("couldn't find any") ||
    lower.includes("no information found") ||
    lower.includes("do not have access") ||
    lower.includes("cannot view private") ||
    lower.includes("behind a login") ||
    lower.includes("requires logging in") ||
    lower.includes("i cannot directly browse") ||
    lower.includes("there are no public results")
  );
}

function isFatalGeminiConfigOrQuotaError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("gemini_api_key") ||
    msg.includes("api key not valid") ||
    msg.includes("api_key_invalid") ||
    msg.includes("permission_denied") ||
    msg.includes("resource_exhausted") ||
    msg.includes("429") ||
    msg.includes("401") ||
    msg.includes("403")
  );
}

export function parseInstagramPageHtml(html: string): {
  title?: string;
  author?: string;
  description?: string;
  jsonLd?: string[];
  thumbnailUrl: string | null;
  isLoginWall: boolean;
} {
  const meta = extractMetaTags(html);
  const jsonLd = extractJsonLdRecipes(html);

  // 1. Detect creator handle from OpenGraph metadata, embedded JSON, or page header
  const authorCandidates = [
    extractInstagramCreatorFromMeta(meta.title, meta.description),
    html.match(/<a[^>]+class="[^"]*CaptionUsername[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1],
    html.match(/<span[^>]+class="[^"]*UsernameText[^"]*"[^>]*>([\s\S]*?)<\/span>/i)?.[1],
    html.match(/<a[^>]+class="[^"]*HeaderText[^"]*"[^>]*>([\s\S]*?)<\/a>/i)?.[1],
  ];
  let author: string | undefined;
  for (const rawAuthor of authorCandidates) {
    if (!rawAuthor) continue;
    const plain = cleanHtmlToPlainText(rawAuthor).replace(/^@+/, "").trim();
    const normalized = normalizeCreatorName(plain ? `@${plain}` : "");
    if (normalized) {
      author = normalized;
      break;
    }
  }
  if (!author) {
    const jsonUserMatch = html.match(/"username"\s*:\s*"([A-Za-z0-9._]{2,35})"/);
    if (jsonUserMatch?.[1]) {
      author = `@${jsonUserMatch[1]}`;
    }
  }

  // 2. Extract full caption from OpenGraph meta description, embedded JSON, or DOM blocks
  let description: string | undefined;
  if (meta.description && !isInstagramBoilerplateDescription(meta.description)) {
    description = meta.description.trim();
  }

  const captionBlockMatch = html.match(
    /<div[^>]+class="[^"]*\bCaption\b[^"]*"[^>]*>([\s\S]*?)<\/div>\s*(?:<div[^>]+class="[^"]*\bFooter\b|<\/div>|$)/i,
  );
  if (captionBlockMatch?.[1]) {
    const blockHtml = captionBlockMatch[1]
      .replace(/<div[^>]+class="[^"]*\bCaptionComments\b[^"]*"[\s\S]*$/i, "")
      .replace(/<a[^>]+class="[^"]*\bCaptionUsername\b[^"]*"[^>]*>[\s\S]*?<\/a>/i, "");
    const plainCaption = cleanHtmlToPlainText(blockHtml);
    if (
      plainCaption.length >= 12 &&
      !isInstagramBoilerplateDescription(plainCaption) &&
      (!description || plainCaption.length > description.length)
    ) {
      description = plainCaption;
    }
  }

  const jsonCaptionPatterns = [
    /"edge_media_to_caption"\s*:\s*\{\s*"edges"\s*:\s*\[\s*\{\s*"node"\s*:\s*\{\s*"text"\s*:\s*"((?:\\.|[^"\\])+)"/g,
    /"caption"\s*:\s*\{[^{}]{0,400}?"text"\s*:\s*"((?:\\.|[^"\\])+)"/g,
    /"caption_text"\s*:\s*"((?:\\.|[^"\\])+)"/g,
    /"accessibility_caption"\s*:\s*"((?:\\.|[^"\\])+)"/g,
  ];
  for (const pattern of jsonCaptionPatterns) {
    for (const m of html.matchAll(pattern)) {
      if (!m[1]) continue;
      const decoded = unescapeJsonStringLiteral(m[1]).trim();
      if (
        decoded.length >= 12 &&
        !isInstagramBoilerplateDescription(decoded) &&
        (!description || decoded.length > description.length)
      ) {
        description = decoded;
      }
    }
  }

  // 3. Extract thumbnail from og:image, embedded JSON, or media img tag (filtering static Instagram icon URLs)
  const imgSrcMatch =
    html.match(/<img[^>]+class="[^"]*EmbeddedMediaImage[^"]*"[^>]+src="([^"]+)"/i) ??
    html.match(/<img[^>]+src="([^"]+)"[^>]+class="[^"]*EmbeddedMediaImage[^"]*"/i);
  const jsonThumbMatch =
    html.match(/"display_url"\s*:\s*"((?:\\.|[^"\\])+)"/) ??
    html.match(/"thumbnail_src"\s*:\s*"((?:\\.|[^"\\])+)"/);

  let thumbnailUrl: string | null = null;
  if (meta.image && !isGenericInstagramIconUrl(meta.image)) {
    thumbnailUrl = meta.image;
  } else if (imgSrcMatch?.[1]) {
    const candidate = decodeHtmlEntities(imgSrcMatch[1]);
    if (!isGenericInstagramIconUrl(candidate)) thumbnailUrl = candidate;
  } else if (jsonThumbMatch?.[1]) {
    const decodedThumb = unescapeJsonStringLiteral(jsonThumbMatch[1]);
    if (decodedThumb.startsWith("http") && !isGenericInstagramIconUrl(decodedThumb)) {
      thumbnailUrl = decodedThumb;
    }
  }

  const trimmedMetaTitle = meta.title?.trim() ?? "";
  const lowerTitle = trimmedMetaTitle.toLowerCase();
  const isGenericOrLoginTitle =
    !trimmedMetaTitle ||
    /^(?:instagram|media|reel|post|login(?:\s*[•|-]\s*instagram)?)$/i.test(trimmedMetaTitle) ||
    lowerTitle.includes("login • instagram") ||
    lowerTitle.includes("log in to instagram") ||
    lowerTitle.includes("page isn't available") ||
    lowerTitle.includes("post isn't available") ||
    lowerTitle.includes("see posts, photos and more");

  const cleanTitle = !isGenericOrLoginTitle ? trimmedMetaTitle : undefined;

  const lowerHtml = html.toLowerCase();
  const hasLoginWallText =
    lowerHtml.includes("login • instagram") ||
    lowerHtml.includes("log in to instagram") ||
    lowerHtml.includes("create an account or log in to instagram") ||
    lowerHtml.includes("sorry, this page isn't available") ||
    lowerHtml.includes("post isn't available") ||
    lowerHtml.includes("the link you followed may be broken");

  // Only treat as a login wall when NO usable caption, JSON-LD, or dish title exists
  const isLoginWall =
    !description &&
    jsonLd.length === 0 &&
    !cleanTitle &&
    (hasLoginWallText || lowerTitle === "instagram" || !thumbnailUrl);

  return {
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(author ? { author } : {}),
    ...(description ? { description } : {}),
    ...(jsonLd.length > 0 ? { jsonLd } : {}),
    thumbnailUrl: !isLoginWall ? thumbnailUrl : null,
    isLoginWall,
  };
}

// Keep backward-compatible export alias for unit tests
export const parseInstagramEmbedCaptionedHtml = parseInstagramPageHtml;

export function hasSubstantiveInstagramTitle(title?: string): boolean {
  if (!title) return false;
  const trimmed = title.trim();
  if (!trimmed) return false;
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
    return false;
  }

  // Reject bare creator headers with empty caption such as "@chef_maya on Instagram" or "Chef Maya on Instagram:"
  const onIgMatch = trimmed.match(/^.+?\s+on\s+instagram\b(?:\s*:\s*(.*))?$/i);
  if (onIgMatch) {
    const trailing = (onIgMatch[1] ?? "").replace(/["'“”‘’\s•|_-]+/g, "");
    return trailing.length >= 6;
  }

  return trimmed.replace(/[\s•|_-]+/g, "").length >= 6;
}

async function fetchInstagramMetadata(
  rawUrl: string,
  options?: { hintTitle?: string; hasClientNotes?: boolean; allowSearchFallback?: boolean },
): Promise<{
  title?: string;
  author?: string;
  description?: string;
  jsonLd?: string[];
  thumbnailUrl: string | null;
  finalUrl: string;
  errorReason?: string;
}> {
  const canonicalUrl = normalizeSocialUrl(rawUrl);
  const igCode = extractInstagramCode(rawUrl);

  let bestTitle: string | undefined;
  let bestAuthor: string | undefined;
  let bestDescription: string | undefined;
  let bestThumbnail: string | null = null;
  let bestJsonLd: string[] = [];
  let resolvedFinalUrl = canonicalUrl;
  const diagnosticNotes: string[] = [];

  const mergeParsedResult = (parsed: {
    title?: string | undefined;
    author?: string | undefined;
    description?: string | undefined;
    jsonLd?: string[] | undefined;
    thumbnailUrl?: string | null | undefined;
  }) => {
    if (!bestTitle && parsed.title) bestTitle = parsed.title;
    if (!bestAuthor && parsed.author) bestAuthor = parsed.author;
    if (!bestThumbnail && parsed.thumbnailUrl && !isGenericInstagramIconUrl(parsed.thumbnailUrl)) {
      bestThumbnail = parsed.thumbnailUrl;
    }
    if (bestJsonLd.length === 0 && parsed.jsonLd?.length) bestJsonLd = parsed.jsonLd;
    if (
      parsed.description &&
      !isInstagramBoilerplateDescription(parsed.description) &&
      (!bestDescription || parsed.description.length > bestDescription.length)
    ) {
      bestDescription = parsed.description.trim();
    }
  };

  if (options?.hasClientNotes) {
    // Caller already supplied caption/notes: run a fast 2.5s OpenGraph check purely for thumbnail/creator
    const page = await safeFetchText(
      canonicalUrl,
      {
        "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      },
      Date.now() + 2_500,
    );
    if (page?.text) {
      resolvedFinalUrl = normalizeSocialUrl(page.finalUrl || canonicalUrl);
      mergeParsedResult(parseInstagramPageHtml(page.text));
    }
  } else {
    // Fast parallel race of at most 2 lightweight strategies inside a strict 6.5s budget
    const raceController = new AbortController();
    const raceSignal = AbortSignal.any([
      raceController.signal,
      AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
    ]);
    const raceDeadline = Date.now() + SCRAPE_TIMEOUT_MS;

    const attemptDirectFacebookBot = async (): Promise<void> => {
      const page = await safeFetchText(
        canonicalUrl,
        {
          "User-Agent": "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
        },
        raceDeadline,
        raceSignal,
      );
      if (!page) {
        throw new Error("ig-fb-bot:timeout");
      }
      if (!page.text) {
        throw new Error(`ig-fb-bot:HTTP ${page.status}`);
      }
      resolvedFinalUrl = normalizeSocialUrl(page.finalUrl || canonicalUrl);
      const parsed = parseInstagramPageHtml(page.text);
      mergeParsedResult(parsed);

      const hasUsableCaption = Boolean(
        (parsed.description && !isInstagramBoilerplateDescription(parsed.description)) ||
        (parsed.jsonLd && parsed.jsonLd.length > 0),
      );
      if (!hasUsableCaption) {
        throw new Error(parsed.isLoginWall ? "ig-fb-bot:login-wall" : "ig-fb-bot:no-caption");
      }
    };

    const attemptMicrolinkMetadata = async (): Promise<void> => {
      const microUrl = `https://api.microlink.io/?url=${encodeURIComponent(canonicalUrl)}`;
      let res: Response;
      try {
        res = await fetchWithAbortTimeout(
          microUrl,
          {
            method: "GET",
            headers: { Accept: "application/json" },
            signal: raceSignal,
          },
          SCRAPE_TIMEOUT_MS,
        );
      } catch {
        throw new Error("microlink:timeout");
      }
      if (!res.ok) {
        throw new Error(`microlink:HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        data?: {
          title?: string | null;
          description?: string | null;
          author?: string | null;
          image?: { url?: string | null } | null;
        };
      };
      const d = json?.data;
      if (!d) {
        throw new Error("microlink:no-data");
      }
      const cleanMicroTitle =
        d.title && hasSubstantiveInstagramTitle(d.title) ? d.title.trim() : undefined;
      const cleanMicroDesc =
        d.description && !isInstagramBoilerplateDescription(d.description)
          ? d.description.trim()
          : undefined;
      const cleanMicroAuthor = d.author ? (normalizeCreatorName(d.author) ?? undefined) : undefined;
      const cleanMicroThumb =
        d.image?.url && !isGenericInstagramIconUrl(d.image.url) ? d.image.url : null;

      mergeParsedResult({
        title: cleanMicroTitle,
        author: cleanMicroAuthor,
        description: cleanMicroDesc,
        thumbnailUrl: cleanMicroThumb,
      });

      if (!cleanMicroDesc && !cleanMicroTitle) {
        throw new Error("microlink:empty-caption");
      }
    };

    try {
      await Promise.any([attemptDirectFacebookBot(), attemptMicrolinkMetadata()]);
      // Cancel the slower sibling request immediately once a strategy succeeds
      raceController.abort();
    } catch (raceErr) {
      if (raceErr instanceof AggregateError) {
        for (const err of raceErr.errors) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg) diagnosticNotes.push(msg);
        }
      } else {
        const msg = raceErr instanceof Error ? raceErr.message : String(raceErr);
        if (msg) diagnosticNotes.push(msg);
      }
    }
  }

  // Pure extraction from scraped caption/title/metadata text — googleSearch tools removed to prevent timeouts

  const errorReason =
    diagnosticNotes.length > 0
      ? Array.from(new Set(diagnosticNotes)).slice(0, 4).join(" | ")
      : undefined;

  return {
    ...(bestTitle ? { title: bestTitle } : {}),
    ...(bestAuthor ? { author: bestAuthor } : {}),
    ...(bestDescription ? { description: bestDescription } : {}),
    ...(bestJsonLd.length > 0 ? { jsonLd: bestJsonLd } : {}),
    thumbnailUrl: bestThumbnail,
    finalUrl: resolvedFinalUrl,
    ...(errorReason ? { errorReason } : {}),
  };
}

async function fetchSocialPageMetadata(
  rawUrl: string,
  platform: Platform,
  options?: { hintTitle?: string; hasClientNotes?: boolean; allowSearchFallback?: boolean },
): Promise<{
  title?: string;
  author?: string;
  description?: string;
  transcript?: string;
  videoUrl?: string;
  jsonLd?: string[];
  thumbnailUrl: string | null;
  finalUrl: string;
  errorReason?: string;
}> {
  if (platform === "youtube") {
    const videoId = extractYoutubeVideoId(rawUrl);
    if (videoId) {
      const yt = await fetchYoutubeMetadata(videoId);
      return {
        ...(yt.title ? { title: yt.title } : {}),
        ...(yt.author ? { author: yt.author } : {}),
        ...(yt.description ? { description: yt.description } : {}),
        ...(yt.transcript ? { transcript: yt.transcript } : {}),
        thumbnailUrl: yt.thumbnailUrl,
        finalUrl: normalizeSocialUrl(rawUrl),
      };
    }
  }

  if (platform === "pinterest") {
    return fetchPinterestMetadata(rawUrl);
  }

  if (platform === "instagram") {
    return fetchInstagramMetadata(rawUrl, options);
  }

  const page = await safeFetchText(rawUrl);
  if (!page || !page.text) {
    return { thumbnailUrl: null, finalUrl: normalizeSocialUrl(rawUrl) };
  }

  const meta = extractMetaTags(page.text);
  const jsonLd = extractJsonLdRecipes(page.text);

  return {
    ...(meta.title ? { title: meta.title } : {}),
    ...(meta.description ? { description: meta.description } : {}),
    ...(jsonLd.length > 0 ? { jsonLd } : {}),
    thumbnailUrl: meta.image ?? null,
    finalUrl: normalizeSocialUrl(page.finalUrl || rawUrl),
  };
}

// All Gemini requests run through generateContentWithModelFallback in ./gemini.server

function descriptionLacksRecipeDetail(description?: string, transcript?: string): boolean {
  const combined = `${description ?? ""}\n${transcript ?? ""}`.trim();
  if (combined.length < 90) return true;
  const hasMeasureOrStepSignal =
    /\b(\d+\s*(?:g|grams?|kg|ml|tbsp|tsp|cups?|oz|lb|cloves?|mins?|minutes?)|step\s*1|ingredients?|instructions?|method|recipe)\b/i.test(
      combined,
    );
  return !hasMeasureOrStepSignal;
}

function deriveCollectionTags(collectionTag?: string): string[] {
  if (!collectionTag) return [];
  const raw = collectionTag.trim();
  if (!raw || raw.length < 2) return [];
  const stripped = raw
    .replace(/\brecipes?\b/gi, "")
    .replace(/\busing\b/gi, "")
    .replace(/\bsaved\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const lower = stripped.toLowerCase();
  if (!stripped || lower === "food" || lower === "misc" || lower === "miscellaneous") {
    return [];
  }
  const formatted = stripped.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  return [formatted];
}

export async function extractRecipeServer(params: {
  url: string;
  notes?: string;
  hintTitle?: string;
  collectionTag?: string;
  clientThumbnailUrl?: string | null;
  clientAuthor?: string;
  forceDeepVideo?: boolean;
  skipNonRecipes?: boolean;
  allowSearchFallback?: boolean;
}): Promise<ExtractRecipeResult | ExtractRecipeErrorResult> {
  const { platform } = validateAndParseAllowedUrl(params.url);
  const notes = params.notes?.trim() ?? "";
  const hintTitle = params.hintTitle?.trim() ?? "";
  const collectionTag = params.collectionTag?.trim() ?? "";
  const meta = await fetchSocialPageMetadata(params.url, platform, {
    ...(hintTitle ? { hintTitle } : {}),
    hasClientNotes: notes.length >= 25,
    allowSearchFallback: params.allowSearchFallback === true,
  });
  const ytVideoId = platform === "youtube" ? extractYoutubeVideoId(params.url) : null;

  const resolvedThumbnailUrl = meta.thumbnailUrl ?? params.clientThumbnailUrl ?? null;
  const resolvedMetaAuthor = meta.author ?? normalizeCreatorName(params.clientAuthor) ?? undefined;

  const sourceParts: string[] = [];
  sourceParts.push(`Source URL: ${meta.finalUrl}`);
  sourceParts.push(`Platform: ${platform}`);
  if (collectionTag) sourceParts.push(`Saved Collection: ${collectionTag}`);
  if (resolvedMetaAuthor) sourceParts.push(`Creator: ${resolvedMetaAuthor}`);
  if (meta.title) sourceParts.push(`Page Title: ${meta.title}`);
  if (
    hintTitle &&
    hintTitle !== meta.title &&
    !/^(?:media|reel|post|instagram)$/i.test(hintTitle)
  ) {
    sourceParts.push(`Saved Bookmark Title: ${hintTitle}`);
  }
  if (meta.description) sourceParts.push(`Caption / Description:\n${meta.description}`);
  if (meta.transcript) sourceParts.push(`Video Transcript:\n${meta.transcript}`);
  if (meta.videoUrl) sourceParts.push(`Pin Video URL: ${meta.videoUrl}`);
  if (meta.jsonLd?.length) sourceParts.push(`Structured Metadata:\n${meta.jsonLd.join("\n")}`);
  if (notes) sourceParts.push(`User Pasted Caption / Recipe Notes:\n${notes}`);

  const shouldUseVideoUnderstanding = Boolean(
    ytVideoId &&
    !notes &&
    (params.forceDeepVideo || descriptionLacksRecipeDetail(meta.description, meta.transcript)),
  );

  // For Pinterest image pins, fetch og:image and pass directly to Gemini Vision so picture recipes & infographic cards extract cleanly
  const pinterestVisionImage =
    platform === "pinterest" && resolvedThumbnailUrl
      ? await safeFetchImageAsBase64(resolvedThumbnailUrl)
      : null;

  const hasReadableContent =
    platform === "instagram"
      ? Boolean(
          notes ||
          meta.description ||
          meta.jsonLd?.length ||
          hasSubstantiveInstagramTitle(meta.title),
        )
      : Boolean(
          meta.title ||
          meta.description ||
          meta.transcript ||
          meta.jsonLd?.length ||
          notes ||
          hintTitle ||
          shouldUseVideoUnderstanding ||
          pinterestVisionImage,
        );

  if (!hasReadableContent) {
    const failureReason = meta.errorReason ?? "No readable caption or metadata found";
    console.error("[SyncChef Extract] Failed to retrieve readable recipe content:", {
      url: params.url,
      platform,
      failureReason,
    });
    return {
      ok: false,
      needsNotes: true,
      blockedOrPrivate: platform === "instagram" || platform === "pinterest",
      failureReason,
      ...(resolvedMetaAuthor ? { partialAuthor: resolvedMetaAuthor } : {}),
      ...(meta.title ? { partialTitle: meta.title } : {}),
      ...(resolvedThumbnailUrl ? { partialThumbnail: resolvedThumbnailUrl } : {}),
      error:
        platform === "instagram" || platform === "pinterest"
          ? `${platform === "instagram" ? "Instagram" : "Pinterest"} blocked automatic reading (${failureReason}). Paste the caption or upload a screenshot instead.`
          : "Could not read recipe details from this URL. Please paste recipe notes below and try again.",
    };
  }

  const rawText = sourceParts.join("\n\n").slice(0, 16_000);
  const ai = getGeminiClient();

  const textPrompt = `Extract a complete, structured, kitchen-ready recipe from the social video metadata, transcript, and notes below.
If any detail (like exact prep time, difficulty, or step phrasing) isn't explicitly written, infer a sensible culinary estimate based on the dish and ingredients, keeping steps clear and concise.
If the metadata clearly shows a non-recipe pin/post (outfit, home decor, quote, art, beauty, meme, restaurant vlog with no recipe taught), set is_recipe to false and cuisine to ["Uncategorized"]. Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient (e.g. "chicken", "soy sauce", "garlic", "paneer") for search, display_text to the full measurement + prep (e.g. "400g boneless chicken thighs, cubed"), and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
In smart_tags, include 3-6 concise searchable lifestyle/cooking tags (examples: "Quick <15m", "One-Pan", "High-Protein", "Street Food", "Meal-Prep", "Spicy", "Kid-Friendly", "Comfort Food", "Air Fryer", "No-Cook").
Also provide a realistic per-serving nutritional breakdown in nutrition_estimate (calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, servings).
Set platform strictly to "${platform}".

${rawText}`;

  const videoPrompt = `Watch and listen closely to this YouTube video (including spoken narration, cooking actions, and any on-screen ingredient/text overlays) along with the metadata below to extract a complete, structured recipe.
Even if the video description is blank, extract all spoken or on-screen ingredients with measurements and step-by-step instructions. Include exact quantities in steps wherever helpful.
If this video is genuinely NOT a cooking recipe (e.g. a restaurant review, mukbang, vlog, or food meme with no recipe taught), set is_recipe to false, cuisine to ["Uncategorized"], ingredients to [], and instructions to []. Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient (e.g. "chicken", "soy sauce", "garlic", "paneer"), display_text to the full measurement + prep, and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
In smart_tags, include 3-6 concise searchable lifestyle/cooking tags (examples: "Quick <15m", "One-Pan", "High-Protein", "Street Food", "Meal-Prep", "Spicy", "Kid-Friendly", "Comfort Food", "Air Fryer").
Also provide a realistic per-serving nutritional breakdown in nutrition_estimate (calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, servings).
Set platform strictly to "${platform}".

${rawText}`;

  const visionPrompt = `Inspect this Pinterest pin image carefully along with the metadata below.
If the image is a recipe infographic, handwritten recipe card, step-by-step collage, or plated dish with caption details, extract the full dish title, ingredients with measurements, and clear step-by-step cooking instructions (inferring realistic proportions/steps from visual cues + metadata if text on the image is brief).
IMPORTANT: If the image and metadata are NOT food/cooking/drink recipes (for example: outfits, fashion, inspirational quotes, interior decor, nails/makeup, travel scenery, memes), set is_recipe to false, cuisine to ["Uncategorized"], ingredients to [], and instructions to [], and put a brief note in flavor_profile (e.g., "Non-recipe pin: outfit / decor / quote"). Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient, display_text to measurement + prep, and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
In smart_tags, include 3-6 concise searchable lifestyle/cooking tags (examples: "Quick <15m", "One-Pan", "High-Protein", "Street Food", "Meal-Prep", "Spicy", "Kid-Friendly", "Comfort Food").
Also provide a realistic per-serving nutritional breakdown in nutrition_estimate (calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, servings).
Set platform strictly to "${platform}".

${rawText}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      is_recipe: {
        type: Type.BOOLEAN,
        description:
          "True if the video/image/text teaches or depicts a food/drink recipe; false for outfits, quotes, decor, memes, or non-recipe clips",
      },
      title: { type: Type.STRING, description: "Clean dish name without hashtags or emojis" },
      creator_name: {
        type: Type.STRING,
        description:
          "Creator channel name or @handle from metadata or caption if available, otherwise empty string",
      },
      platform: { type: Type.STRING, enum: ["instagram", "youtube", "pinterest"] },
      cuisine: { type: Type.ARRAY, items: { type: Type.STRING } },
      meal_type: { type: Type.ARRAY, items: { type: Type.STRING } },
      prep_time_minutes: { type: Type.INTEGER },
      difficulty: { type: Type.STRING, enum: ["Easy", "Medium", "Hard"] },
      equipment: { type: Type.ARRAY, items: { type: Type.STRING } },
      dietary_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
      smart_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
      ingredients: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            canonical_name: { type: Type.STRING },
            display_text: { type: Type.STRING },
            category: { type: Type.STRING },
          },
          required: ["canonical_name", "display_text", "category"],
        },
      },
      instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
      flavor_profile: {
        type: Type.STRING,
        description: "1-sentence taste and texture summary",
      },
      nutrition_estimate: {
        type: Type.OBJECT,
        properties: {
          calories: { type: Type.INTEGER },
          protein_g: { type: Type.INTEGER },
          carbs_g: { type: Type.INTEGER },
          fat_g: { type: Type.INTEGER },
          fiber_g: { type: Type.INTEGER },
          sugar_g: { type: Type.INTEGER },
          servings: { type: Type.INTEGER },
        },
        required: ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "servings"],
      },
    },
    required: [
      "is_recipe",
      "title",
      "creator_name",
      "platform",
      "cuisine",
      "meal_type",
      "prep_time_minutes",
      "difficulty",
      "equipment",
      "dietary_tags",
      "smart_tags",
      "ingredients",
      "instructions",
      "flavor_profile",
      "nutrition_estimate",
    ],
  };

  const systemInstruction =
    "You are SyncChef's multimodal culinary recipe extractor. Extract accurate ingredients, quantities, cooking steps, and smart tags from images, videos, transcripts, captions, and notes in structured JSON.";

  let response;
  try {
    if (shouldUseVideoUnderstanding && ytVideoId) {
      const watchUri = `https://www.youtube.com/watch?v=${ytVideoId}`;
      try {
        ({ response } = await generateContentWithModelFallback(ai, {
          contents: {
            parts: [
              { fileData: { fileUri: watchUri, mimeType: "video/mp4" } },
              { text: videoPrompt },
            ],
          },
          systemInstruction,
          responseSchema,
          lowLatency: true,
          timeoutMs: GEMINI_RECIPE_TIMEOUT_MS,
        }));
      } catch (videoErr) {
        // If multimodal YouTube URL ingestion fails for a restricted clip and we have text metadata, fall back to text prompt
        if (meta.title || meta.description || meta.transcript || hintTitle) {
          console.warn(
            "[Gemini] YouTube multimodal video extraction unavailable for this clip, falling back to text metadata.",
            videoErr instanceof Error ? videoErr.message : String(videoErr),
          );
          ({ response } = await generateContentWithModelFallback(ai, {
            contents: textPrompt,
            systemInstruction,
            responseSchema,
            lowLatency: true,
            timeoutMs: GEMINI_RECIPE_TIMEOUT_MS,
          }));
        } else {
          throw videoErr;
        }
      }
    } else if (pinterestVisionImage) {
      try {
        ({ response } = await generateContentWithModelFallback(ai, {
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: pinterestVisionImage.mimeType,
                  data: pinterestVisionImage.data,
                },
              },
              { text: visionPrompt },
            ],
          },
          systemInstruction,
          responseSchema,
          lowLatency: true,
          timeoutMs: GEMINI_RECIPE_TIMEOUT_MS,
        }));
      } catch (visionErr) {
        if (meta.title || meta.description || hintTitle || notes) {
          console.warn(
            "[Gemini] Pinterest Vision extraction failed, falling back to text metadata.",
            visionErr instanceof Error ? visionErr.message : String(visionErr),
          );
          ({ response } = await generateContentWithModelFallback(ai, {
            contents: textPrompt,
            systemInstruction,
            responseSchema,
            lowLatency: true,
            timeoutMs: GEMINI_RECIPE_TIMEOUT_MS,
          }));
        } else {
          throw visionErr;
        }
      }
    } else {
      ({ response } = await generateContentWithModelFallback(ai, {
        contents: textPrompt,
        systemInstruction,
        responseSchema,
        lowLatency: true,
        timeoutMs: GEMINI_RECIPE_TIMEOUT_MS,
      }));
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Gemini extraction failed: ${message}`);
  }

  const text = response.text?.trim();
  if (!text) {
    throw new Error("Gemini returned an empty response for this recipe.");
  }

  let parsed: Omit<ExtractedRecipe, "thumbnail_url" | "source_url" | "raw_text"> & {
    is_recipe?: boolean;
    creator_name?: string;
    nutrition_estimate?: Partial<NutritionEstimate>;
  };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    throw new Error("Failed to parse structured JSON from Gemini.");
  }

  const isRecipe = parsed.is_recipe !== false;
  const cleanDifficulty =
    parsed.difficulty === "Easy" || parsed.difficulty === "Medium" || parsed.difficulty === "Hard"
      ? parsed.difficulty
      : "Medium";

  const nut = parsed.nutrition_estimate;
  const nutritionEstimate: NutritionEstimate | undefined =
    isRecipe && nut && typeof nut.calories === "number"
      ? {
          calories: Math.max(20, Math.round(nut.calories)),
          protein_g: Math.max(0, Math.round(nut.protein_g ?? 0)),
          carbs_g: Math.max(0, Math.round(nut.carbs_g ?? 0)),
          fat_g: Math.max(0, Math.round(nut.fat_g ?? 0)),
          fiber_g: Math.max(0, Math.round(nut.fiber_g ?? 0)),
          sugar_g: Math.max(0, Math.round(nut.sugar_g ?? 0)),
          servings: Math.max(1, Math.round(nut.servings ?? 2)),
        }
      : undefined;

  const resolvedCreator =
    normalizeCreatorName(resolvedMetaAuthor) ??
    normalizeCreatorName(parsed.creator_name) ??
    undefined;
  const extraCollectionTags = isRecipe ? deriveCollectionTags(collectionTag) : [];
  const rawSmartTags = isRecipe
    ? normalizeSmartTags([
        ...(Array.isArray(parsed.smart_tags) ? parsed.smart_tags : []),
        ...extraCollectionTags,
      ])
    : [];
  const smartTags =
    isRecipe && rawSmartTags.length === 0
      ? normalizeSmartTags([
          ...(Array.isArray(parsed.cuisine) ? parsed.cuisine.slice(0, 1) : []),
          cleanDifficulty,
        ])
      : rawSmartTags;

  const finalRawText =
    nutritionEstimate || resolvedCreator || smartTags.length > 0 || isRecipe
      ? encodeRecipeMeta(rawText, {
          ...(nutritionEstimate ? { nutrition: nutritionEstimate } : {}),
          ...(resolvedCreator ? { creatorName: resolvedCreator } : {}),
          ...(smartTags.length > 0 ? { tags: smartTags } : {}),
          ...(isRecipe ? { aiTagged: true } : {}),
        })
      : rawText;

  const baseDietaryTags = Array.isArray(parsed.dietary_tags)
    ? parsed.dietary_tags.filter(Boolean)
    : [];
  const mergedDietaryTags = Array.from(new Set([...baseDietaryTags, ...extraCollectionTags]));

  return {
    ok: true,
    ...(params.skipNonRecipes && !isRecipe ? { skippedNonRecipe: true } : {}),
    recipe: {
      title: parsed.title?.trim() || hintTitle || meta.title || "Untitled Recipe",
      platform,
      ...(resolvedCreator ? { creator_name: resolvedCreator } : {}),
      ...(smartTags.length > 0 ? { smart_tags: smartTags } : {}),
      cuisine: isRecipe
        ? Array.isArray(parsed.cuisine)
          ? parsed.cuisine.filter(Boolean)
          : []
        : ["Uncategorized"],
      meal_type: Array.isArray(parsed.meal_type) ? parsed.meal_type.filter(Boolean) : [],
      prep_time_minutes:
        typeof parsed.prep_time_minutes === "number" && Number.isFinite(parsed.prep_time_minutes)
          ? Math.max(1, Math.round(parsed.prep_time_minutes))
          : 20,
      difficulty: cleanDifficulty,
      equipment: Array.isArray(parsed.equipment) ? parsed.equipment.filter(Boolean) : [],
      dietary_tags: mergedDietaryTags,
      ingredients:
        isRecipe && Array.isArray(parsed.ingredients)
          ? parsed.ingredients
              .filter((i) => i && i.display_text)
              .map((i) => ({
                canonical_name: (i.canonical_name || i.display_text).toLowerCase().trim(),
                display_text: i.display_text.trim(),
                category: i.category?.trim() || "Other",
              }))
          : [],
      instructions:
        isRecipe && Array.isArray(parsed.instructions)
          ? parsed.instructions.map((s) => String(s).trim()).filter(Boolean)
          : [],
      flavor_profile: isRecipe
        ? parsed.flavor_profile?.trim() || ""
        : "Recipe not detected in video (vlog or non-recipe clip)",
      thumbnail_url: resolvedThumbnailUrl,
      source_url: meta.finalUrl,
      raw_text: finalRawText,
    },
  };
}

export async function extractRecipeBatchServer(params: {
  items: Array<{
    url: string;
    notes?: string;
    hintTitle?: string;
    collectionTag?: string;
    clientThumbnailUrl?: string | null;
    clientAuthor?: string;
  }>;
  skipNonRecipes?: boolean;
}): Promise<{
  results: Array<{
    url: string;
    outcome: ExtractRecipeResult | ExtractRecipeErrorResult;
  }>;
}> {
  const bounded = params.items.slice(0, 2);
  const settled = await Promise.all(
    bounded.map(async (item) => {
      try {
        const outcome = await extractRecipeServer({
          url: item.url,
          ...(item.notes !== undefined ? { notes: item.notes } : {}),
          ...(item.hintTitle !== undefined ? { hintTitle: item.hintTitle } : {}),
          ...(item.collectionTag !== undefined ? { collectionTag: item.collectionTag } : {}),
          ...(item.clientThumbnailUrl !== undefined
            ? { clientThumbnailUrl: item.clientThumbnailUrl }
            : {}),
          ...(item.clientAuthor !== undefined ? { clientAuthor: item.clientAuthor } : {}),
          ...(params.skipNonRecipes !== undefined ? { skipNonRecipes: params.skipNonRecipes } : {}),
          allowSearchFallback: false,
        });
        return { url: item.url, outcome };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Extraction failed";
        return {
          url: item.url,
          outcome: {
            ok: false as const,
            blockedOrPrivate: false,
            failureReason: msg,
            error: msg,
          },
        };
      }
    }),
  );
  return { results: settled };
}

async function fetchYoutubePlaylistMetadataTitle(
  playlistId: string,
  apiKey: string,
): Promise<string | null> {
  try {
    const url = new URL("https://www.googleapis.com/youtube/v3/playlists");
    url.searchParams.set("part", "snippet");
    url.searchParams.set("id", playlistId);
    url.searchParams.set("key", apiKey);

    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      items?: Array<{ snippet?: { title?: string } }>;
    };
    const title = data.items?.[0]?.snippet?.title?.trim();
    return title || null;
  } catch {
    return null;
  }
}

function formatYoutubeApiError(status: number, body: unknown): string {
  const errObj =
    body && typeof body === "object"
      ? (body as { error?: { message?: string; errors?: Array<{ reason?: string }> } }).error
      : undefined;
  const reason = errObj?.errors?.[0]?.reason ?? "";
  const apiMessage = errObj?.message ?? "";

  if (status === 404 || reason === "playlistNotFound") {
    return "Playlist not found. Make sure the playlist is Public or Unlisted (not Private).";
  }
  if (reason === "playlistItemsNotAccessible" || reason === "forbidden") {
    return "This YouTube playlist is private or inaccessible. Set it to Unlisted or Public and try again.";
  }
  if (reason === "quotaExceeded" || reason === "dailyLimitExceeded") {
    return "YouTube Data API daily quota exceeded. Please try again later.";
  }
  if (
    reason === "keyInvalid" ||
    reason === "accessNotConfigured" ||
    apiMessage.toLowerCase().includes("api key not valid")
  ) {
    return "YouTube Data API key is invalid or YouTube Data API v3 is not enabled for this project.";
  }
  if (status === 400) {
    return "Invalid YouTube playlist request. Check that the playlist link is complete and valid.";
  }
  return `YouTube Data API request failed (HTTP ${status}).`;
}

async function fetchPlaylistViaYoutubeDataApi(
  playlistId: string,
  apiKey: string,
): Promise<PlaylistFetchResult> {
  const byId = new Map<string, PlaylistVideoEntry>();
  const titlePromise = fetchYoutubePlaylistMetadataTitle(playlistId, apiKey);

  let pageToken: string | null = null;
  const seenTokens = new Set<string>();
  const maxPages = 100; // Up to 5,000 videos (50 per page)

  for (let page = 0; page < maxPages; page++) {
    const endpoint = new URL("https://www.googleapis.com/youtube/v3/playlistItems");
    endpoint.searchParams.set("part", "snippet");
    endpoint.searchParams.set("maxResults", "50");
    endpoint.searchParams.set("playlistId", playlistId);
    endpoint.searchParams.set("key", apiKey);
    if (pageToken) {
      endpoint.searchParams.set("pageToken", pageToken);
    }

    let res: Response;
    try {
      res = await fetch(endpoint, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (err) {
      // Never leak full request URL (which contains ?key=...) in error messages
      const msg =
        err instanceof Error && err.name === "TimeoutError"
          ? "Timed out contacting YouTube Data API."
          : "Network error contacting YouTube Data API.";
      throw new Error(msg);
    }

    let jsonBody: unknown = null;
    try {
      jsonBody = await res.json();
    } catch {
      jsonBody = null;
    }

    if (!res.ok) {
      throw new Error(formatYoutubeApiError(res.status, jsonBody));
    }

    const parsedPage = parseYoutubeDataApiPlaylistItemsPage(jsonBody);
    for (const video of parsedPage.videos) {
      if (!byId.has(video.videoId)) {
        byId.set(video.videoId, video);
      }
    }

    if (!parsedPage.nextPageToken || seenTokens.has(parsedPage.nextPageToken)) {
      break;
    }
    seenTokens.add(parsedPage.nextPageToken);
    pageToken = parsedPage.nextPageToken;
  }

  const resolvedTitle = await titlePromise;
  const videos = Array.from(byId.values());
  if (videos.length === 0) {
    throw new Error(
      "No public videos found in this playlist. Make sure the playlist has videos and is Public or Unlisted (not Private).",
    );
  }

  return {
    playlistId,
    playlistTitle: resolvedTitle ?? "YouTube Playlist",
    videos,
  };
}

export async function fetchYoutubePlaylistServer(rawUrl: string): Promise<PlaylistFetchResult> {
  const { platform } = validateAndParseAllowedUrl(rawUrl);
  if (platform !== "youtube") {
    throw new Error("Please paste a valid YouTube playlist URL.");
  }

  const playlistId = extractYoutubePlaylistId(rawUrl);
  if (!playlistId) {
    throw new Error(
      "Could not find a playlist ID (?list=...) in that URL. Paste a YouTube playlist link.",
    );
  }

  // Prefer the official YouTube Data API v3 when YOUTUBE_API_KEY is configured;
  // fall back to HTML scraping only if YOUTUBE_API_KEY is missing.
  const youtubeApiKey = process.env["YOUTUBE_API_KEY"]?.trim();
  if (youtubeApiKey) {
    return fetchPlaylistViaYoutubeDataApi(playlistId, youtubeApiKey);
  }

  const byId = new Map<string, PlaylistVideoEntry>();
  let playlistTitle = "YouTube Playlist";

  // 1. Fetch full playlist HTML page (yields first ~100 videos + continuation token + Innertube config)
  const htmlRes = await safeFetchText(
    `https://www.youtube.com/playlist?list=${encodeURIComponent(playlistId)}`,
  );

  let continuationToken: string | null = null;
  let apiKey: string | null = null;
  let clientVersion = "2.20250101.00.00";

  if (htmlRes?.text) {
    const meta = extractMetaTags(htmlRes.text);
    if (meta.title) {
      playlistTitle = meta.title.replace(/\s*-\s*YouTube$/, "");
    }

    const innertube = extractInnertubeConfig(htmlRes.text);
    apiKey = innertube.apiKey;
    clientVersion = innertube.clientVersion;

    const dataStr = extractBalancedJson(htmlRes.text, "var ytInitialData =", 2_500_000);
    if (dataStr) {
      try {
        const parsedData: unknown = JSON.parse(dataStr);
        const page1 = extractPlaylistVideosAndContinuation(parsedData);
        for (const v of page1.videos) {
          if (!byId.has(v.videoId)) byId.set(v.videoId, v);
        }
        continuationToken = page1.continuationToken;
      } catch {
        // Fallback regex if JSON parse fails on malformed scripts
        const rendererRegex =
          /"playlistVideoRenderer"\s*:\s*\{\s*"videoId"\s*:\s*"([A-Za-z0-9_-]{6,20})"[\s\S]*?"title"\s*:\s*\{\s*"runs"\s*:\s*\[\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
        let m: RegExpExecArray | null;
        while ((m = rendererRegex.exec(dataStr)) !== null && byId.size < 2000) {
          const videoId = m[1];
          if (!videoId || byId.has(videoId)) continue;
          let title = `YouTube Video (${videoId})`;
          try {
            title = JSON.parse(`"${m[2]}"`) as string;
          } catch {
            title = m[2] ?? title;
          }
          byId.set(videoId, {
            videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title,
            thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          });
        }
      }
    }
  }

  // 2. Paginate remaining pages via YouTube Innertube /browse continuation API (100 videos per page)
  if (continuationToken && apiKey) {
    const seenTokens = new Set<string>();
    const maxPages = 40; // Supports playlists up to ~4,000 videos safely
    for (let page = 0; page < maxPages && continuationToken; page++) {
      if (seenTokens.has(continuationToken)) break;
      seenTokens.add(continuationToken);

      try {
        const browseUrl = `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}&prettyPrint=false`;
        const res = await fetch(browseUrl, {
          method: "POST",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Mozilla/5.0 (compatible; SyncChefBot/1.0; +https://syncchef.app)",
            "Accept-Language": "en-US,en;q=0.9",
          },
          body: JSON.stringify({
            context: {
              client: {
                clientName: "WEB",
                clientVersion,
                hl: "en",
                gl: "US",
              },
            },
            continuation: continuationToken,
          }),
        });

        if (!res.ok) break;
        const jsonData: unknown = await res.json();
        const nextPage = extractPlaylistVideosAndContinuation(jsonData);
        let addedOnPage = 0;
        for (const v of nextPage.videos) {
          if (!byId.has(v.videoId)) {
            byId.set(v.videoId, v);
            addedOnPage++;
          }
        }
        if (addedOnPage === 0 && !nextPage.continuationToken) break;
        continuationToken = nextPage.continuationToken;
      } catch {
        break;
      }
    }
  }

  // 3. Fallback / supplement from Atom RSS feed if HTML page yielded 0 videos
  if (byId.size === 0) {
    const rssUrl = `https://www.youtube.com/feeds/videos.xml?playlist_id=${encodeURIComponent(playlistId)}`;
    try {
      const rssRes = await fetch(rssUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (rssRes.ok) {
        const xml = await rssRes.text();
        const feedTitleMatch = xml.match(/<title>([^<]+)<\/title>/);
        if (feedTitleMatch?.[1]) {
          playlistTitle = decodeHtmlEntities(feedTitleMatch[1]).trim();
        }
        const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
        for (const entry of entries) {
          const idMatch = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
          const titleMatch = entry.match(/<title>([^<]+)<\/title>/);
          const videoId = idMatch?.[1]?.trim();
          if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) continue;
          byId.set(videoId, {
            videoId,
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: titleMatch?.[1]
              ? decodeHtmlEntities(titleMatch[1]).trim()
              : `YouTube Video (${videoId})`,
            thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          });
        }
      }
    } catch {
      // ignore RSS fallback error
    }
  }

  const videos = Array.from(byId.values());
  if (videos.length === 0) {
    throw new Error(
      "No videos found in this playlist. Make sure the playlist is Public or Unlisted (not Private).",
    );
  }

  return {
    playlistId,
    playlistTitle,
    videos,
  };
}

// Re-export helpers used purely in server checks if needed
export { extractInstagramCode, extractPinterestPinId };

export interface VaultRecipeSummary {
  id: string;
  title: string;
  platform: string;
  cuisine: string[];
  meal_type: string[];
  prep_time_minutes: number | null;
  difficulty: string | null;
  equipment: string[];
  dietary_tags: string[];
  flavor_profile: string | null;
  ingredients: string[];
}

export interface VaultAiSearchResult {
  matchingIds: string[];
  summary: string;
}

export async function searchVaultAiServer(params: {
  query: string;
  recipes: VaultRecipeSummary[];
}): Promise<VaultAiSearchResult> {
  const query = params.query.trim();
  if (!query) {
    return {
      matchingIds: params.recipes.map((r) => r.id),
      summary: "Showing all recipes in your vault.",
    };
  }
  if (params.recipes.length === 0) {
    return {
      matchingIds: [],
      summary: "Your vault doesn't have any saved recipes yet.",
    };
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));

  const prompt = `User query: "${query}"

Saved recipes in the user's vault (JSON):
${JSON.stringify(params.recipes)}

Instructions:
1. Carefully check ALL constraints in the user's query:
   - Ingredients (match against "ingredients" canonical names and title; handle plural/singular naturally).
   - Negative constraints (e.g. "without an oven", "no dairy", "under 20 minutes" -> prep_time_minutes <= 20).
   - Cuisine, meal_type, equipment, dietary_tags, difficulty, and flavor_profile.
2. Return ONLY the "id" values of recipes that genuinely satisfy the user's query in "matchingIds". If none match, return an empty array [].
3. Write a short, friendly 1-sentence "summary" explaining why those recipes matched (or politely noting that nothing in the vault matched all constraints).`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's hyper-specific recipe vault search assistant. Match natural language queries accurately against the user's saved recipe catalog.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        matchingIds: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Exact recipe IDs from the provided vault JSON that match all constraints",
        },
        summary: {
          type: Type.STRING,
          description: "Friendly 1-sentence summary of the matched results",
        },
      },
      required: ["matchingIds", "summary"],
    },
  });

  const text = response.text?.trim();
  if (!text) {
    throw new Error("Gemini returned an empty search response.");
  }

  const parsed = JSON.parse(text) as { matchingIds?: unknown; summary?: unknown };
  const matchingIds = Array.isArray(parsed.matchingIds)
    ? parsed.matchingIds.filter((id): id is string => typeof id === "string" && validIds.has(id))
    : [];

  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : matchingIds.length > 0
        ? `Found ${matchingIds.length} matching recipe${matchingIds.length === 1 ? "" : "s"} in your vault.`
        : "No recipes in your vault matched all criteria.";

  return { matchingIds, summary };
}

export interface IngredientSubstituteOption {
  name: string;
  ratio: string;
  note: string;
}

export async function suggestIngredientSwapsServer(params: {
  dishTitle: string;
  cuisine: string[];
  ingredientDisplayText: string;
  canonicalName: string;
  dietaryTags: string[];
}): Promise<{ substitutes: IngredientSubstituteOption[] }> {
  const ai = getGeminiClient();
  const prompt = `Dish: "${params.dishTitle}"
Cuisine: ${params.cuisine.join(", ") || "General"}
Dietary tags: ${params.dietaryTags.join(", ") || "None"}
Ingredient to replace: "${params.ingredientDisplayText}" (base ingredient: "${params.canonicalName}")

Suggest the 3 best pantry substitutes for this exact ingredient in the context of this specific dish.
For each substitute provide:
- name: clear substitute name
- ratio: exact ratio/quantity adjustment relative to "${params.ingredientDisplayText}"
- note: 1 short sentence explaining flavor/texture impact in this dish.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary substitution chef. Provide practical, kitchen-accurate pantry swaps with exact measurement ratios.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        substitutes: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              ratio: { type: Type.STRING },
              note: { type: Type.STRING },
            },
            required: ["name", "ratio", "note"],
          },
        },
      },
      required: ["substitutes"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty substitution response.");
  const parsed = JSON.parse(text) as { substitutes?: IngredientSubstituteOption[] };
  return {
    substitutes: Array.isArray(parsed.substitutes) ? parsed.substitutes.slice(0, 3) : [],
  };
}

export async function estimateRecipeNutritionServer(params: {
  title: string;
  ingredients: string[];
  servingsHint?: number;
}): Promise<NutritionEstimate> {
  const ai = getGeminiClient();
  const prompt = `Recipe: "${params.title}"
Ingredients:
${params.ingredients.map((i) => `- ${i}`).join("\n")}
${params.servingsHint ? `Estimated servings: ${params.servingsHint}` : ""}

Calculate a realistic per-serving nutritional estimate (calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, servings).`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary nutrition analyst. Estimate realistic per-serving calories, protein, carbs, fat, fiber, and sugar in grams.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        calories: { type: Type.INTEGER },
        protein_g: { type: Type.INTEGER },
        carbs_g: { type: Type.INTEGER },
        fat_g: { type: Type.INTEGER },
        fiber_g: { type: Type.INTEGER },
        sugar_g: { type: Type.INTEGER },
        servings: { type: Type.INTEGER },
      },
      required: ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "servings"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty nutrition response.");
  const parsed = JSON.parse(text) as Partial<NutritionEstimate>;
  return {
    calories: Math.max(20, Math.round(parsed.calories ?? 350)),
    protein_g: Math.max(0, Math.round(parsed.protein_g ?? 15)),
    carbs_g: Math.max(0, Math.round(parsed.carbs_g ?? 35)),
    fat_g: Math.max(0, Math.round(parsed.fat_g ?? 12)),
    fiber_g: Math.max(0, Math.round(parsed.fiber_g ?? 4)),
    sugar_g: Math.max(0, Math.round(parsed.sugar_g ?? 5)),
    servings: Math.max(1, Math.round(parsed.servings ?? params.servingsHint ?? 2)),
  };
}

export interface HealthyTwistResult {
  headline: string;
  macroImpact: string;
  swaps: Array<{
    original: string;
    upgraded: string;
    reason: string;
  }>;
  tip: string;
}

export async function suggestHealthyTwistServer(params: {
  title: string;
  ingredients: string[];
  instructions: string[];
  dietaryTags: string[];
}): Promise<HealthyTwistResult> {
  const ai = getGeminiClient();
  const prompt = `Recipe: "${params.title}"
Dietary tags: ${params.dietaryTags.join(", ") || "None"}
Ingredients:
${params.ingredients.map((i) => `- ${i}`).join("\n")}
Steps:
${params.instructions.map((s, idx) => `${idx + 1}. ${s}`).join("\n")}

Suggest realistic, delicious modifications to boost protein and/or cut excess sugar, refined carbs, oil, or sodium while keeping the dish authentic and crave-worthy.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's healthy culinary optimizer. Suggest practical high-protein or lighter ingredient swaps that preserve great flavor.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        headline: { type: Type.STRING },
        macroImpact: { type: Type.STRING },
        swaps: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              original: { type: Type.STRING },
              upgraded: { type: Type.STRING },
              reason: { type: Type.STRING },
            },
            required: ["original", "upgraded", "reason"],
          },
        },
        tip: { type: Type.STRING },
      },
      required: ["headline", "macroImpact", "swaps", "tip"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty response for healthy modifications.");
  const parsed = JSON.parse(text) as HealthyTwistResult;
  return {
    headline: parsed.headline || "High-Protein & Balanced Upgrade",
    macroImpact: parsed.macroImpact || "Higher protein and lighter sodium/sugar profile",
    swaps: Array.isArray(parsed.swaps) ? parsed.swaps.slice(0, 5) : [],
    tip: parsed.tip || "",
  };
}

export interface DishPairingSuggestion {
  name: string;
  category: string;
  whyItWorks: string;
  keywords: string[];
}

export async function suggestPairingsServer(params: {
  title: string;
  cuisine: string[];
  flavorProfile: string;
  ingredients: string[];
  dietaryTags: string[];
}): Promise<{ pairings: DishPairingSuggestion[] }> {
  const ai = getGeminiClient();
  const prompt = `Dish: "${params.title}"
Cuisine: ${params.cuisine.join(", ") || "General"}
Flavor profile: ${params.flavorProfile || "Balanced"}
Dietary tags: ${params.dietaryTags.join(", ") || "None"}
Main ingredients: ${params.ingredients.slice(0, 12).join(", ")}

Suggest 3 ideal complementary dips, chutneys, side dishes, breads, or drinks to serve alongside this exact dish.
For each pairing provide:
- name: concise name of the side, dip, chutney, bread, or drink (e.g., "Mint Cilantro Chutney", "Garlic Butter Naan", "Cucumber Raita")
- category: one of "Dip / Chutney", "Side Dish", "Bread / Grain", or "Drink"
- whyItWorks: 1 crisp sentence explaining why the flavor and texture pairing elevates the main dish
- keywords: 2-4 lowercase search words (e.g., ["mint", "chutney", "cilantro"]) for matching against saved recipes.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary pairing sommelier and side-dish expert. Recommend authentic, delicious dips, chutneys, sides, breads, or drinks that pair harmoniously with the main dish.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        pairings: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              category: { type: Type.STRING },
              whyItWorks: { type: Type.STRING },
              keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["name", "category", "whyItWorks", "keywords"],
          },
        },
      },
      required: ["pairings"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty pairing response.");
  const parsed = JSON.parse(text) as { pairings?: DishPairingSuggestion[] };
  return {
    pairings: Array.isArray(parsed.pairings) ? parsed.pairings.slice(0, 3) : [],
  };
}

// ============================================================================
// UPGRADE PACK 4: CRAVING DECODER, FLAVOR BOOSTER, FUSION LAB, PREP BLUEPRINT
// ============================================================================

export interface CravingMatchItem {
  id: string;
  cravingNote: string;
}

export interface CravingDecodeResult {
  matches: CravingMatchItem[];
  summary: string;
}

export async function decodeCravingAiServer(params: {
  query: string;
  recipes: VaultRecipeSummary[];
}): Promise<CravingDecodeResult> {
  const query = params.query.trim();
  if (!query || params.recipes.length === 0) {
    return {
      matches: [],
      summary: "Describe a texture, mood, or flavor craving to match your vault.",
    };
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));

  const prompt = `User craving / sensory mood: "${query}"

Saved recipes in the user's vault (JSON):
${JSON.stringify(params.recipes)}

Instructions:
1. Decode the sensory craving (textures like crispy/creamy/crunchy, flavor profile like spicy/tangy/umami/smoky/sweet, comfort vibe, cooking time, or occasion like midnight snack or cozy rainy evening).
2. Select ONLY the recipes from the vault JSON that genuinely satisfy this craving. Order best matches first.
3. For each matched recipe, write a crisp, appetizing 1-sentence "cravingNote" explaining specifically why it hits this craving (e.g., "Shatteringly crisp edges tossed in fiery garlic chili oil and bright lime.").
4. Write a short 1-sentence "summary" of what matched.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's Craving Decoder. Translate sensory moods, textures, spice desires, and comfort vibes into exact matches from the user's recipe catalog.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        matches: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              cravingNote: { type: Type.STRING },
            },
            required: ["id", "cravingNote"],
          },
        },
        summary: { type: Type.STRING },
      },
      required: ["matches", "summary"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty craving decoder response.");

  const parsed = JSON.parse(text) as {
    matches?: Array<{ id?: unknown; cravingNote?: unknown }>;
    summary?: unknown;
  };

  const seen = new Set<string>();
  const matches: CravingMatchItem[] = [];
  if (Array.isArray(parsed.matches)) {
    for (const item of parsed.matches) {
      if (typeof item.id !== "string" || !validIds.has(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      matches.push({
        id: item.id,
        cravingNote:
          typeof item.cravingNote === "string" && item.cravingNote.trim()
            ? item.cravingNote.trim()
            : "Hits the flavor & texture notes you're craving.",
      });
    }
  }

  const summary =
    typeof parsed.summary === "string" && parsed.summary.trim()
      ? parsed.summary.trim()
      : matches.length > 0
        ? `Decoded ${matches.length} recipe${matches.length === 1 ? "" : "s"} matching "${query}".`
        : `No saved recipes matched the craving "${query}".`;

  return { matches, summary };
}

export interface NaturalFlavorUpgrade {
  booster: string;
  category: string;
  whenToAdd: string;
  effect: string;
}

export interface BoostFlavorResult {
  headline: string;
  upgrades: NaturalFlavorUpgrade[];
}

export async function boostFlavorNaturallyServer(params: {
  title: string;
  cuisine: string[];
  flavorProfile: string;
  ingredients: string[];
  instructions: string[];
}): Promise<BoostFlavorResult> {
  const ai = getGeminiClient();
  const prompt = `Dish: "${params.title}"
Cuisine: ${params.cuisine.join(", ") || "General"}
Current Flavor Profile: ${params.flavorProfile || "Balanced"}
Ingredients:
${params.ingredients.map((i) => `- ${i}`).join("\n")}
Steps:
${params.instructions.map((s, idx) => `${idx + 1}. ${s}`).join("\n")}

Suggest 4 natural culinary punch upgrades that maximize aroma, brightness, depth, and texture WITHOUT relying on extra refined sugar, heavy cream, or excess table salt/sodium.
Focus on real chef techniques: dry-toasted whole spices (cumin, coriander, Sichuan peppercorn), bright acids (fresh lime juice, amchur, rice vinegar, lemon zest), aromatic tempering/infused oils (charred scallion oil, garlic-chili tadka), natural umami finishers (miso, nutritional yeast, toasted sesame, mushroom powder), or fresh herb/crunch toppers.
For each upgrade provide:
- booster: concise name (e.g., "Toasted Cumin & Lime Zest Finish")
- category: one of "Aromatic", "Acid", "Spice", "Texture", or "Umami"
- whenToAdd: exact timing in the cook (e.g., "Off-heat right before plating")
- effect: 1 crisp sentence describing the taste upgrade.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's natural flavor architect. Elevate dishes using aromatics, acids, toasted spices, natural umami, and texture contrast without excess sugar or heavy sodium.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        headline: { type: Type.STRING },
        upgrades: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              booster: { type: Type.STRING },
              category: { type: Type.STRING },
              whenToAdd: { type: Type.STRING },
              effect: { type: Type.STRING },
            },
            required: ["booster", "category", "whenToAdd", "effect"],
          },
        },
      },
      required: ["headline", "upgrades"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty flavor booster response.");
  const parsed = JSON.parse(text) as Partial<BoostFlavorResult>;
  return {
    headline: parsed.headline?.trim() || "Natural Aromatic, Acid & Spice Punch",
    upgrades: Array.isArray(parsed.upgrades) ? parsed.upgrades.slice(0, 4) : [],
  };
}

export interface FusionRecipeSummaryInput {
  id: string;
  title: string;
  platform: Platform;
  source_url: string;
  thumbnail_url: string | null;
  cuisine: string[];
  meal_type: string[];
  prep_time_minutes: number | null;
  difficulty: string | null;
  equipment: string[];
  dietary_tags: string[];
  flavor_profile: string | null;
  ingredients: string[];
  instructions: string[];
}

export interface FusionMashupResult {
  fusionConcept: string;
  recipe: ExtractedRecipe;
}

export async function fuseRecipesServer(params: {
  recipeA: FusionRecipeSummaryInput;
  recipeB: FusionRecipeSummaryInput;
}): Promise<FusionMashupResult> {
  const ai = getGeminiClient();

  const prompt = `Fuse these two saved recipes into ONE cohesive, creative, genuinely delicious kitchen-tested fusion dish:

RECIPE A: "${params.recipeA.title}" (${params.recipeA.cuisine.join(", ") || "Global"})
Flavor: ${params.recipeA.flavor_profile || "Balanced"}
Ingredients: ${params.recipeA.ingredients.join(", ")}
Steps: ${params.recipeA.instructions.slice(0, 6).join(" | ")}

RECIPE B: "${params.recipeB.title}" (${params.recipeB.cuisine.join(", ") || "Global"})
Flavor: ${params.recipeB.flavor_profile || "Balanced"}
Ingredients: ${params.recipeB.ingredients.join(", ")}
Steps: ${params.recipeB.instructions.slice(0, 6).join(" | ")}

Requirements:
- Invent an appetizing fusion dish title (e.g., "Butter Chicken Ramen", "Crispy Paneer Tacos with Mint Chimichurri").
- Write a 1-2 sentence "fusionConcept" explaining how the soul/techniques of both dishes combine harmoniously.
- Provide a complete, well-proportioned ingredient list (canonical_name, display_text with realistic quantities, and category from Protein/Produce/Dairy/Grain/Pantry/Spice/Bakery/Other).
- Provide clear, numbered-free step-by-step instructions combining both techniques seamlessly.
- Include realistic cuisine tags (e.g. ["Fusion", ...]), meal_type, prep_time_minutes, difficulty, equipment, dietary_tags, flavor_profile, and per-serving nutrition_estimate.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's Fusion Mashup Lab chef. Combine two distinct dishes into a single balanced, restaurant-worthy fusion recipe with accurate proportions and logical cooking steps.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        fusionConcept: { type: Type.STRING },
        title: { type: Type.STRING },
        cuisine: { type: Type.ARRAY, items: { type: Type.STRING } },
        meal_type: { type: Type.ARRAY, items: { type: Type.STRING } },
        prep_time_minutes: { type: Type.INTEGER },
        difficulty: { type: Type.STRING, enum: ["Easy", "Medium", "Hard"] },
        equipment: { type: Type.ARRAY, items: { type: Type.STRING } },
        dietary_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
        ingredients: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              canonical_name: { type: Type.STRING },
              display_text: { type: Type.STRING },
              category: { type: Type.STRING },
            },
            required: ["canonical_name", "display_text", "category"],
          },
        },
        instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
        flavor_profile: { type: Type.STRING },
        nutrition_estimate: {
          type: Type.OBJECT,
          properties: {
            calories: { type: Type.INTEGER },
            protein_g: { type: Type.INTEGER },
            carbs_g: { type: Type.INTEGER },
            fat_g: { type: Type.INTEGER },
            servings: { type: Type.INTEGER },
          },
          required: ["calories", "protein_g", "carbs_g", "fat_g", "servings"],
        },
      },
      required: [
        "fusionConcept",
        "title",
        "cuisine",
        "meal_type",
        "prep_time_minutes",
        "difficulty",
        "equipment",
        "dietary_tags",
        "ingredients",
        "instructions",
        "flavor_profile",
        "nutrition_estimate",
      ],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty fusion recipe response.");

  const parsed = JSON.parse(text) as {
    fusionConcept?: string;
    title?: string;
    cuisine?: string[];
    meal_type?: string[];
    prep_time_minutes?: number;
    difficulty?: "Easy" | "Medium" | "Hard";
    equipment?: string[];
    dietary_tags?: string[];
    ingredients?: ExtractedIngredient[];
    instructions?: string[];
    flavor_profile?: string;
    nutrition_estimate?: Partial<NutritionEstimate>;
  };

  const baseNote =
    `Fusion Mashup Lab: "${params.recipeA.title}" × "${params.recipeB.title}". ${parsed.fusionConcept ?? ""}`.trim();
  const nut = parsed.nutrition_estimate;
  const nutritionEstimate: NutritionEstimate | undefined =
    nut && typeof nut.calories === "number"
      ? {
          calories: Math.max(50, Math.round(nut.calories)),
          protein_g: Math.max(0, Math.round(nut.protein_g ?? 0)),
          carbs_g: Math.max(0, Math.round(nut.carbs_g ?? 0)),
          fat_g: Math.max(0, Math.round(nut.fat_g ?? 0)),
          servings: Math.max(1, Math.round(nut.servings ?? 2)),
        }
      : undefined;

  const rawText = nutritionEstimate
    ? encodeRecipeMeta(baseNote, { nutrition: nutritionEstimate })
    : baseNote;

  const cleanDifficulty =
    parsed.difficulty === "Easy" || parsed.difficulty === "Medium" || parsed.difficulty === "Hard"
      ? parsed.difficulty
      : "Medium";

  return {
    fusionConcept:
      parsed.fusionConcept?.trim() ||
      `Combines the flavors of ${params.recipeA.title} and ${params.recipeB.title}.`,
    recipe: {
      title: parsed.title?.trim() || `${params.recipeA.title} × ${params.recipeB.title} Fusion`,
      platform: params.recipeA.platform,
      source_url: params.recipeA.source_url,
      thumbnail_url: params.recipeA.thumbnail_url || params.recipeB.thumbnail_url || null,
      cuisine:
        Array.isArray(parsed.cuisine) && parsed.cuisine.length > 0
          ? parsed.cuisine.filter(Boolean)
          : ["Fusion"],
      meal_type:
        Array.isArray(parsed.meal_type) && parsed.meal_type.length > 0
          ? parsed.meal_type.filter(Boolean)
          : ["Dinner"],
      prep_time_minutes:
        typeof parsed.prep_time_minutes === "number" && Number.isFinite(parsed.prep_time_minutes)
          ? Math.max(5, Math.round(parsed.prep_time_minutes))
          : 30,
      difficulty: cleanDifficulty,
      equipment: Array.isArray(parsed.equipment) ? parsed.equipment.filter(Boolean) : [],
      dietary_tags: Array.isArray(parsed.dietary_tags) ? parsed.dietary_tags.filter(Boolean) : [],
      ingredients: Array.isArray(parsed.ingredients)
        ? parsed.ingredients
            .filter((i) => i && i.display_text)
            .map((i) => ({
              canonical_name: (i.canonical_name || i.display_text).toLowerCase().trim(),
              display_text: i.display_text.trim(),
              category: i.category?.trim() || "Other",
            }))
        : [],
      instructions: Array.isArray(parsed.instructions)
        ? parsed.instructions.map((s) => String(s).trim()).filter(Boolean)
        : [],
      flavor_profile: parsed.flavor_profile?.trim() || "Bold fusion flavor",
      raw_text: rawText,
    },
  };
}

export interface PrepBlueprintStep {
  stepNumber: number;
  phase: string;
  task: string;
  recipesCovered: string[];
}

export interface MasterPrepBlueprintResult {
  blueprintTitle: string;
  timeSavedSummary: string;
  choppingBatch: string[];
  marinatingAndSoaking: string[];
  saucesAndSpiceBases: string[];
  unifiedSequence: PrepBlueprintStep[];
}

export async function generateMasterPrepBlueprintServer(params: {
  recipes: Array<{
    title: string;
    prepTimeMinutes: number | null;
    ingredients: string[];
    instructions: string[];
  }>;
}): Promise<MasterPrepBlueprintResult> {
  if (params.recipes.length === 0) {
    throw new Error("Select or add at least one recipe to build a Master Prep Blueprint.");
  }

  const ai = getGeminiClient();
  const prompt = `Recipes to batch-prep together (${params.recipes.length} dishes):
${params.recipes
  .map(
    (r, idx) => `${idx + 1}. "${r.title}" (${r.prepTimeMinutes ?? 25} min)
   Ingredients: ${r.ingredients.join(", ")}
   Key steps: ${r.instructions.slice(0, 6).join(" | ")}`,
  )
  .join("\n\n")}

Create a smart, time-saving "Master Prep Blueprint" so the cook preps all overlapping aromatics, chopping, marinades, soaking, and make-ahead sauces in one efficient kitchen session.
Rules:
- Merge shared ingredients across dishes (e.g. if 3 recipes need minced garlic or diced onions, combine them into one chopping batch and note which dishes each portion goes to).
- Group into 3 prep buckets:
  - choppingBatch: unified vegetable, herb, garlic/ginger/onion cutting tasks with total amounts & dish labels
  - marinatingAndSoaking: proteins to marinate, lentils/rice/grains to soak, or dough/batter resting tasks
  - saucesAndSpiceBases: shared spice mixes, pastes, dressings, or sauces to whisk/blend upfront
- Create a logical ordered "unifiedSequence" (5-10 steps) showing the fastest chronological prep order (longest marinades/soaks first, then sauces, then dry-then-wet chopping).`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's mise-en-place prep strategist. Organize multiple recipes into one streamlined, overlapping prep workflow that saves chopping and cleanup time.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        blueprintTitle: { type: Type.STRING },
        timeSavedSummary: { type: Type.STRING },
        choppingBatch: { type: Type.ARRAY, items: { type: Type.STRING } },
        marinatingAndSoaking: { type: Type.ARRAY, items: { type: Type.STRING } },
        saucesAndSpiceBases: { type: Type.ARRAY, items: { type: Type.STRING } },
        unifiedSequence: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              stepNumber: { type: Type.INTEGER },
              phase: { type: Type.STRING },
              task: { type: Type.STRING },
              recipesCovered: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["stepNumber", "phase", "task", "recipesCovered"],
          },
        },
      },
      required: [
        "blueprintTitle",
        "timeSavedSummary",
        "choppingBatch",
        "marinatingAndSoaking",
        "saucesAndSpiceBases",
        "unifiedSequence",
      ],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty prep blueprint.");
  const parsed = JSON.parse(text) as Partial<MasterPrepBlueprintResult>;

  return {
    blueprintTitle:
      parsed.blueprintTitle?.trim() ||
      `Master Prep Blueprint (${params.recipes.length} ${params.recipes.length === 1 ? "Recipe" : "Recipes"})`,
    timeSavedSummary:
      parsed.timeSavedSummary?.trim() ||
      "Batched shared aromatics, marinades, and sauces into one prep pass.",
    choppingBatch: Array.isArray(parsed.choppingBatch) ? parsed.choppingBatch.filter(Boolean) : [],
    marinatingAndSoaking: Array.isArray(parsed.marinatingAndSoaking)
      ? parsed.marinatingAndSoaking.filter(Boolean)
      : [],
    saucesAndSpiceBases: Array.isArray(parsed.saucesAndSpiceBases)
      ? parsed.saucesAndSpiceBases.filter(Boolean)
      : [],
    unifiedSequence: Array.isArray(parsed.unifiedSequence)
      ? parsed.unifiedSequence.map((s, idx) => ({
          stepNumber: typeof s.stepNumber === "number" ? s.stepNumber : idx + 1,
          phase: s.phase || "Prep",
          task: s.task || "",
          recipesCovered: Array.isArray(s.recipesCovered) ? s.recipesCovered.filter(Boolean) : [],
        }))
      : [],
  };
}

// ============================================================================
// UPGRADE PACK 6: COMPARE VERSIONS & FEAST PLANNER
// ============================================================================

export interface CompareVersionRecipeInput {
  id: string;
  title: string;
  platform: string;
  creatorName: string | null;
  prepTimeMinutes: number | null;
  difficulty: string | null;
  equipment: string[];
  flavorProfile: string | null;
  ingredients: string[];
  instructions: string[];
}

export interface ComparedVersionEntry {
  id: string;
  title: string;
  prepTimeLabel: string;
  keyIngredientDifferences: string;
  cookingTechnique: string;
  effortLevel: string;
  bestFor: string;
}

export interface VersionComparisonResult {
  dishTopic: string;
  verdictSummary: string;
  sharedCoreIngredients: string[];
  versions: ComparedVersionEntry[];
}

export async function compareRecipeVersionsServer(params: {
  dishTopic?: string;
  recipes: CompareVersionRecipeInput[];
}): Promise<VersionComparisonResult> {
  if (params.recipes.length < 2) {
    throw new Error("Select at least 2 saved versions of a dish to compare.");
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));

  const prompt = `Compare these ${params.recipes.length} saved versions of "${params.dishTopic || params.recipes[0]?.title}" side by side so the home cook can pick the best version to cook tonight:

${params.recipes
  .map(
    (r, idx) => `VERSION ${idx + 1} (id: "${r.id}"):
- Title: ${r.title}
- Source: ${r.platform}${r.creatorName ? ` by ${r.creatorName}` : ""}
- Prep Time: ${r.prepTimeMinutes ?? "Unknown"} min | Difficulty: ${r.difficulty ?? "Medium"}
- Equipment: ${r.equipment.join(", ") || "Standard cookware"}
- Flavor Profile: ${r.flavorProfile || "Not specified"}
- Ingredients: ${r.ingredients.join(", ")}
- Key Steps: ${r.instructions.slice(0, 6).join(" | ")}`,
  )
  .join("\n\n")}

Provide:
- dishTopic: clean dish name (e.g., "Chili Oil Noodles")
- verdictSummary: 1-2 crisp sentences comparing the versions overall (which is faster, richer, crispier, or more authentic)
- sharedCoreIngredients: 3-6 base ingredients common across all versions
- versions: array with one entry per recipe (using exact "id" values above), contrasting:
  - prepTimeLabel (e.g., "12 min · Quick Pantry")
  - keyIngredientDifferences (concise bullet-like phrase noting unique additions or omissions vs the other versions)
  - cookingTechnique (method contrast, e.g., "Hot-oil bloom over aromatics vs slow simmered chili paste")
  - effortLevel (e.g., "Low cleanup · 1 bowl" or "Medium · Multiple pans")
  - bestFor (short recommendation, e.g., "Best for a 10-minute late-night spicy fix")`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary editor comparing multiple saved versions of the same dish side by side with clear, practical kitchen trade-offs.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        dishTopic: { type: Type.STRING },
        verdictSummary: { type: Type.STRING },
        sharedCoreIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
        versions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              title: { type: Type.STRING },
              prepTimeLabel: { type: Type.STRING },
              keyIngredientDifferences: { type: Type.STRING },
              cookingTechnique: { type: Type.STRING },
              effortLevel: { type: Type.STRING },
              bestFor: { type: Type.STRING },
            },
            required: [
              "id",
              "title",
              "prepTimeLabel",
              "keyIngredientDifferences",
              "cookingTechnique",
              "effortLevel",
              "bestFor",
            ],
          },
        },
      },
      required: ["dishTopic", "verdictSummary", "sharedCoreIngredients", "versions"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty version comparison response.");

  const parsed = JSON.parse(text) as Partial<VersionComparisonResult>;
  const parsedVersions = Array.isArray(parsed.versions)
    ? parsed.versions.filter((v) => v && typeof v.id === "string" && validIds.has(v.id))
    : [];

  const versionsById = new Map(parsedVersions.map((v) => [v.id, v]));
  const orderedVersions: ComparedVersionEntry[] = params.recipes.map((r) => {
    const v = versionsById.get(r.id);
    return {
      id: r.id,
      title: v?.title?.trim() || r.title,
      prepTimeLabel:
        v?.prepTimeLabel?.trim() ||
        (r.prepTimeMinutes != null ? `${r.prepTimeMinutes} min` : r.difficulty || "Standard"),
      keyIngredientDifferences:
        v?.keyIngredientDifferences?.trim() || r.ingredients.slice(0, 5).join(", "),
      cookingTechnique:
        v?.cookingTechnique?.trim() || r.equipment.join(", ") || "Standard stovetop preparation",
      effortLevel: v?.effortLevel?.trim() || r.difficulty || "Medium",
      bestFor: v?.bestFor?.trim() || r.flavorProfile || "Balanced everyday version",
    };
  });

  return {
    dishTopic: parsed.dishTopic?.trim() || params.dishTopic || params.recipes[0]!.title,
    verdictSummary:
      parsed.verdictSummary?.trim() ||
      `Side-by-side breakdown of ${params.recipes.length} saved versions.`,
    sharedCoreIngredients: Array.isArray(parsed.sharedCoreIngredients)
      ? parsed.sharedCoreIngredients.filter(Boolean).slice(0, 8)
      : [],
    versions: orderedVersions,
  };
}

export interface FeastPlannerRecipeSummary extends VaultRecipeSummary {
  servings?: number | null | undefined;
}

export interface FeastCourseSelection {
  course: "Starter" | "Main" | "Side" | "Dessert / Drink";
  recipeId: string;
  whyItFits: string;
  recommendedMultiplier: number;
}

export interface FeastPlanResult {
  menuTitle: string;
  hostNotes: string;
  courses: FeastCourseSelection[];
}

export async function planFeastMenuServer(params: {
  guestCount: number;
  vibe: string;
  recipes: FeastPlannerRecipeSummary[];
}): Promise<FeastPlanResult> {
  if (params.recipes.length === 0) {
    throw new Error("Save a few recipes in your vault first so SyncChef can curate your feast.");
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));
  const recipeById = new Map(params.recipes.map((r) => [r.id, r]));

  const prompt = `Guest count: ${params.guestCount} guests
Hosting vibe / occasion: "${params.vibe.trim() || "Balanced crowd-pleasing dinner night"}"

Saved recipes available in the user's vault (JSON):
${JSON.stringify(params.recipes)}

Instructions:
1. Curate a balanced multi-course feast menu STRICTLY using ONLY recipe IDs from the provided vault JSON above.
2. Aim for up to 4 courses: "Starter", "Main", "Side", and "Dessert / Drink" (avoid repeating the exact same recipeId across courses; if the vault has fewer than 4 distinct recipes or lacks a dessert/starter, choose the best fitting dishes available and explain briefly).
3. Calculate a practical "recommendedMultiplier" for each course to feed ${params.guestCount} guests (for example, if a recipe's "servings" is null assume 2 servings, so for 4 guests multiplier is 2; round to clean increments like 0.5, 1, 1.5, 2, 2.5, 3, 4).
4. Write a warm "menuTitle", concise "hostNotes" (prep order / make-ahead tip), and 1-sentence "whyItFits" per course.`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's Feast & Hosting Menu Architect. Curate cohesive multi-course menus strictly from the user's saved recipes and scale quantities accurately for the guest count.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        menuTitle: { type: Type.STRING },
        hostNotes: { type: Type.STRING },
        courses: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              course: {
                type: Type.STRING,
                enum: ["Starter", "Main", "Side", "Dessert / Drink"],
              },
              recipeId: { type: Type.STRING },
              whyItFits: { type: Type.STRING },
              recommendedMultiplier: { type: Type.NUMBER },
            },
            required: ["course", "recipeId", "whyItFits", "recommendedMultiplier"],
          },
        },
      },
      required: ["menuTitle", "hostNotes", "courses"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty feast menu.");

  const parsed = JSON.parse(text) as {
    menuTitle?: unknown;
    hostNotes?: unknown;
    courses?: Array<{
      course?: unknown;
      recipeId?: unknown;
      whyItFits?: unknown;
      recommendedMultiplier?: unknown;
    }>;
  };

  const validCourses = new Set(["Starter", "Main", "Side", "Dessert / Drink"]);
  const usedIds = new Set<string>();
  const courses: FeastCourseSelection[] = [];

  if (Array.isArray(parsed.courses)) {
    for (const item of parsed.courses) {
      if (typeof item.recipeId !== "string" || !validIds.has(item.recipeId)) continue;
      if (usedIds.has(item.recipeId)) continue;
      usedIds.add(item.recipeId);

      const courseName =
        typeof item.course === "string" && validCourses.has(item.course)
          ? (item.course as FeastCourseSelection["course"])
          : "Main";

      const baseServings = recipeById.get(item.recipeId)?.servings ?? 2;
      const fallbackMult = Math.max(0.5, Math.round((params.guestCount / baseServings) * 2) / 2);
      const rawMult =
        typeof item.recommendedMultiplier === "number" &&
        Number.isFinite(item.recommendedMultiplier)
          ? Math.max(0.5, Math.min(12, Math.round(item.recommendedMultiplier * 2) / 2))
          : fallbackMult;

      courses.push({
        course: courseName,
        recipeId: item.recipeId,
        whyItFits:
          typeof item.whyItFits === "string" && item.whyItFits.trim()
            ? item.whyItFits.trim()
            : `Scaled cleanly for ${params.guestCount} guests.`,
        recommendedMultiplier: rawMult,
      });
    }
  }

  return {
    menuTitle:
      typeof parsed.menuTitle === "string" && parsed.menuTitle.trim()
        ? parsed.menuTitle.trim()
        : `Feast Menu for ${params.guestCount}`,
    hostNotes:
      typeof parsed.hostNotes === "string" && parsed.hostNotes.trim()
        ? parsed.hostNotes.trim()
        : `Prep cold sides or marinades first so hot dishes come out together for your ${params.guestCount} guests.`,
    courses,
  };
}

// ============================================================================
// UPGRADE PACK 7: TAKEOUT CRAVING CRUSHER & SCREENSHOT / PHOTO OCR IMPORTER
// ============================================================================

export interface TakeoutMatchEntry {
  id: string;
  whyBetterHomemade: string;
  readyInLabel: string;
}

export interface TakeoutCrusherResult {
  takeoutDish: string;
  headlineBanner: string;
  savingsHighlight: string;
  matches: TakeoutMatchEntry[];
}

export async function beatTakeoutCravingServer(params: {
  takeoutQuery: string;
  recipes: VaultRecipeSummary[];
}): Promise<TakeoutCrusherResult> {
  const takeoutQuery = params.takeoutQuery.trim();
  if (!takeoutQuery) {
    throw new Error("Enter the takeout or restaurant dish you're tempted to order.");
  }
  if (params.recipes.length === 0) {
    return {
      takeoutDish: takeoutQuery,
      headlineBanner: "Save a few recipes in your vault to crush takeout cravings at home.",
      savingsHighlight: "0 saved recipes yet",
      matches: [],
    };
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));

  const prompt = `Restaurant / delivery craving: "${takeoutQuery}"

Saved recipes in the user's vault (JSON):
${JSON.stringify(params.recipes)}

Instructions:
1. Find the 1 to 6 closest homemade equivalents or craving-satisfying alternatives strictly from the user's saved recipes JSON above (order closest match first).
2. Write a punchy, motivating "headlineBanner" comparing homemade cooking against delivery (e.g., "Ready in 20 mins · Cleaner ingredients · Saves ₹300+ vs delivery" — adapt prep time from the best matched recipe and realistic cost savings).
3. Write a concise "savingsHighlight" phrase (e.g., "Ready faster than delivery • No seed oils • Saves ₹300+").
4. For each matched recipe ID, include:
   - whyBetterHomemade: 1 motivating sentence explaining how this saved recipe satisfies the "${takeoutQuery}" craving better, faster, or cleaner than ordering takeout.
   - readyInLabel: crisp badge text (e.g. "Ready in 15 mins" or "Homemade in 25 mins").`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's Beat-the-Delivery-App culinary coach. Help home cooks skip overpriced restaurant delivery by surfacing the closest, fastest, cleaner homemade versions already saved in their recipe vault.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        takeoutDish: { type: Type.STRING },
        headlineBanner: { type: Type.STRING },
        savingsHighlight: { type: Type.STRING },
        matches: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              whyBetterHomemade: { type: Type.STRING },
              readyInLabel: { type: Type.STRING },
            },
            required: ["id", "whyBetterHomemade", "readyInLabel"],
          },
        },
      },
      required: ["takeoutDish", "headlineBanner", "savingsHighlight", "matches"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty Takeout Crusher response.");

  const parsed = JSON.parse(text) as {
    takeoutDish?: unknown;
    headlineBanner?: unknown;
    savingsHighlight?: unknown;
    matches?: Array<{ id?: unknown; whyBetterHomemade?: unknown; readyInLabel?: unknown }>;
  };

  const seen = new Set<string>();
  const matches: TakeoutMatchEntry[] = [];
  if (Array.isArray(parsed.matches)) {
    for (const item of parsed.matches) {
      if (typeof item.id !== "string" || !validIds.has(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      matches.push({
        id: item.id,
        whyBetterHomemade:
          typeof item.whyBetterHomemade === "string" && item.whyBetterHomemade.trim()
            ? item.whyBetterHomemade.trim()
            : `Fresh homemade alternative to ${takeoutQuery} with cleaner ingredients.`,
        readyInLabel:
          typeof item.readyInLabel === "string" && item.readyInLabel.trim()
            ? item.readyInLabel.trim()
            : "Homemade faster than delivery",
      });
    }
  }

  return {
    takeoutDish:
      typeof parsed.takeoutDish === "string" && parsed.takeoutDish.trim()
        ? parsed.takeoutDish.trim()
        : takeoutQuery,
    headlineBanner:
      typeof parsed.headlineBanner === "string" && parsed.headlineBanner.trim()
        ? parsed.headlineBanner.trim()
        : matches.length > 0
          ? "Ready in 20 mins · Cleaner ingredients · Saves ₹300+ vs delivery"
          : `No close homemade match found for "${takeoutQuery}" yet — try saving a copycat recipe!`,
    savingsHighlight:
      typeof parsed.savingsHighlight === "string" && parsed.savingsHighlight.trim()
        ? parsed.savingsHighlight.trim()
        : "Cleaner ingredients · Saves ₹300+ vs delivery",
    matches,
  };
}

export async function extractRecipeFromScreenshotsServer(params: {
  images: Array<{ mimeType: string; base64Data: string }>;
  platformSource?: Platform;
  sourceUrl?: string;
  hintTitle?: string;
  notes?: string;
  collectionTag?: string;
}): Promise<ExtractRecipeResult | ExtractRecipeErrorResult> {
  if (!params.images || params.images.length === 0) {
    return {
      ok: false,
      error: "Upload at least one recipe screenshot or photo first.",
    };
  }

  const ai = getGeminiClient();
  const chosenPlatform: Platform = params.platformSource ?? "instagram";
  const cleanedSourceUrl =
    params.sourceUrl && isAllowedSocialHostSafe(params.sourceUrl)
      ? normalizeSocialUrl(params.sourceUrl)
      : chosenPlatform === "pinterest"
        ? `https://www.pinterest.com/pin/screenshot-${Date.now()}/`
        : `https://www.instagram.com/p/screenshot-${Date.now()}/`;

  const extraContextLines = [
    params.hintTitle?.trim() ? `Hint Title: ${params.hintTitle.trim()}` : null,
    params.collectionTag?.trim() ? `Saved Collection: ${params.collectionTag.trim()}` : null,
    params.notes?.trim() ? `User Notes:\n${params.notes.trim()}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const prompt = `Read ALL text, ingredients, measurements, headings, and cooking steps visible across these ${params.images.length} recipe image(s) (which may be Instagram carousel slides, Pinterest recipe infographics, handwritten recipe notes, or cookbook pages).
Combine all pages cleanly into ONE complete, structured recipe.
- Extract any creator handle / watermark / cookbook author if visible into creator_name.
- Set canonical_name to a lowercase base ingredient (e.g. "chicken", "paneer", "soy sauce"), display_text to full measurement + prep, and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
- In smart_tags, include 3-6 concise searchable cooking tags (e.g., "Quick <15m", "One-Pan", "High-Protein", "Street Food", "Meal-Prep", "Spicy", "Kid-Friendly", "Comfort Food").
- Estimate realistic per-serving calories, protein_g, carbs_g, fat_g, fiber_g, sugar_g, and servings in nutrition_estimate.
- If the uploaded images are clearly NOT a food/drink recipe at all, set is_recipe to false and explain briefly in flavor_profile; otherwise set is_recipe to true.
- Set platform strictly to "${chosenPlatform}".
${extraContextLines ? `\nAdditional context:\n${extraContextLines}` : ""}`;

  const imageParts: GeminiPartInput[] = params.images.slice(0, 6).map((img) => ({
    inlineData: {
      mimeType: img.mimeType || "image/jpeg",
      data: img.base64Data,
    },
  }));

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      is_recipe: { type: Type.BOOLEAN },
      title: { type: Type.STRING },
      creator_name: { type: Type.STRING },
      platform: { type: Type.STRING, enum: ["instagram", "youtube", "pinterest"] },
      cuisine: { type: Type.ARRAY, items: { type: Type.STRING } },
      meal_type: { type: Type.ARRAY, items: { type: Type.STRING } },
      prep_time_minutes: { type: Type.INTEGER },
      difficulty: { type: Type.STRING, enum: ["Easy", "Medium", "Hard"] },
      equipment: { type: Type.ARRAY, items: { type: Type.STRING } },
      dietary_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
      smart_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
      ingredients: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            canonical_name: { type: Type.STRING },
            display_text: { type: Type.STRING },
            category: { type: Type.STRING },
          },
          required: ["canonical_name", "display_text", "category"],
        },
      },
      instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
      flavor_profile: { type: Type.STRING },
      nutrition_estimate: {
        type: Type.OBJECT,
        properties: {
          calories: { type: Type.INTEGER },
          protein_g: { type: Type.INTEGER },
          carbs_g: { type: Type.INTEGER },
          fat_g: { type: Type.INTEGER },
          fiber_g: { type: Type.INTEGER },
          sugar_g: { type: Type.INTEGER },
          servings: { type: Type.INTEGER },
        },
        required: ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sugar_g", "servings"],
      },
    },
    required: [
      "is_recipe",
      "title",
      "creator_name",
      "platform",
      "cuisine",
      "meal_type",
      "prep_time_minutes",
      "difficulty",
      "equipment",
      "dietary_tags",
      "smart_tags",
      "ingredients",
      "instructions",
      "flavor_profile",
      "nutrition_estimate",
    ],
  };

  let response;
  try {
    ({ response } = await generateContentWithModelFallback(ai, {
      contents: { parts: [...imageParts, { text: prompt }] },
      systemInstruction:
        "You are SyncChef's OCR & visual recipe parser. Accurately transcribe multi-page recipe screenshots, infographics, and cookbook photos into clean structured culinary JSON.",
      responseSchema,
    }));
  } catch (err) {
    return {
      ok: false,
      error: `Screenshot OCR failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const text = response.text?.trim();
  if (!text) {
    return { ok: false, error: "Gemini returned an empty response for these screenshots." };
  }

  let parsed: Omit<ExtractedRecipe, "thumbnail_url" | "source_url" | "raw_text"> & {
    is_recipe?: boolean;
    creator_name?: string;
    smart_tags?: string[];
    nutrition_estimate?: Partial<NutritionEstimate>;
  };
  try {
    parsed = JSON.parse(text) as typeof parsed;
  } catch {
    return { ok: false, error: "Failed to parse structured JSON from Gemini screenshot OCR." };
  }

  if (parsed.is_recipe === false) {
    return {
      ok: false,
      error:
        parsed.flavor_profile?.trim() ||
        "These images do not appear to contain a food or drink recipe.",
    };
  }

  const cleanDifficulty =
    parsed.difficulty === "Easy" || parsed.difficulty === "Medium" || parsed.difficulty === "Hard"
      ? parsed.difficulty
      : "Medium";

  const nut = parsed.nutrition_estimate;
  const nutritionEstimate: NutritionEstimate | undefined =
    nut && typeof nut.calories === "number"
      ? {
          calories: Math.max(20, Math.round(nut.calories)),
          protein_g: Math.max(0, Math.round(nut.protein_g ?? 0)),
          carbs_g: Math.max(0, Math.round(nut.carbs_g ?? 0)),
          fat_g: Math.max(0, Math.round(nut.fat_g ?? 0)),
          fiber_g: Math.max(0, Math.round(nut.fiber_g ?? 0)),
          sugar_g: Math.max(0, Math.round(nut.sugar_g ?? 0)),
          servings: Math.max(1, Math.round(nut.servings ?? 2)),
        }
      : undefined;

  const resolvedCreator = normalizeCreatorName(parsed.creator_name) ?? undefined;
  const extraCollectionTags = deriveCollectionTags(params.collectionTag);
  const smartTags = normalizeSmartTags([
    ...(Array.isArray(parsed.smart_tags) ? parsed.smart_tags : []),
    ...extraCollectionTags,
  ]);
  const baseNotes = ["Imported from Screenshot / Photo OCR", extraContextLines || null]
    .filter(Boolean)
    .join("\n\n");

  const finalRawText =
    nutritionEstimate || resolvedCreator || smartTags.length > 0
      ? encodeRecipeMeta(baseNotes, {
          ...(nutritionEstimate ? { nutrition: nutritionEstimate } : {}),
          ...(resolvedCreator ? { creatorName: resolvedCreator } : {}),
          ...(smartTags.length > 0 ? { tags: smartTags, aiTagged: true } : {}),
        })
      : baseNotes;

  const mergedDietaryTags = Array.from(
    new Set([
      ...(Array.isArray(parsed.dietary_tags) ? parsed.dietary_tags.filter(Boolean) : []),
      ...extraCollectionTags,
    ]),
  );

  return {
    ok: true,
    recipe: {
      title: parsed.title?.trim() || params.hintTitle?.trim() || "Screenshot Recipe",
      platform: chosenPlatform,
      ...(resolvedCreator ? { creator_name: resolvedCreator } : {}),
      ...(smartTags.length > 0 ? { smart_tags: smartTags } : {}),
      cuisine:
        Array.isArray(parsed.cuisine) && parsed.cuisine.length > 0
          ? parsed.cuisine.filter(Boolean)
          : ["Homemade"],
      meal_type: Array.isArray(parsed.meal_type) ? parsed.meal_type.filter(Boolean) : [],
      prep_time_minutes:
        typeof parsed.prep_time_minutes === "number" && Number.isFinite(parsed.prep_time_minutes)
          ? Math.max(1, Math.round(parsed.prep_time_minutes))
          : 20,
      difficulty: cleanDifficulty,
      equipment: Array.isArray(parsed.equipment) ? parsed.equipment.filter(Boolean) : [],
      dietary_tags: mergedDietaryTags,
      ingredients: Array.isArray(parsed.ingredients)
        ? parsed.ingredients
            .filter((i) => i && i.display_text)
            .map((i) => ({
              canonical_name: (i.canonical_name || i.display_text).toLowerCase().trim(),
              display_text: i.display_text.trim(),
              category: i.category?.trim() || "Other",
            }))
        : [],
      instructions: Array.isArray(parsed.instructions)
        ? parsed.instructions.map((s) => String(s).trim()).filter(Boolean)
        : [],
      flavor_profile: parsed.flavor_profile?.trim() || "",
      thumbnail_url: null,
      source_url: cleanedSourceUrl,
      raw_text: finalRawText,
    },
  };
}

// ============================================================================
// BATCH SMART RECIPE AUTO-TAGGING & AI KITCHEN ASSISTANT QUICK-MODIFY
// ============================================================================

export async function autoTagRecipesServer(params: {
  recipes: VaultRecipeSummary[];
}): Promise<{ tagged: Array<{ id: string; tags: string[] }>; modelUsed: string }> {
  if (params.recipes.length === 0) {
    return { tagged: [], modelUsed: "" };
  }

  const ai = getGeminiClient();
  const validIds = new Set(params.recipes.map((r) => r.id));

  const prompt = `Assign 3 to 6 accurate, concise Smart Recipe Tags to EACH recipe below based on prep time, equipment, ingredients, dietary style, and flavor profile.
Use consistent tags from categories like:
- Prep & Effort: "Quick <15m", "Under 30m", "One-Pan", "Air Fryer", "No-Cook", "Meal-Prep", "Weeknight"
- Nutrition & Diet: "High-Protein", "Vegetarian", "Vegan", "Gluten-Free", "Light & Fresh", "Low-Carb"
- Style & Vibe: "Street Food", "Comfort Food", "Spicy", "Sweet Treat", "Kid-Friendly", "Party Crowd-Pleaser", "Crispy"

Recipes JSON:
${JSON.stringify(params.recipes)}

Return one entry per recipe ID with an array of 3-6 clean tags.`;

  const { response, model } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary taxonomy engine. Tag recipes accurately using crisp, filter-friendly tags.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        items: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              tags: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ["id", "tags"],
          },
        },
      },
      required: ["items"],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty auto-tagging response.");

  const parsed = JSON.parse(text) as {
    items?: Array<{ id?: unknown; tags?: unknown }>;
  };

  const tagged: Array<{ id: string; tags: string[] }> = [];
  const seen = new Set<string>();
  if (Array.isArray(parsed.items)) {
    for (const item of parsed.items) {
      if (typeof item.id !== "string" || !validIds.has(item.id) || seen.has(item.id)) continue;
      seen.add(item.id);
      const rawTags = Array.isArray(item.tags)
        ? item.tags.filter((t): t is string => typeof t === "string")
        : [];
      tagged.push({
        id: item.id,
        tags: normalizeSmartTags(rawTags).slice(0, 6),
      });
    }
  }

  return { tagged, modelUsed: model };
}

export type QuickModifyMode = "high_protein" | "spicier" | "simplify";

export interface ModifiedRecipeVariation {
  mode: QuickModifyMode;
  variationTitle: string;
  chefSummary: string;
  impactHighlight: string;
  modifiedIngredients: Array<{
    canonical_name: string;
    display_text: string;
    category: string;
    changeNote: string;
  }>;
  modifiedInstructions: string[];
  suggestedTags: string[];
}

export async function modifyRecipeVariationServer(params: {
  mode: QuickModifyMode;
  title: string;
  cuisine: string[];
  prepTimeMinutes: number | null;
  ingredients: string[];
  instructions: string[];
}): Promise<ModifiedRecipeVariation> {
  const ai = getGeminiClient();

  const modeDirective =
    params.mode === "high_protein"
      ? `Transform this recipe into a HIGH-PROTEIN version (+15g to +30g extra protein per batch) while staying faithful to the original dish's soul and flavor. Add/upgrade lean proteins, paneer/tofu/edamame, Greek yogurt, egg whites, legumes, or bone broth naturally without ruining texture.`
      : params.mode === "spicier"
        ? `Upgrade this recipe into a SPICIER, FIERY version with layered heat and aroma (not just dumping cayenne). Use authentic chili oils, toasted chilies, jalapeños/serranos, Sichuan peppercorns, gochujang, cracked black pepper, or ginger-garlic-chili tempering.`
        : `SIMPLIFY this recipe into a fast, low-effort weekday version with minimal pans, streamlined steps (4-6 crisp steps max), and smart shortcuts (e.g., combining sauté steps or using pantry aromatics) while preserving all delicious flavor.`;

  const prompt = `Original Recipe: "${params.title}" (${params.cuisine.join(", ") || "Global"}, ~${params.prepTimeMinutes ?? 25} min)

Original Ingredients:
${params.ingredients.map((i) => `- ${i}`).join("\n")}

Original Steps:
${params.instructions.map((s, idx) => `${idx + 1}. ${s}`).join("\n")}

Modification Goal (${params.mode}):
${modeDirective}

Return the complete modified recipe:
- variationTitle: catchy updated title (e.g., "High-Protein ${params.title}")
- chefSummary: 1-2 crisp sentences explaining what changed and why it works
- impactHighlight: short scannable metric/highlight (e.g., "+24g protein boost", "Layered chili-garlic heat", "Cut down to 5 easy steps · 1 pan")
- modifiedIngredients: FULL ingredient list ready to cook with (canonical_name, display_text, category, and changeNote: short tag like "Added", "Upgraded", or "Unchanged")
- modifiedInstructions: FULL clean step-by-step instructions matching the modified ingredients
- suggestedTags: 2-4 smart tags to add (e.g. ["High-Protein"] or ["Spicy"] or ["One-Pan", "Quick <15m"])`;

  const { response } = await generateContentWithModelFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's AI Kitchen Assistant. Rewrite recipes cleanly for higher protein, bold balanced spice, or simplified weeknight execution while keeping quantities exact and appetizing.",
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        variationTitle: { type: Type.STRING },
        chefSummary: { type: Type.STRING },
        impactHighlight: { type: Type.STRING },
        modifiedIngredients: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              canonical_name: { type: Type.STRING },
              display_text: { type: Type.STRING },
              category: { type: Type.STRING },
              changeNote: { type: Type.STRING },
            },
            required: ["canonical_name", "display_text", "category", "changeNote"],
          },
        },
        modifiedInstructions: { type: Type.ARRAY, items: { type: Type.STRING } },
        suggestedTags: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
      required: [
        "variationTitle",
        "chefSummary",
        "impactHighlight",
        "modifiedIngredients",
        "modifiedInstructions",
        "suggestedTags",
      ],
    },
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty recipe modification.");
  const parsed = JSON.parse(text) as Partial<ModifiedRecipeVariation>;

  return {
    mode: params.mode,
    variationTitle: parsed.variationTitle?.trim() || params.title,
    chefSummary: parsed.chefSummary?.trim() || "Tailored variation ready for your kitchen.",
    impactHighlight:
      parsed.impactHighlight?.trim() ||
      (params.mode === "high_protein"
        ? "Boosted protein"
        : params.mode === "spicier"
          ? "Extra heat & depth"
          : "Streamlined steps"),
    modifiedIngredients: Array.isArray(parsed.modifiedIngredients)
      ? parsed.modifiedIngredients
          .filter((i) => i && i.display_text)
          .map((i) => ({
            canonical_name: (i.canonical_name || i.display_text).toLowerCase().trim(),
            display_text: i.display_text.trim(),
            category: i.category?.trim() || "Other",
            changeNote: i.changeNote?.trim() || "Unchanged",
          }))
      : [],
    modifiedInstructions: Array.isArray(parsed.modifiedInstructions)
      ? parsed.modifiedInstructions.map((s) => String(s).trim()).filter(Boolean)
      : params.instructions,
    suggestedTags: normalizeSmartTags(
      Array.isArray(parsed.suggestedTags) ? parsed.suggestedTags : [],
    ),
  };
}

function isAllowedSocialHostSafe(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return isAllowedSocialHost(parsed.hostname) !== null;
  } catch {
    return false;
  }
}
