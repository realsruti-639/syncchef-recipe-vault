import { detectPlatform, type Platform } from "./recipes";

export interface ParsedImportLink {
  url: string;
  normalizedUrl: string;
  platform: Platform;
  hintTitle?: string;
  boardName?: string;
}

export interface DetectedBoard {
  name: string;
  count: number;
  newCount: number;
}

export interface BulkParseResult {
  totalFound: number;
  duplicateCount: number;
  links: ParsedImportLink[];
  boards: DetectedBoard[];
  exportKind: "instagram" | "pinterest" | "generic";
}

const GENERIC_BOARD_HEADINGS = new Set([
  "pinterest",
  "all pins",
  "saved",
  "saved pins",
  "your pins",
  "boards",
  "your boards",
  "organized",
  "unorganized ideas",
  "download your information",
  "bookmarks",
  "youtube",
  "instagram",
  "collection",
  "collections",
  "dict",
  "media",
  "label_values",
  "string_map_data",
  "saved_saved_collections",
  "saved_saved_media",
]);

function cleanBoardLabel(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/^board\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 80) return undefined;
  if (GENERIC_BOARD_HEADINGS.has(cleaned.toLowerCase())) return undefined;
  if (/^https?:\/\//i.test(cleaned)) return undefined;
  return cleaned;
}

function decodeBasicEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function isPinterestHostname(hostname: string): boolean {
  const h = hostname
    .toLowerCase()
    .replace(/^www\./, "")
    .replace(/^m\./, "");
  return /^([a-z0-9-]+\.)*pinterest\.[a-z]{2,6}(\.[a-z]{2,3})?$/.test(h);
}

export function resolveImportCandidateUrl(rawInput: string): string | null {
  const cleaned = decodeBasicEntities(rawInput)
    .trim()
    .replace(/[.,;!?'"`<>)\]]+$/, "");
  if (!cleaned) return null;

  if (cleaned.startsWith("//")) {
    return `https:${cleaned}`;
  }

  // Relative Pinterest pin path: /pin/123456789/ or pin/slug--123456789/
  if (/^\/?pin\/(?!(?:create|pin-builder|share|save)\b)[A-Za-z0-9_-]+/i.test(cleaned)) {
    const normalizedPath = cleaned.startsWith("/") ? cleaned : `/${cleaned}`;
    return `https://www.pinterest.com${normalizedPath}`;
  }

  if (/^https?:\/\//i.test(cleaned)) {
    return cleaned;
  }

  // Handle schemeless regional Pinterest or pin.it links (e.g. in.pinterest.com/pin/123)
  if (
    /^(?:[a-z0-9-]+\.)*pinterest\.[a-z]{2,6}\/pin\//i.test(cleaned) ||
    /^pin\.it\//i.test(cleaned)
  ) {
    return `https://${cleaned}`;
  }

  return null;
}

const YT_SHORT_FAST_RE = /(?:youtu\.be\/|youtube\.com\/(?:shorts|embed)\/)([A-Za-z0-9_-]{6,20})/i;
const YT_WATCH_FAST_RE = /[?&]v=([A-Za-z0-9_-]{6,20})/i;
const PIN_NUMERIC_FAST_RE = /pinterest\.[^/]+\/pin\/(?:[^/?#]*--)?(\d{5,25})(?:[/?#]|$)/i;

function fastExtractInstagramCode(
  rawUrl: string,
): { kind: "reel" | "p" | "tv"; code: string } | null {
  let idx = rawUrl.indexOf("instagram.com/");
  if (idx === -1) {
    const lower = rawUrl.toLowerCase();
    idx = lower.indexOf("instagram.com/");
    if (idx === -1) return null;
  }
  const pos = idx + 14; // length of "instagram.com/"
  const slice = rawUrl.slice(pos);
  let kind: "reel" | "p" | "tv" | null = null;
  let codeStart = 0;
  if (slice.startsWith("reel/") || slice.startsWith("REEL/")) {
    kind = "reel";
    codeStart = 5;
  } else if (slice.startsWith("reels/") || slice.startsWith("REELS/")) {
    kind = "reel";
    codeStart = 6;
  } else if (slice.startsWith("p/") || slice.startsWith("P/")) {
    kind = "p";
    codeStart = 2;
  } else if (slice.startsWith("tv/") || slice.startsWith("TV/")) {
    kind = "tv";
    codeStart = 3;
  } else {
    return null;
  }

  let codeEnd = codeStart;
  const maxEnd = Math.min(slice.length, codeStart + 42);
  while (codeEnd < maxEnd) {
    const ch = slice.charCodeAt(codeEnd);
    if (
      (ch >= 65 && ch <= 90) ||
      (ch >= 97 && ch <= 122) ||
      (ch >= 48 && ch <= 57) ||
      ch === 95 ||
      ch === 45
    ) {
      codeEnd++;
    } else if (ch === 47 || ch === 63 || ch === 35) {
      break;
    } else {
      return null;
    }
  }
  const len = codeEnd - codeStart;
  if (len < 4 || len > 40) return null;
  if (codeEnd < slice.length) {
    const nextCh = slice.charCodeAt(codeEnd);
    if (nextCh !== 47 && nextCh !== 63 && nextCh !== 35) return null;
  }
  return { kind, code: slice.slice(codeStart, codeEnd) };
}

export function extractYoutubeVideoId(rawUrl: string): string | null {
  if (!rawUrl || (!rawUrl.includes("youtu") && !rawUrl.includes("YOUTU"))) return null;
  const shortOrShortPath = rawUrl.match(YT_SHORT_FAST_RE);
  if (shortOrShortPath?.[1]) return shortOrShortPath[1];
  const watchMatch = rawUrl.match(YT_WATCH_FAST_RE);
  if (watchMatch?.[1]) return watchMatch[1];

  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be" || host.endsWith(".youtu.be")) {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host.includes("youtube.com")) {
      if (u.pathname.startsWith("/shorts/") || u.pathname.startsWith("/embed/")) {
        const id = u.pathname.split("/")[2];
        return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
      }
      const v = u.searchParams.get("v");
      return v && /^[A-Za-z0-9_-]{6,20}$/.test(v) ? v : null;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractYoutubePlaylistId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.toLowerCase().includes("youtube.com")) return null;
    const list = u.searchParams.get("list");
    return list && /^[A-Za-z0-9_-]{10,80}$/.test(list) ? list : null;
  } catch {
    return null;
  }
}

export function extractInstagramCode(
  rawUrl: string,
): { kind: "reel" | "p" | "tv"; code: string } | null {
  if (!rawUrl) return null;
  const fast = fastExtractInstagramCode(rawUrl);
  if (fast) return fast;
  if (!rawUrl.toLowerCase().includes("instagram.com")) return null;
  try {
    const u = new URL(rawUrl);
    if (!u.hostname.toLowerCase().includes("instagram.com")) return null;
    const parts = u.pathname.split("/").filter(Boolean);
    const kind = parts[0]?.toLowerCase();
    const code = parts[1];
    if (
      (kind === "reel" || kind === "reels" || kind === "p" || kind === "tv") &&
      code &&
      /^[A-Za-z0-9_-]{4,40}$/.test(code)
    ) {
      return { kind: kind === "reels" ? "reel" : kind, code };
    }
  } catch {
    return null;
  }
  return null;
}

export function extractPinterestPinId(rawUrl: string): string | null {
  if (!rawUrl) return null;
  const candidate =
    rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? rawUrl.trim()
      : (resolveImportCandidateUrl(rawUrl) ?? rawUrl.trim());
  if (!candidate.includes("pinterest") && !candidate.includes("PINTEREST")) return null;

  const fastNumeric = candidate.match(PIN_NUMERIC_FAST_RE);
  if (fastNumeric?.[1]) return fastNumeric[1];

  try {
    const u = new URL(candidate);
    if (!isPinterestHostname(u.hostname)) return null;
    const numericSlugMatch = u.pathname.match(/\/pin\/(?:[^/?#]*--)?(\d{5,25})\/?/);
    if (numericSlugMatch?.[1]) return numericSlugMatch[1];

    const segmentMatch = u.pathname.match(
      /\/pin\/(?!(?:create|pin-builder|share|save)(?:\/|$))([A-Za-z0-9_-]{5,35})\/?/i,
    );
    return segmentMatch?.[1] ?? null;
  } catch {
    return null;
  }
}

export function normalizeSocialUrl(rawUrl: string): string {
  const resolved =
    rawUrl.startsWith("http://") || rawUrl.startsWith("https://")
      ? rawUrl.trim()
      : (resolveImportCandidateUrl(rawUrl) ?? rawUrl.trim());

  const ig = fastExtractInstagramCode(resolved) ?? extractInstagramCode(resolved);
  if (ig) {
    return `https://www.instagram.com/${ig.kind}/${ig.code}/`;
  }
  const ytId = extractYoutubeVideoId(resolved);
  if (ytId) {
    return /\/shorts\//i.test(resolved)
      ? `https://www.youtube.com/shorts/${ytId}`
      : `https://www.youtube.com/watch?v=${ytId}`;
  }
  const pinId = extractPinterestPinId(resolved);
  if (pinId) {
    return `https://www.pinterest.com/pin/${pinId}/`;
  }

  try {
    const u = new URL(resolved);
    // Strip common tracking params for pin.it / generic URLs
    const dropParams = [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_content",
      "utm_term",
      "igsh",
      "igshid",
      "si",
      "feature",
      "pp",
      "invite_code",
      "s",
      "rs",
    ];
    for (const p of dropParams) u.searchParams.delete(p);
    u.hash = "";
    return u.toString().replace(/\/+$/, "");
  } catch {
    return resolved;
  }
}

function computeUrlTokens(rawUrl: string): {
  trimmed: string;
  compKey: string;
  igCode: string | null;
  ytId: string | null;
  pinId: string | null;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { trimmed: "", compKey: "", igCode: null, ytId: null, pinId: null };
  }
  const resolved =
    trimmed.startsWith("http://") || trimmed.startsWith("https://")
      ? trimmed
      : (resolveImportCandidateUrl(trimmed) ?? trimmed);

  const ig = fastExtractInstagramCode(resolved);
  if (ig) {
    return {
      trimmed,
      compKey: `instagram.com/${ig.kind}/${ig.code}`,
      igCode: ig.code,
      ytId: null,
      pinId: null,
    };
  }
  const ytId = extractYoutubeVideoId(resolved);
  if (ytId) {
    return {
      trimmed,
      compKey: resolved.includes("/shorts/")
        ? `youtube.com/shorts/${ytId}`
        : `youtube.com/watch?v=${ytId}`,
      igCode: null,
      ytId,
      pinId: null,
    };
  }
  const pinId = extractPinterestPinId(resolved);
  if (pinId) {
    return {
      trimmed,
      compKey: `pinterest.com/pin/${pinId}`,
      igCode: null,
      ytId: null,
      pinId,
    };
  }

  return {
    trimmed,
    compKey: resolved
      .toLowerCase()
      .replace(/^https?:\/\/(?:www\.|m\.)?/i, "")
      .split(/[?#]/)[0]!
      .replace(/\/+$/, ""),
    igCode: null,
    ytId: null,
    pinId: null,
  };
}

/**
 * Normalizes any URL for instant duplicate comparison by stripping protocol,
 * `www.`/`m.`, query params (`?igsh=...`, etc.), hashes, and trailing slashes.
 */
export function normalizeUrlComparisonKey(rawUrl: string): string {
  return computeUrlTokens(rawUrl).compKey;
}

export interface MutableVaultUrlMatcher {
  has: (candidateUrl: string) => boolean;
  add: (vaultUrl: string) => void;
}

export function buildMutableVaultUrlMatcher(existingUrls: string[]): MutableVaultUrlMatcher {
  const existingKeys = new Set<string>();
  const existingIgCodes = new Set<string>();
  const existingYtIds = new Set<string>();
  const existingPinIds = new Set<string>();

  const add = (raw: string) => {
    if (!raw) return;
    const { trimmed, compKey, igCode, ytId, pinId } = computeUrlTokens(raw);
    if (!trimmed) return;
    existingKeys.add(trimmed);
    if (compKey) existingKeys.add(compKey);
    if (igCode) existingIgCodes.add(igCode);
    if (ytId) existingYtIds.add(ytId);
    if (pinId) existingPinIds.add(pinId);
  };

  for (const raw of existingUrls) {
    add(raw);
  }

  const has = (rawCandidate: string): boolean => {
    const { trimmed, compKey, igCode, ytId, pinId } = computeUrlTokens(rawCandidate);
    if (!trimmed) return false;
    if (existingKeys.has(trimmed)) return true;
    if (compKey && existingKeys.has(compKey)) return true;
    if (igCode && existingIgCodes.has(igCode)) return true;
    if (ytId && existingYtIds.has(ytId)) return true;
    if (pinId && existingPinIds.has(pinId)) return true;
    return false;
  };

  return { has, add };
}

export function buildVaultUrlMatcher(existingUrls: string[]): (candidateUrl: string) => boolean {
  return buildMutableVaultUrlMatcher(existingUrls).has;
}

export function filterNewLinksAgainstVault<T extends { url: string; normalizedUrl?: string }>(
  links: T[],
  existingUrls: string[],
): { newLinks: T[]; skippedCount: number } {
  const existingKeys = new Set<string>();
  const existingIgCodes = new Set<string>();
  const existingYtIds = new Set<string>();
  const existingPinIds = new Set<string>();

  for (const raw of existingUrls) {
    if (!raw) continue;
    const { trimmed, compKey, igCode, ytId, pinId } = computeUrlTokens(raw);
    if (!trimmed) continue;
    existingKeys.add(trimmed);
    if (compKey) existingKeys.add(compKey);
    if (igCode) existingIgCodes.add(igCode);
    if (ytId) existingYtIds.add(ytId);
    if (pinId) existingPinIds.add(pinId);
  }

  const seenBatchKeys = new Set<string>();
  const newLinks: T[] = [];

  for (const link of links) {
    const candidate = link.url || link.normalizedUrl || "";
    const { trimmed, compKey, igCode, ytId, pinId } = computeUrlTokens(candidate);
    if (!trimmed) continue;

    if (
      existingKeys.has(trimmed) ||
      (compKey && existingKeys.has(compKey)) ||
      (igCode && existingIgCodes.has(igCode)) ||
      (ytId && existingYtIds.has(ytId)) ||
      (pinId && existingPinIds.has(pinId))
    ) {
      continue;
    }

    if (compKey && seenBatchKeys.has(compKey)) continue;
    if (compKey) seenBatchKeys.add(compKey);
    newLinks.push(link);
  }

  return {
    newLinks,
    skippedCount: links.length - newLinks.length,
  };
}

export function areSocialUrlsEquivalent(urlA: string, urlB: string): boolean {
  const keyA = normalizeUrlComparisonKey(urlA);
  const keyB = normalizeUrlComparisonKey(urlB);
  if (keyA && keyB && keyA === keyB) return true;

  const normA = normalizeSocialUrl(urlA);
  const normB = normalizeSocialUrl(urlB);
  if (normA === normB) return true;

  const ytA = extractYoutubeVideoId(urlA);
  const ytB = extractYoutubeVideoId(urlB);
  if (ytA && ytB && ytA === ytB) return true;

  const igA = extractInstagramCode(urlA);
  const igB = extractInstagramCode(urlB);
  if (igA && igB && igA.code === igB.code) return true;

  const pinA = extractPinterestPinId(urlA);
  const pinB = extractPinterestPinId(urlB);
  if (pinA && pinB && pinA === pinB) return true;

  return false;
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

const URL_REGEX = /https?:\/\/[^\s"'<>()[\]\\]+/gi;
const RELATIVE_PIN_REGEX =
  /(?:["'(=:]|\b)(\/pin\/(?!(?:create|pin-builder|share|save)\b)(?:[A-Za-z0-9_-]*--)?[A-Za-z0-9_-]{5,35}\/?(?:\?[^\s"'<>()[\]\\]*)?)/gi;

function isSupportedSocialRecipeUrl(
  rawUrl: string,
): { resolved: string; platform: Platform } | null {
  const resolved = resolveImportCandidateUrl(rawUrl);
  if (!resolved) return null;
  const platform = detectPlatform(resolved);
  if (!platform) return null;
  try {
    const u = new URL(resolved);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (platform === "youtube") {
      return extractYoutubeVideoId(resolved) ? { resolved, platform: "youtube" } : null;
    }
    if (platform === "instagram") {
      return extractInstagramCode(resolved) ? { resolved, platform: "instagram" } : null;
    }
    if (platform === "pinterest") {
      const host = u.hostname.toLowerCase();
      if (host === "pin.it" || host.endsWith(".pin.it")) {
        return u.pathname.length > 1 ? { resolved, platform: "pinterest" } : null;
      }
      return extractPinterestPinId(resolved) ? { resolved, platform: "pinterest" } : null;
    }
  } catch {
    return null;
  }
  return null;
}

function addFoundLink(
  found: Map<string, ParsedImportLink>,
  rawCandidate: string,
  hintTitle?: string,
  boardName?: string,
) {
  const supported = isSupportedSocialRecipeUrl(rawCandidate);
  if (!supported) return false;
  const normalizedUrl = normalizeSocialUrl(supported.resolved);
  const existing = found.get(normalizedUrl);
  if (!existing) {
    found.set(normalizedUrl, {
      url: supported.resolved,
      normalizedUrl,
      platform: supported.platform,
      ...(hintTitle ? { hintTitle } : {}),
      ...(boardName ? { boardName } : {}),
    });
  } else {
    if (!existing.hintTitle && hintTitle) existing.hintTitle = hintTitle;
    if (!existing.boardName && boardName) existing.boardName = boardName;
  }
  return true;
}

function extractInstagramCollectionFromObj(
  obj: Record<string, unknown>,
  fallbackCollection?: string,
): string | undefined {
  const labelValues = obj["label_values"];
  if (Array.isArray(labelValues)) {
    for (const lv of labelValues) {
      if (lv && typeof lv === "object" && !Array.isArray(lv)) {
        const lvObj = lv as Record<string, unknown>;
        if (lvObj["label"] === "Name" && typeof lvObj["value"] === "string") {
          const cleaned = cleanBoardLabel(lvObj["value"]);
          if (cleaned) return cleaned;
        }
      }
    }
  }

  for (const key of [
    "collection_name",
    "collectionName",
    "collection_title",
    "collectionTitle",
    "collection",
    "folder",
    "folder_name",
  ]) {
    if (typeof obj[key] === "string") {
      const cleaned = cleanBoardLabel(obj[key] as string);
      if (cleaned) return cleaned;
    }
  }

  const smd = obj["string_map_data"];
  if (smd && typeof smd === "object" && !Array.isArray(smd)) {
    const smdObj = smd as Record<string, unknown>;
    for (const smdKey of ["Collection Name", "Collection", "Folder", "Name"]) {
      const entry = smdObj[smdKey];
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const val = (entry as Record<string, unknown>)["value"];
        if (typeof val === "string") {
          const cleaned = cleanBoardLabel(val);
          if (cleaned) return cleaned;
        }
      }
    }
  }

  // Instagram nested collection container: { title: "chicken recipes", media: [...] } or { name: "food", items: [...] }
  if (
    (Array.isArray(obj["media"]) ||
      Array.isArray(obj["saved_saved_media"]) ||
      Array.isArray(obj["string_list_data"])) &&
    (typeof obj["title"] === "string" || typeof obj["name"] === "string")
  ) {
    const rawLabel = typeof obj["name"] === "string" ? obj["name"] : (obj["title"] as string);
    // Avoid using "Collection" placeholder header itself as label
    if (!/^collection$/i.test(rawLabel.trim())) {
      const cleaned = cleanBoardLabel(rawLabel);
      if (cleaned) return cleaned;
    }
  }

  return fallbackCollection;
}

function isInstagramCollectionHeaderMarker(obj: Record<string, unknown>): string | undefined {
  // Instagram's interleaved saved_saved_collections format puts a header object:
  // { title: "Collection", string_map_data: { Name: { value: "chicken recipes" }, ... } }
  // right before the media objects belonging to that collection.
  if (
    isPinterestPinObject(obj) ||
    Array.isArray(obj["media"]) ||
    Array.isArray(obj["pins"]) ||
    Array.isArray(obj["items"]) ||
    Array.isArray(obj["posts"]) ||
    Array.isArray(obj["dict"])
  ) {
    return undefined;
  }

  const titleVal = typeof obj["title"] === "string" ? obj["title"].trim() : "";
  const isCollectionTitle = /^collection$/i.test(titleVal);

  const hasPostUrl = Object.values(obj).some((v) => {
    if (
      typeof v === "string" &&
      (extractInstagramCode(v) || extractYoutubeVideoId(v) || extractPinterestPinId(v))
    )
      return true;
    if (v && typeof v === "object") {
      const href =
        (v as Record<string, unknown>)["href"] ??
        (v as Record<string, unknown>)["url"] ??
        (v as Record<string, unknown>)["link"];
      if (
        typeof href === "string" &&
        (extractInstagramCode(href) || extractYoutubeVideoId(href) || extractPinterestPinId(href))
      )
        return true;
    }
    return false;
  });

  const smd = obj["string_map_data"];
  if (smd && typeof smd === "object" && !Array.isArray(smd)) {
    const smdObj = smd as Record<string, unknown>;
    const nameEntry = smdObj["Name"] ?? smdObj["Collection Name"] ?? smdObj["Collection"];
    if (nameEntry && typeof nameEntry === "object" && !Array.isArray(nameEntry)) {
      const val = (nameEntry as Record<string, unknown>)["value"];
      if (typeof val === "string" && val.trim()) {
        if (isCollectionTitle || !hasPostUrl) {
          return cleanBoardLabel(val);
        }
      }
    }
  }

  if (isCollectionTitle && !hasPostUrl) {
    const label = obj["name"] ?? obj["title"];
    if (typeof label === "string") {
      const cleaned = cleanBoardLabel(label);
      if (cleaned && !/^collection$/i.test(cleaned)) return cleaned;
    }
  }

  return undefined;
}

function extractBoardFromJsonObj(
  obj: Record<string, unknown>,
  fallbackBoard?: string,
): string | undefined {
  const igCol = extractInstagramCollectionFromObj(obj, undefined);
  if (igCol) return igCol;

  if (typeof obj["board"] === "string") {
    const b = cleanBoardLabel(obj["board"]);
    if (b) return b;
  }
  if (obj["board"] && typeof obj["board"] === "object" && !Array.isArray(obj["board"])) {
    const boardObj = obj["board"] as Record<string, unknown>;
    if (typeof boardObj["name"] === "string") {
      const b = cleanBoardLabel(boardObj["name"]);
      if (b) return b;
    }
    if (typeof boardObj["title"] === "string") {
      const b = cleanBoardLabel(boardObj["title"]);
      if (b) return b;
    }
  }
  for (const key of ["board_name", "boardName", "boardTitle", "board_title", "section_name"]) {
    if (typeof obj[key] === "string") {
      const b = cleanBoardLabel(obj[key] as string);
      if (b) return b;
    }
  }
  // Board container object: { name: "Food", pins: [...] } or { title: "Food", items: [...] }
  if (
    (Array.isArray(obj["pins"]) || Array.isArray(obj["items"]) || Array.isArray(obj["sections"])) &&
    (typeof obj["name"] === "string" || typeof obj["title"] === "string")
  ) {
    const b = cleanBoardLabel(
      typeof obj["name"] === "string" ? obj["name"] : (obj["title"] as string),
    );
    if (b) return b;
  }
  return fallbackBoard;
}

function isPinterestPinObject(obj: Record<string, unknown>): boolean {
  const pinSignals = [
    "board",
    "board_name",
    "boardName",
    "pinner",
    "pin_url",
    "rich_metadata",
    "grid_title",
    "dominant_color",
    "repins",
    "repin_count",
  ];
  return pinSignals.some((k) => k in obj);
}

const GENERIC_HINT_TITLE_WORDS = new Set([
  "collection",
  "media",
  "saved",
  "instagram",
  "reel",
  "reels",
  "post",
  "posts",
  "video",
  "photo",
  "dict",
  "label_values",
]);

function cleanCandidateHintTitle(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  if (!trimmed || trimmed.length < 3) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return undefined;
  if (GENERIC_HINT_TITLE_WORDS.has(trimmed.toLowerCase())) return undefined;
  return trimmed.slice(0, 140);
}

function collectFromJsonValue(
  value: unknown,
  found: Map<string, ParsedImportLink>,
  contextTitle?: string,
  contextBoard?: string,
) {
  if (typeof value === "string") {
    let addedAny = false;
    const matches = value.match(URL_REGEX) ?? [];
    for (const raw of matches) {
      if (addFoundLink(found, raw, contextTitle, contextBoard)) addedAny = true;
    }
    if (!addedAny) {
      const trimmed = value.trim();
      if (/^\/?pin\//i.test(trimmed)) {
        addFoundLink(found, trimmed, contextTitle, contextBoard);
      } else {
        for (const m of value.matchAll(RELATIVE_PIN_REGEX)) {
          if (m[1]) addFoundLink(found, m[1], contextTitle, contextBoard);
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    let activeCollection = contextBoard;
    for (const item of value) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const headerCollection = isInstagramCollectionHeaderMarker(item as Record<string, unknown>);
        if (headerCollection) {
          activeCollection = headerCollection;
          continue;
        }
      }
      collectFromJsonValue(item, found, contextTitle, activeCollection);
    }
    return;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const boardHere = extractBoardFromJsonObj(obj, contextBoard);
    const candidateTitle =
      cleanCandidateHintTitle(obj["title"]) ??
      cleanCandidateHintTitle(obj["grid_title"]) ??
      (!Array.isArray(obj["pins"]) && !Array.isArray(obj["items"])
        ? cleanCandidateHintTitle(obj["name"])
        : undefined) ??
      cleanCandidateHintTitle(obj["description"])?.slice(0, 120) ??
      cleanCandidateHintTitle(obj["note"])?.slice(0, 120) ??
      contextTitle;

    for (const directKey of ["href", "uri", "url"]) {
      const directVal = obj[directKey];
      if (typeof directVal === "string" && directVal.trim()) {
        addFoundLink(found, directVal, candidateTitle, boardHere);
      }
    }

    const beforeCount = found.size;
    for (const [k, v] of Object.entries(obj)) {
      // Handle keyed map of boards or inherit collection name (boardHere)
      const mapBoard =
        boardHere ??
        (Array.isArray(v) &&
        ![
          "pins",
          "items",
          "saved_saved_media",
          "saved_saved_collections",
          "media",
          "data",
          "sections",
          "string_list_data",
          "label_values",
          "dict",
          "posts",
        ].includes(k)
          ? (cleanBoardLabel(k) ?? contextBoard)
          : contextBoard);
      collectFromJsonValue(v, found, candidateTitle, mapBoard);
    }

    // Fallback for Pinterest export records that only carry numeric `id` + board/pin metadata (and external recipe `link`)
    if (
      found.size === beforeCount &&
      isPinterestPinObject(obj) &&
      typeof obj["id"] === "string" &&
      /^\d{6,25}$/.test(obj["id"].trim())
    ) {
      addFoundLink(
        found,
        `https://www.pinterest.com/pin/${obj["id"].trim()}/`,
        candidateTitle,
        boardHere,
      );
    }
  }
}

function scanHtmlStructuralLinks(content: string, found: Map<string, ParsedImportLink>) {
  // Walk headings, board attributes, and anchors in source order (handles relative /pin/... and board headers cleanly in Node and browser)
  const tokenRegex =
    /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>|data-board-name=["']([^"']+)["']|<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let currentBoard: string | undefined;

  for (const match of content.matchAll(tokenRegex)) {
    const headingText = match[1];
    const dataBoard = match[2];
    const anchorAttrs = match[3];
    const anchorBody = match[4];

    if (headingText !== undefined) {
      const cleaned = cleanBoardLabel(decodeBasicEntities(headingText));
      if (cleaned) currentBoard = cleaned;
      continue;
    }

    if (dataBoard !== undefined) {
      const cleaned = cleanBoardLabel(decodeBasicEntities(dataBoard));
      if (cleaned) currentBoard = cleaned;
      continue;
    }

    if (anchorAttrs !== undefined) {
      const hrefMatch = anchorAttrs.match(/href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
      const rawHref = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "";
      if (!rawHref) continue;

      const attrBoardMatch = anchorAttrs.match(
        /data-(?:pin-)?board(?:-name)?\s*=\s*(?:"([^"]+)"|'([^']+)')/i,
      );
      const localBoard = cleanBoardLabel(
        decodeBasicEntities(attrBoardMatch?.[1] ?? attrBoardMatch?.[2] ?? ""),
      );

      const rawText = decodeBasicEntities((anchorBody ?? "").replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
      const attrTitleMatch = anchorAttrs.match(
        /(?:title|aria-label)\s*=\s*(?:"([^"]+)"|'([^']+)')/i,
      );
      const attrTitle = decodeBasicEntities(
        attrTitleMatch?.[1] ?? attrTitleMatch?.[2] ?? "",
      ).trim();

      const hint =
        rawText && !rawText.startsWith("http") && rawText.length > 2 && rawText.length < 140
          ? rawText
          : attrTitle && attrTitle.length > 2 && attrTitle.length < 140
            ? attrTitle
            : undefined;

      addFoundLink(found, rawHref, hint, localBoard ?? currentBoard);
    }
  }
}

export function parseImportFileContent(
  content: string,
  fileName: string,
  existingUrls: string[],
): BulkParseResult {
  const found = new Map<string, ParsedImportLink>();
  const lower = fileName.toLowerCase();

  let parsedAsJson = false;
  if (
    lower.endsWith(".json") ||
    content.trimStart().startsWith("{") ||
    content.trimStart().startsWith("[")
  ) {
    try {
      const parsed: unknown = JSON.parse(content);
      collectFromJsonValue(parsed, found);
      parsedAsJson = true;
    } catch {
      // Fall back to HTML/text URL scanning if JSON parsing fails
    }
  }

  if (!parsedAsJson) {
    // 1. Browser DOMParser pass for accurate DOM ancestry (board wrappers & headings)
    if (typeof DOMParser !== "undefined") {
      try {
        const doc = new DOMParser().parseFromString(content, "text/html");
        let activeBoard: string | undefined;
        const nodes = doc.querySelectorAll("h1, h2, h3, h4, [data-board-name], a[href]");
        nodes.forEach((el) => {
          const tag = el.tagName.toLowerCase();
          if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4") {
            const b = cleanBoardLabel(el.textContent);
            if (b) activeBoard = b;
            return;
          }
          if (el.hasAttribute("data-board-name") && tag !== "a") {
            const b = cleanBoardLabel(el.getAttribute("data-board-name"));
            if (b) activeBoard = b;
            return;
          }
          const href = el.getAttribute("href");
          if (!href) return;
          const ancestorBoardEl = el.closest("[data-board-name], [data-board]");
          const attrBoard = cleanBoardLabel(
            el.getAttribute("data-board-name") ??
              el.getAttribute("data-pin-board") ??
              ancestorBoardEl?.getAttribute("data-board-name") ??
              ancestorBoardEl?.getAttribute("data-board"),
          );
          const text = el.textContent?.replace(/\s+/g, " ").trim();
          const ariaTitle = el.getAttribute("title") ?? el.getAttribute("aria-label") ?? "";
          const hint =
            text && !text.startsWith("http") && text.length > 2 && text.length < 140
              ? text
              : ariaTitle.trim().length > 2 && ariaTitle.trim().length < 140
                ? ariaTitle.trim()
                : undefined;

          addFoundLink(found, href, hint, attrBoard ?? activeBoard);
        });
      } catch {
        // ignore DOMParser errors
      }
    }

    // 2. Source-order structural HTML scanner (works identically in Node tests & enriches missing board metadata)
    scanHtmlStructuralLinks(content, found);

    // 3. Raw text fallback scan for full URLs and relative /pin/... links inside inline scripts/JSON blobs
    const matches = content.match(URL_REGEX) ?? [];
    for (const raw of matches) {
      addFoundLink(found, raw);
    }
    for (const m of content.matchAll(RELATIVE_PIN_REGEX)) {
      if (m[1]) addFoundLink(found, m[1]);
    }
  }

  const isAlreadyInVault = buildVaultUrlMatcher(existingUrls);

  const all = Array.from(found.values());
  const links = all.filter((item) => !isAlreadyInVault(item.url));
  const newUrlSet = new Set(links.map((l) => l.normalizedUrl));

  const boardStats = new Map<string, { count: number; newCount: number }>();
  for (const item of all) {
    if (!item.boardName) continue;
    const entry = boardStats.get(item.boardName) ?? { count: 0, newCount: 0 };
    entry.count += 1;
    if (newUrlSet.has(item.normalizedUrl)) entry.newCount += 1;
    boardStats.set(item.boardName, entry);
  }

  const boards: DetectedBoard[] = Array.from(boardStats.entries())
    .map(([name, counts]) => ({ name, count: counts.count, newCount: counts.newCount }))
    .sort((a, b) => b.newCount - a.newCount || a.name.localeCompare(b.name));

  const igCount = all.filter((i) => i.platform === "instagram").length;
  const pinCount = all.filter((i) => i.platform === "pinterest").length;
  const exportKind: BulkParseResult["exportKind"] =
    igCount > 0 && igCount >= pinCount ? "instagram" : pinCount > 0 ? "pinterest" : "generic";

  return {
    totalFound: all.length,
    duplicateCount: all.length - links.length,
    links,
    boards,
    exportKind,
  };
}

export interface SharedRecipePayload {
  url: string;
  normalizedUrl: string;
  platform: Platform;
  notes?: string;
  hintTitle?: string;
}

export function extractSharedRecipeInput(params: {
  share_url?: string | undefined;
  share_text?: string | undefined;
  share_title?: string | undefined;
}): SharedRecipePayload | null {
  const candidates: string[] = [];
  if (params.share_url?.trim()) {
    candidates.push(params.share_url.trim());
  }
  if (params.share_text?.trim()) {
    const matches = params.share_text.match(URL_REGEX) ?? [];
    for (const m of matches) {
      candidates.push(m.replace(/[.,;!?]+$/, ""));
    }
  }

  for (const raw of candidates) {
    const resolved = resolveImportCandidateUrl(raw) ?? raw;
    const platform = detectPlatform(resolved);
    if (!platform || !isSafeHttpUrl(resolved)) continue;
    const textWithoutUrl = params.share_text?.replace(raw, "").trim();
    const hintTitle = params.share_title?.trim() || undefined;
    const notes = textWithoutUrl && textWithoutUrl.length > 3 ? textWithoutUrl : undefined;

    return {
      url: resolved,
      normalizedUrl: normalizeSocialUrl(resolved),
      platform,
      ...(notes ? { notes } : {}),
      ...(hintTitle ? { hintTitle } : {}),
    };
  }

  return null;
}

export function parsePastedRecipeUrls(rawInput: string): ParsedImportLink[] {
  const tokens = rawInput
    .split(/[\s,\n\r]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const seenKeys = new Set<string>();
  const links: ParsedImportLink[] = [];

  for (const token of tokens) {
    const resolved = resolveImportCandidateUrl(token);
    if (!resolved || !isSafeHttpUrl(resolved)) continue;
    const platform = detectPlatform(resolved);
    if (!platform) continue;
    const normalizedUrl = normalizeSocialUrl(resolved);
    const key = normalizeUrlComparisonKey(normalizedUrl) || normalizedUrl.toLowerCase();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    links.push({
      url: resolved,
      normalizedUrl,
      platform,
    });
  }

  return links;
}

export function checkRecipeExistsInVault(
  candidate: { url?: string; title?: string },
  existingRecipes: Array<{ source_url?: string | null; title?: string }>,
): boolean {
  if (candidate.url) {
    const normCandidate = normalizeSocialUrl(candidate.url);
    const foundByUrl = existingRecipes.some((r) => {
      if (!r.source_url) return false;
      return (
        areSocialUrlsEquivalent(r.source_url, candidate.url!) ||
        normalizeSocialUrl(r.source_url) === normCandidate
      );
    });
    if (foundByUrl) return true;
  }
  if (candidate.title && candidate.title.trim().length > 2) {
    const candidateTitleLower = candidate.title.trim().toLowerCase();
    const foundByTitle = existingRecipes.some((r) => {
      if (!r.title) return false;
      const rTitleLower = r.title.trim().toLowerCase();
      return (
        rTitleLower === candidateTitleLower ||
        rTitleLower.includes(candidateTitleLower) ||
        candidateTitleLower.includes(rTitleLower)
      );
    });
    if (foundByTitle) return true;
  }
  return false;
}

/**
 * Clears any stale seenUrls or import history cache in localStorage or sessionStorage
 * to guarantee that only truly saved recipes in the database table are marked as 'Already in Vault'.
 */
export function clearStaleSeenUrlsState(): void {
  if (typeof window === "undefined") return;
  try {
    const knownKeys = [
      "seenUrls",
      "seen_urls",
      "seenUrlsList",
      "syncchef_seen_urls",
      "syncchef_seenUrls",
      "imported_urls",
      "syncchef_imported_urls",
      "syncchef_import_history",
      "import_history",
      "syncchef_imported_history",
      "importedUrls",
    ];
    for (const k of knownKeys) {
      try {
        window.localStorage.removeItem(k);
        window.sessionStorage?.removeItem(k);
      } catch {
        // ignore
      }
    }
    if (window.localStorage) {
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const key = window.localStorage.key(i);
        if (
          key &&
          (/seen_?urls?/i.test(key) ||
            /imported_?urls?/i.test(key) ||
            /syncchef_.*seen/i.test(key) ||
            /import_?history/i.test(key))
        ) {
          toRemove.push(key);
        }
      }
      toRemove.forEach((k) => {
        try {
          window.localStorage.removeItem(k);
        } catch {
          // ignore
        }
      });
    }
  } catch {
    // Ignore storage errors in restricted iframes
  }
}
