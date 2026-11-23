export interface ExtractedPlaylistVideo {
  videoId: string;
  url: string;
  title: string;
  thumbnailUrl: string;
}

export interface PlaylistPageParseResult {
  videos: ExtractedPlaylistVideo[];
  continuationToken: string | null;
}

const VIDEO_ID_REGEX = /^[A-Za-z0-9_-]{6,20}$/;

function readRunsOrSimpleText(titleObj: unknown): string | null {
  if (!titleObj || typeof titleObj !== "object") return null;
  const obj = titleObj as { simpleText?: unknown; runs?: unknown };
  if (typeof obj.simpleText === "string" && obj.simpleText.trim()) {
    return obj.simpleText.trim();
  }
  if (Array.isArray(obj.runs)) {
    const joined = obj.runs
      .map((r) =>
        r && typeof r === "object" && typeof (r as { text?: unknown }).text === "string"
          ? (r as { text: string }).text
          : "",
      )
      .join("")
      .trim();
    if (joined) return joined;
  }
  return null;
}

/**
 * Recursively traverses a parsed YouTube `ytInitialData` or `/youtubei/v1/browse` JSON object
 * to collect all `playlistVideoRenderer` entries and the next `continuationToken` for pagination.
 */
export function extractPlaylistVideosAndContinuation(root: unknown): PlaylistPageParseResult {
  const byId = new Map<string, ExtractedPlaylistVideo>();
  let continuationToken: string | null = null;

  const stack: unknown[] = [root];
  const visited = new Set<object>();

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i--) {
        stack.push(current[i]);
      }
      continue;
    }

    const record = current as Record<string, unknown>;

    // 1. Check playlistVideoRenderer
    const pvr = record["playlistVideoRenderer"];
    if (pvr && typeof pvr === "object") {
      const vidObj = pvr as Record<string, unknown>;
      const videoId = typeof vidObj["videoId"] === "string" ? vidObj["videoId"].trim() : "";
      if (VIDEO_ID_REGEX.test(videoId) && !byId.has(videoId)) {
        const title = readRunsOrSimpleText(vidObj["title"]) ?? `YouTube Video (${videoId})`;
        byId.set(videoId, {
          videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          title,
          thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        });
      }
    }

    // 2. Check continuationItemRenderer (current YouTube playlist pagination token)
    if (!continuationToken) {
      const cir = record["continuationItemRenderer"];
      if (cir && typeof cir === "object") {
        const endpoint = (cir as Record<string, unknown>)["continuationEndpoint"] as
          Record<string, unknown> | undefined;
        const cmd = endpoint?.["continuationCommand"] as Record<string, unknown> | undefined;
        if (typeof cmd?.["token"] === "string" && cmd["token"].trim()) {
          continuationToken = cmd["token"].trim();
        }
      }
    }

    // 3. Fallback check nextContinuationData
    if (!continuationToken) {
      const ncd = record["nextContinuationData"];
      if (ncd && typeof ncd === "object") {
        const token = (ncd as Record<string, unknown>)["continuation"];
        if (typeof token === "string" && token.trim()) {
          continuationToken = token.trim();
        }
      }
    }

    const keys = Object.keys(record);
    for (let i = keys.length - 1; i >= 0; i--) {
      const key = keys[i];
      if (!key || key === "playlistVideoRenderer") continue;
      stack.push(record[key]);
    }
  }

  return {
    videos: Array.from(byId.values()),
    continuationToken,
  };
}

export function extractInnertubeConfig(html: string): {
  apiKey: string | null;
  clientVersion: string;
} {
  const apiKeyMatch = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([A-Za-z0-9_-]{20,80})"/);
  const versionMatch =
    html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]{3,40})"/) ??
    html.match(/"clientVersion"\s*:\s*"([^"]{3,40})"/);

  return {
    apiKey: apiKeyMatch?.[1] ?? null,
    clientVersion: versionMatch?.[1] ?? "2.20250101.00.00",
  };
}

export interface YoutubeDataApiPageResult {
  videos: ExtractedPlaylistVideo[];
  nextPageToken: string | null;
  skippedUnavailable: number;
}

function pickSafeThumbnailUrl(thumbnails: unknown, videoId: string): string {
  const fallback = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  if (!thumbnails || typeof thumbnails !== "object") return fallback;

  const thumbs = thumbnails as Record<string, { url?: unknown } | undefined>;
  const candidates = [
    thumbs["high"]?.url,
    thumbs["medium"]?.url,
    thumbs["standard"]?.url,
    thumbs["maxres"]?.url,
    thumbs["default"]?.url,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    try {
      const u = new URL(candidate);
      if (u.protocol === "https:" || u.protocol === "http:") {
        return u.toString();
      }
    } catch {
      // ignore invalid URL
    }
  }
  return fallback;
}

/**
 * Parses a single page JSON payload from YouTube Data API v3 `/youtube/v3/playlistItems?part=snippet`.
 */
export function parseYoutubeDataApiPlaylistItemsPage(json: unknown): YoutubeDataApiPageResult {
  if (!json || typeof json !== "object") {
    return { videos: [], nextPageToken: null, skippedUnavailable: 0 };
  }

  const record = json as Record<string, unknown>;
  const rawItems = Array.isArray(record["items"]) ? record["items"] : [];
  const videos: ExtractedPlaylistVideo[] = [];
  const seenIds = new Set<string>();
  let skippedUnavailable = 0;

  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const snippet = (entry as Record<string, unknown>)["snippet"];
    if (!snippet || typeof snippet !== "object") continue;

    const snippetObj = snippet as Record<string, unknown>;
    const resourceId = snippetObj["resourceId"];
    if (!resourceId || typeof resourceId !== "object") continue;

    const resourceObj = resourceId as Record<string, unknown>;
    const rawVideoId =
      typeof resourceObj["videoId"] === "string" ? resourceObj["videoId"].trim() : "";
    if (!VIDEO_ID_REGEX.test(rawVideoId) || seenIds.has(rawVideoId)) continue;

    const rawTitle = typeof snippetObj["title"] === "string" ? snippetObj["title"].trim() : "";
    if (rawTitle === "Private video" || rawTitle === "Deleted video") {
      skippedUnavailable++;
      continue;
    }

    seenIds.add(rawVideoId);
    videos.push({
      videoId: rawVideoId,
      url: `https://www.youtube.com/watch?v=${rawVideoId}`,
      title: rawTitle || `YouTube Video (${rawVideoId})`,
      thumbnailUrl: pickSafeThumbnailUrl(snippetObj["thumbnails"], rawVideoId),
    });
  }

  const rawToken = record["nextPageToken"];
  const nextPageToken =
    typeof rawToken === "string" && rawToken.trim().length > 0 ? rawToken.trim() : null;

  return {
    videos,
    nextPageToken,
    skippedUnavailable,
  };
}
