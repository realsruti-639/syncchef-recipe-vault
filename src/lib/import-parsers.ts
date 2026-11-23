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

export function extractYoutubeVideoId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    if (host === "youtu.be" || host.endsWith(".youtu.be")) {
      const id = u.pathname.split("/").filter(Boolean)[0];
      return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
    }
    if (host.includes("youtube.com")) {
      if (u.pathname.startsWith("/shorts/")) {
        const id = u.pathname.split("/")[2];
        return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
      }
      if (u.pathname.startsWith("/embed/")) {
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
  const candidate = resolveImportCandidateUrl(rawUrl) ?? rawUrl.trim();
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
  const resolved = resolveImportCandidateUrl(rawUrl) ?? rawUrl.trim();
  try {
    const u = new URL(resolved);
    const ytId = extractYoutubeVideoId(resolved);
    if (ytId) {
      return u.pathname.startsWith("/shorts/")
        ? `https://www.youtube.com/shorts/${ytId}`
        : `https://www.youtube.com/watch?v=${ytId}`;
    }
    const ig = extractInstagramCode(resolved);
    if (ig) {
      return `https://www.instagram.com/${ig.kind}/${ig.code}/`;
    }
    const pinId = extractPinterestPinId(resolved);
    if (pinId) {
      return `https://www.pinterest.com/pin/${pinId}/`;
    }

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

export function areSocialUrlsEquivalent(urlA: string, urlB: string): boolean {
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

function extractBoardFromJsonObj(
  obj: Record<string, unknown>,
  fallbackBoard?: string,
): string | undefined {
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
    for (const item of value) collectFromJsonValue(item, found, contextTitle, contextBoard);
    return;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const boardHere = extractBoardFromJsonObj(obj, contextBoard);
    const candidateTitle =
      typeof obj["title"] === "string" && obj["title"].trim()
        ? obj["title"].trim().slice(0, 140)
        : typeof obj["grid_title"] === "string" && obj["grid_title"].trim()
          ? obj["grid_title"].trim().slice(0, 140)
          : typeof obj["name"] === "string" &&
              !Array.isArray(obj["pins"]) &&
              !Array.isArray(obj["items"])
            ? obj["name"].trim().slice(0, 140)
            : typeof obj["description"] === "string" && obj["description"].trim()
              ? obj["description"].trim().slice(0, 120)
              : typeof obj["note"] === "string" && obj["note"].trim()
                ? obj["note"].trim().slice(0, 120)
                : contextTitle;

    const beforeCount = found.size;
    for (const [k, v] of Object.entries(obj)) {
      // Handle keyed map of boards: { "Food": [ ...pins... ], "Outfits": [ ... ] }
      const mapBoard =
        Array.isArray(v) && !["pins", "items", "saved_saved_media", "data", "sections"].includes(k)
          ? (cleanBoardLabel(k) ?? boardHere)
          : boardHere;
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

  const all = Array.from(found.values());
  const links = all.filter(
    (item) => !existingUrls.some((existing) => areSocialUrlsEquivalent(existing, item.url)),
  );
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

  return {
    totalFound: all.length,
    duplicateCount: all.length - links.length,
    links,
    boards,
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
