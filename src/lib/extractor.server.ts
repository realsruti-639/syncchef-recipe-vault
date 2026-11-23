import { GoogleGenAI, Type } from "@google/genai";
import type { Platform } from "./recipes";
import { encodeRecipeMeta, type NutritionEstimate } from "./companion-meta";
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
  ingredients: ExtractedIngredient[];
  instructions: string[];
  flavor_profile: string;
  thumbnail_url: string | null;
  source_url: string;
  raw_text: string;
}

export interface ExtractRecipeResult {
  ok: true;
  recipe: ExtractedRecipe;
  skippedNonRecipe?: boolean;
}

export interface ExtractRecipeErrorResult {
  ok: false;
  needsNotes?: boolean;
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
const FETCH_TIMEOUT_MS = 10_000;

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

async function safeFetchText(
  initialUrl: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ finalUrl: string; text: string; status: number } | null> {
  let current = initialUrl;
  for (let hop = 0; hop < 4; hop++) {
    validateAndParseAllowedUrl(current);
    let res: Response;
    try {
      res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; SyncChefBot/1.0; +https://syncchef.app)",
          "Accept-Language": "en-US,en;q=0.9",
          ...extraHeaders,
        },
      });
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
      res = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(8_000),
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
          Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8",
        },
      });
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
    const patterns = [
      new RegExp(`<meta[^>]+${attr}=["']${name}["'][^>]+content=["']([^"']+)["']`, "i"),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${name}["']`, "i"),
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m?.[1]) return decodeHtmlEntities(m[1]).trim();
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

  // 1. YouTube oEmbed (fast & reliable)
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalWatchUrl)}&format=json`;
    const oembedRes = await fetch(oembedUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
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
  const page = await safeFetchText(canonicalWatchUrl);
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
            const capRes = await fetch(capUrl.toString(), {
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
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
      const apiRes = await fetch(apiUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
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

  const page = await safeFetchText(rawUrl, browserHeaders);
  let finalUrl = normalizeSocialUrl(page?.finalUrl || rawUrl);
  const resolvedPinId = extractPinterestPinId(page?.finalUrl || rawUrl);
  if (resolvedPinId) {
    finalUrl = `https://www.pinterest.com/pin/${resolvedPinId}/`;
  }

  let title: string | undefined;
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

  // Query Pinterest public oEmbed endpoint as extra fallback for title & thumbnail_url
  if (!thumbnailUrl || !title) {
    try {
      const oembedEndpoint = `https://www.pinterest.com/oembed.json?url=${encodeURIComponent(finalUrl)}`;
      const oRes = await fetch(oembedEndpoint, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { "User-Agent": browserHeaders["User-Agent"] },
      });
      if (oRes.ok) {
        const data = (await oRes.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        if (!title && data.title?.trim() && !/^pinterest$/i.test(data.title.trim())) {
          title = data.title.trim();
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
    ...(description ? { description } : {}),
    ...(videoUrl ? { videoUrl } : {}),
    ...(jsonLd.length > 0 ? { jsonLd } : {}),
    thumbnailUrl,
    finalUrl,
  };
}

async function fetchSocialPageMetadata(
  rawUrl: string,
  platform: Platform,
): Promise<{
  title?: string;
  description?: string;
  transcript?: string;
  videoUrl?: string;
  jsonLd?: string[];
  thumbnailUrl: string | null;
  finalUrl: string;
}> {
  if (platform === "youtube") {
    const videoId = extractYoutubeVideoId(rawUrl);
    if (videoId) {
      const yt = await fetchYoutubeMetadata(videoId);
      return {
        ...(yt.title ? { title: yt.title } : {}),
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

  const page = await safeFetchText(rawUrl);
  if (!page || !page.text) {
    return { thumbnailUrl: null, finalUrl: normalizeSocialUrl(rawUrl) };
  }

  const meta = extractMetaTags(page.text);
  const jsonLd = extractJsonLdRecipes(page.text);

  // Filter out generic login-wall titles from Instagram
  const isLoginWall =
    platform === "instagram" &&
    (!meta.description ||
      meta.title?.toLowerCase() === "instagram" ||
      meta.title?.toLowerCase().includes("login • instagram"));

  return {
    ...(!isLoginWall && meta.title ? { title: meta.title } : {}),
    ...(!isLoginWall && meta.description ? { description: meta.description } : {}),
    ...(jsonLd.length > 0 ? { jsonLd } : {}),
    thumbnailUrl: !isLoginWall && meta.image ? meta.image : null,
    finalUrl: normalizeSocialUrl(page.finalUrl || rawUrl),
  };
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env["GEMINI_API_KEY"]?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets to extract recipes.",
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

const MODEL_CASCADE = [
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
  "gemini-3-flash-preview",
] as const;

const MAX_RETRIES_PER_MODEL = 3;
const BASE_BACKOFF_MS = 600;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object") {
    const record = err as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (typeof record.status === "number") return record.status;
    if (typeof record.statusCode === "number") return record.statusCode;
    if (typeof record.code === "number") return record.code;
  }
  return undefined;
}

function isRetryableGeminiError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 503 || status === 429 || status === 500 || status === 502 || status === 504) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("unavailable") ||
    msg.includes("resource_exhausted") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("rate limit") ||
    msg.includes("temporarily") ||
    msg.includes("timeout") ||
    msg.includes("econnreset")
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 404) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("404") ||
    msg.includes("not_found") ||
    msg.includes("no longer available") ||
    msg.includes("is not found")
  );
}

type GeminiPartInput =
  | { text: string }
  | { fileData: { fileUri: string; mimeType: string } }
  | { inlineData: { mimeType: string; data: string } };

async function generateContentWithRetryAndFallback(
  ai: GoogleGenAI,
  params: {
    contents: string | { parts: GeminiPartInput[] };
    systemInstruction: string;
    responseSchema: Record<string, unknown>;
  },
) {
  let lastError: unknown;

  for (let modelIndex = 0; modelIndex < MODEL_CASCADE.length; modelIndex++) {
    const model = MODEL_CASCADE[modelIndex]!;
    for (let attempt = 0; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: params.contents,
          config: {
            systemInstruction: params.systemInstruction,
            responseMimeType: "application/json",
            responseSchema: params.responseSchema,
          },
        });
        return { response, model };
      } catch (err) {
        lastError = err;
        if (isModelNotFoundError(err)) {
          console.warn(`[Gemini] Model ${model} unavailable (404), falling back to next model.`);
          break;
        }
        if (isRetryableGeminiError(err)) {
          if (attempt < MAX_RETRIES_PER_MODEL) {
            const delayMs = BASE_BACKOFF_MS * 2 ** attempt + Math.floor(Math.random() * 250);
            console.warn(
              `[Gemini] ${model} returned transient error (attempt ${attempt + 1}/${MAX_RETRIES_PER_MODEL + 1}), retrying in ${delayMs}ms...`,
            );
            await sleep(delayMs);
            continue;
          }
          console.warn(
            `[Gemini] ${model} exhausted ${MAX_RETRIES_PER_MODEL} retries on 503/429, falling back to next model.`,
          );
          break;
        }
        throw err;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(String(lastError ?? "Gemini request failed"));
}

function descriptionLacksRecipeDetail(description?: string, transcript?: string): boolean {
  const combined = `${description ?? ""}\n${transcript ?? ""}`.trim();
  if (combined.length < 90) return true;
  const hasMeasureOrStepSignal =
    /\b(\d+\s*(?:g|grams?|kg|ml|tbsp|tsp|cups?|oz|lb|cloves?|mins?|minutes?)|step\s*1|ingredients?|instructions?|method|recipe)\b/i.test(
      combined,
    );
  return !hasMeasureOrStepSignal;
}

export async function extractRecipeServer(params: {
  url: string;
  notes?: string;
  hintTitle?: string;
  forceDeepVideo?: boolean;
  skipNonRecipes?: boolean;
}): Promise<ExtractRecipeResult | ExtractRecipeErrorResult> {
  const { platform } = validateAndParseAllowedUrl(params.url);
  const meta = await fetchSocialPageMetadata(params.url, platform);
  const ytVideoId = platform === "youtube" ? extractYoutubeVideoId(params.url) : null;

  const notes = params.notes?.trim() ?? "";
  const hintTitle = params.hintTitle?.trim() ?? "";

  const sourceParts: string[] = [];
  sourceParts.push(`Source URL: ${meta.finalUrl}`);
  sourceParts.push(`Platform: ${platform}`);
  if (meta.title) sourceParts.push(`Page Title: ${meta.title}`);
  if (hintTitle && hintTitle !== meta.title) sourceParts.push(`Saved Bookmark Title: ${hintTitle}`);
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
    platform === "pinterest" && meta.thumbnailUrl
      ? await safeFetchImageAsBase64(meta.thumbnailUrl)
      : null;

  const hasReadableContent = Boolean(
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
    return {
      ok: false,
      needsNotes: true,
      error:
        platform === "instagram" || platform === "pinterest"
          ? `${platform === "instagram" ? "Instagram" : "Pinterest"} blocked automatic reading for this link. Paste the caption or recipe notes below and try again.`
          : "Could not read recipe details from this URL. Please paste recipe notes below and try again.",
    };
  }

  const rawText = sourceParts.join("\n\n").slice(0, 16_000);
  const ai = getGeminiClient();

  const textPrompt = `Extract a complete, structured, kitchen-ready recipe from the social video metadata, transcript, and notes below.
If any detail (like exact prep time, difficulty, or step phrasing) isn't explicitly written, infer a sensible culinary estimate based on the dish and ingredients, keeping steps clear and concise.
If the metadata clearly shows a non-recipe pin/post (outfit, home decor, quote, art, beauty, meme, restaurant vlog with no recipe taught), set is_recipe to false and cuisine to ["Uncategorized"]. Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient (e.g. "chicken", "soy sauce", "garlic", "paneer") for search, display_text to the full measurement + prep (e.g. "400g boneless chicken thighs, cubed"), and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
Also provide an estimated per-serving nutritional breakdown in nutrition_estimate (calories, protein_g, carbs_g, fat_g, servings).
Set platform strictly to "${platform}".

${rawText}`;

  const videoPrompt = `Watch and listen closely to this YouTube video (including spoken narration, cooking actions, and any on-screen ingredient/text overlays) along with the metadata below to extract a complete, structured recipe.
Even if the video description is blank, extract all spoken or on-screen ingredients with measurements and step-by-step instructions. Include exact quantities in steps wherever helpful.
If this video is genuinely NOT a cooking recipe (e.g. a restaurant review, mukbang, vlog, or food meme with no recipe taught), set is_recipe to false, cuisine to ["Uncategorized"], ingredients to [], and instructions to []. Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient (e.g. "chicken", "soy sauce", "garlic", "paneer"), display_text to the full measurement + prep, and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
Also provide an estimated per-serving nutritional breakdown in nutrition_estimate.
Set platform strictly to "${platform}".

${rawText}`;

  const visionPrompt = `Inspect this Pinterest pin image carefully along with the metadata below.
If the image is a recipe infographic, handwritten recipe card, step-by-step collage, or plated dish with caption details, extract the full dish title, ingredients with measurements, and clear step-by-step cooking instructions (inferring realistic proportions/steps from visual cues + metadata if text on the image is brief).
IMPORTANT: If the image and metadata are NOT food/cooking/drink recipes (for example: outfits, fashion, inspirational quotes, interior decor, nails/makeup, travel scenery, memes), set is_recipe to false, cuisine to ["Uncategorized"], ingredients to [], and instructions to [], and put a brief note in flavor_profile (e.g., "Non-recipe pin: outfit / decor / quote"). Otherwise set is_recipe to true.
For ingredients, set canonical_name to a lowercase base ingredient, display_text to measurement + prep, and category to one of: "Protein", "Produce", "Dairy", "Grain", "Pantry", "Spice", "Bakery", "Other".
Also provide an estimated per-serving nutritional breakdown in nutrition_estimate.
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
      platform: { type: Type.STRING, enum: ["instagram", "youtube", "pinterest"] },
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
          servings: { type: Type.INTEGER },
        },
        required: ["calories", "protein_g", "carbs_g", "fat_g", "servings"],
      },
    },
    required: [
      "is_recipe",
      "title",
      "platform",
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
  };

  const systemInstruction =
    "You are SyncChef's multimodal culinary recipe extractor. Extract accurate ingredients, quantities, and cooking steps from images, videos, transcripts, captions, and notes in structured JSON.";

  let response;
  try {
    if (shouldUseVideoUnderstanding && ytVideoId) {
      const watchUri = `https://www.youtube.com/watch?v=${ytVideoId}`;
      try {
        ({ response } = await generateContentWithRetryAndFallback(ai, {
          contents: {
            parts: [
              { fileData: { fileUri: watchUri, mimeType: "video/mp4" } },
              { text: videoPrompt },
            ],
          },
          systemInstruction,
          responseSchema,
        }));
      } catch (videoErr) {
        // If multimodal YouTube URL ingestion fails for a restricted clip and we have text metadata, fall back to text prompt
        if (meta.title || meta.description || meta.transcript || hintTitle) {
          console.warn(
            "[Gemini] YouTube multimodal video extraction unavailable for this clip, falling back to text metadata.",
            videoErr instanceof Error ? videoErr.message : String(videoErr),
          );
          ({ response } = await generateContentWithRetryAndFallback(ai, {
            contents: textPrompt,
            systemInstruction,
            responseSchema,
          }));
        } else {
          throw videoErr;
        }
      }
    } else if (pinterestVisionImage) {
      try {
        ({ response } = await generateContentWithRetryAndFallback(ai, {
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
        }));
      } catch (visionErr) {
        if (meta.title || meta.description || hintTitle || notes) {
          console.warn(
            "[Gemini] Pinterest Vision extraction failed, falling back to text metadata.",
            visionErr instanceof Error ? visionErr.message : String(visionErr),
          );
          ({ response } = await generateContentWithRetryAndFallback(ai, {
            contents: textPrompt,
            systemInstruction,
            responseSchema,
          }));
        } else {
          throw visionErr;
        }
      }
    } else {
      ({ response } = await generateContentWithRetryAndFallback(ai, {
        contents: textPrompt,
        systemInstruction,
        responseSchema,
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
          servings: Math.max(1, Math.round(nut.servings ?? 2)),
        }
      : undefined;

  const finalRawText = nutritionEstimate
    ? encodeRecipeMeta(rawText, { nutrition: nutritionEstimate })
    : rawText;

  return {
    ok: true,
    ...(params.skipNonRecipes && !isRecipe ? { skippedNonRecipe: true } : {}),
    recipe: {
      title: parsed.title?.trim() || hintTitle || meta.title || "Untitled Recipe",
      platform,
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
      dietary_tags: Array.isArray(parsed.dietary_tags) ? parsed.dietary_tags.filter(Boolean) : [],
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
      thumbnail_url: meta.thumbnailUrl,
      source_url: meta.finalUrl,
      raw_text: finalRawText,
    },
  };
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

  const { response } = await generateContentWithRetryAndFallback(ai, {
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

  const { response } = await generateContentWithRetryAndFallback(ai, {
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

Calculate a realistic per-serving nutritional estimate (calories, protein_g, carbs_g, fat_g, servings).`;

  const { response } = await generateContentWithRetryAndFallback(ai, {
    contents: prompt,
    systemInstruction:
      "You are SyncChef's culinary nutrition analyst. Estimate realistic per-serving calories and macronutrients in grams.",
    responseSchema: {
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
  });

  const text = response.text?.trim();
  if (!text) throw new Error("Gemini returned an empty nutrition response.");
  const parsed = JSON.parse(text) as Partial<NutritionEstimate>;
  return {
    calories: Math.max(20, Math.round(parsed.calories ?? 350)),
    protein_g: Math.max(0, Math.round(parsed.protein_g ?? 15)),
    carbs_g: Math.max(0, Math.round(parsed.carbs_g ?? 35)),
    fat_g: Math.max(0, Math.round(parsed.fat_g ?? 12)),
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

  const { response } = await generateContentWithRetryAndFallback(ai, {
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

  const { response } = await generateContentWithRetryAndFallback(ai, {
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
