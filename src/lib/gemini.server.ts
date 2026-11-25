import dns from "node:dns";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

// Force IPv4 DNS resolution so Node.js on Cloud Run never hangs on broken IPv6 routes to generativelanguage.googleapis.com
try {
  dns.setDefaultResultOrder?.("ipv4first");
} catch {
  // Ignore in runtimes where not supported
}

export const PREFERRED_FLASH_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-4-argon",
  "gemini-4-hydrogen",
] as const;

export const DEFAULT_GEMINI_MODEL = PREFERRED_FLASH_MODELS[0];
export const DEFAULT_GEMINI_TIMEOUT_MS = 45_000;
const INDIVIDUAL_ATTEMPT_TIMEOUT_MS = 12_000;

const DISCOVERY_CACHE_TTL_MS = 30 * 60 * 1000;
const DISCOVERY_TIMEOUT_MS = 8_000;
const MAX_RETRIES_PER_MODEL = 1;
const BASE_BACKOFF_MS = 350;

export interface GeminiApiModelEntry {
  name?: string | undefined;
  displayName?: string | undefined;
  supportedGenerationMethods?: string[] | undefined;
}

export interface GeminiModelStatusInfo {
  activeModel: string;
  candidates: string[];
  discoveredAt: string;
  source: "api" | "fallback";
}

interface DiscoveryCacheEntry {
  candidates: string[];
  activeModel: string;
  fetchedAtMs: number;
  source: "api" | "fallback";
}

let cachedDiscovery: DiscoveryCacheEntry | null = null;
let inFlightDiscovery: Promise<DiscoveryCacheEntry> | null = null;

function stripModelPrefix(rawName: string): string {
  return rawName.replace(/^models\//i, "").trim();
}

function isDisallowedOrSpecializedFlashModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (!lower.startsWith("gemini-")) return true;
  if (
    lower === "gemini-pro" ||
    lower.startsWith("gemini-pro-") ||
    lower.includes("gemini-1.") ||
    lower.includes("gemini-2.0") ||
    lower.includes("gemini-2.5") ||
    lower.includes("gemini-ultra") ||
    lower.includes("gemini-nano")
  ) {
    return true;
  }
  if (
    lower.includes("-tts") ||
    lower.includes("-image") ||
    lower.includes("-audio") ||
    lower.includes("native-audio") ||
    lower.includes("-live") ||
    lower.includes("vision") ||
    lower.includes("embedding") ||
    lower.includes("robotics") ||
    lower.includes("computer-use") ||
    lower.includes("deep-research")
  ) {
    return true;
  }
  return false;
}

/**
 * Pure selector: builds an ordered cascade of active Flash models supporting generateContent.
 * Filters live models returned by v1beta/models:
 *   1. Supported generation method includes generateContent
 *   2. Excludes deprecated gemini-1.*, gemini-2.0, gemini-2.5, vision/tts/audio
 *   3. Prioritizes PREFERRED_FLASH_MODELS in defined cascade order
 *   4. Appends any other active flash models (sorted newest version first) and text models
 *   5. Guarantees full PREFERRED_FLASH_MODELS cascade fallback
 */
export function selectBestFlashModelCandidates(models?: GeminiApiModelEntry[]): string[] {
  if (!models || models.length === 0) {
    return [...PREFERRED_FLASH_MODELS];
  }

  const eligibleIds: string[] = [];
  const seen = new Set<string>();

  for (const entry of models) {
    if (!entry?.name) continue;
    const methods = entry.supportedGenerationMethods ?? [];
    if (methods.length > 0 && !methods.includes("generateContent")) continue;
    const id = stripModelPrefix(entry.name);
    if (!id || seen.has(id) || isDisallowedOrSpecializedFlashModel(id)) continue;
    seen.add(id);
    eligibleIds.push(id);
  }

  const ordered: string[] = [];

  // 1. Prioritize preferred cascade models in their exact defined order if discovered
  for (const pref of PREFERRED_FLASH_MODELS) {
    if (seen.has(pref)) {
      ordered.push(pref);
    }
  }

  // 2. Other flash models sorted newest first
  const otherFlash = eligibleIds
    .filter((id) => !ordered.includes(id) && id.toLowerCase().includes("flash"))
    .sort((a, b) => {
      const aExp = /-(exp|preview)/i.test(a) ? 1 : 0;
      const bExp = /-(exp|preview)/i.test(b) ? 1 : 0;
      if (aExp !== bExp) return aExp - bExp;
      return b.localeCompare(a, undefined, { numeric: true });
    });

  for (const f of otherFlash) {
    ordered.push(f);
  }

  // 3. Other text models (e.g. gemini-4-*)
  const otherText = eligibleIds
    .filter((id) => !ordered.includes(id))
    .sort((a, b) => {
      const aExp = /-(exp|preview)/i.test(a) ? 1 : 0;
      const bExp = /-(exp|preview)/i.test(b) ? 1 : 0;
      if (aExp !== bExp) return aExp - bExp;
      return b.localeCompare(a, undefined, { numeric: true });
    });

  for (const t of otherText) {
    ordered.push(t);
  }

  // 4. Ensure all preferred cascade models are present in the list even if not yet listed in v1beta/models
  for (const pref of PREFERRED_FLASH_MODELS) {
    if (!ordered.includes(pref)) {
      ordered.push(pref);
    }
  }

  return ordered.length > 0 ? ordered : [...PREFERRED_FLASH_MODELS];
}

/**
 * Configure thinking safely per model family so requests finish in 2-5 seconds without 400 errors or timeouts:
 * - Do NOT pass thinkingBudget to Gemini 3 or Gemini 4 models (only valid on Gemini 2.5 and causes 400 on 3/4).
 * - For gemini-3.5-flash-lite and gemini-3.6-flash: thinkingLevel: ThinkingLevel.MINIMAL
 * - For gemini-3.8-flash and gemini-4-* models: thinkingLevel: ThinkingLevel.LOW
 */
export function getThinkingConfigForModel(model: string): Record<string, unknown> {
  const lower = model.toLowerCase();
  if (lower.includes("gemini-3.5-flash-lite") || lower.includes("gemini-3.6-flash")) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (
    lower.includes("gemini-3.8-flash") ||
    lower.startsWith("gemini-4") ||
    lower.includes("gemini-4-")
  ) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  if (lower.startsWith("gemini-3") || lower.startsWith("gemini-4")) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  return { thinkingBudget: 0 };
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env["GEMINI_API_KEY"]?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Add your Gemini API key in Settings > Secrets to use AI features.",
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

async function queryAvailableModelsFromApi(apiKey: string): Promise<string[]> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(endpoint, {
    method: "GET",
    signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    headers: {
      Accept: "application/json",
      "User-Agent": "aistudio-build",
    },
  });
  if (!res.ok) {
    throw new Error(`Gemini models discovery failed with HTTP ${res.status}`);
  }
  const data = (await res.json()) as { models?: GeminiApiModelEntry[] };
  const models = Array.isArray(data.models) ? data.models : [];
  return selectBestFlashModelCandidates(models);
}

async function discoverGeminiFlashModels(options?: {
  forceRefresh?: boolean;
}): Promise<DiscoveryCacheEntry> {
  const now = Date.now();
  if (
    !options?.forceRefresh &&
    cachedDiscovery &&
    now - cachedDiscovery.fetchedAtMs < DISCOVERY_CACHE_TTL_MS
  ) {
    return cachedDiscovery;
  }

  if (inFlightDiscovery && !options?.forceRefresh) {
    return inFlightDiscovery;
  }

  const runner = (async (): Promise<DiscoveryCacheEntry> => {
    const apiKey = process.env["GEMINI_API_KEY"]?.trim();
    if (!apiKey) {
      return {
        candidates: [...PREFERRED_FLASH_MODELS],
        activeModel: PREFERRED_FLASH_MODELS[0],
        fetchedAtMs: Date.now(),
        source: "fallback",
      };
    }

    try {
      const candidates = await queryAvailableModelsFromApi(apiKey);
      const entry: DiscoveryCacheEntry = {
        candidates,
        activeModel: candidates[0] ?? PREFERRED_FLASH_MODELS[0],
        fetchedAtMs: Date.now(),
        source: "api",
      };
      cachedDiscovery = entry;
      return entry;
    } catch (err) {
      console.warn(
        "[Gemini] Live model discovery unavailable, using resilient default cascade:",
        err instanceof Error ? err.message : String(err),
      );
      if (cachedDiscovery) return cachedDiscovery;
      const fallbackEntry: DiscoveryCacheEntry = {
        candidates: [...PREFERRED_FLASH_MODELS],
        activeModel: PREFERRED_FLASH_MODELS[0],
        fetchedAtMs: Date.now(),
        source: "fallback",
      };
      cachedDiscovery = fallbackEntry;
      return fallbackEntry;
    } finally {
      inFlightDiscovery = null;
    }
  })();

  inFlightDiscovery = runner;
  return runner;
}

/**
 * Dynamically resolves and caches the best active Gemini Flash model supporting generateContent.
 * Zero hardcoded dead models; auto-heals if models are deprecated or rotated.
 */
export async function getActiveGeminiModel(options?: { forceRefresh?: boolean }): Promise<string> {
  const discovery = await discoverGeminiFlashModels(options);
  return discovery.activeModel;
}

export async function getActiveGeminiModelStatus(options?: {
  forceRefresh?: boolean;
}): Promise<GeminiModelStatusInfo> {
  const discovery = await discoverGeminiFlashModels(options);
  return {
    activeModel: discovery.activeModel,
    candidates: [...discovery.candidates],
    discoveredAt: new Date(discovery.fetchedAtMs).toISOString(),
    source: discovery.source,
  };
}

export function demoteFailedModelInCache(failedModel: string, workingModel?: string) {
  if (!cachedDiscovery) {
    cachedDiscovery = {
      candidates: [...PREFERRED_FLASH_MODELS],
      activeModel: PREFERRED_FLASH_MODELS[0],
      fetchedAtMs: Date.now(),
      source: "fallback",
    };
  }
  const remaining = cachedDiscovery.candidates.filter((m) => m !== failedModel);
  if (workingModel) {
    const reordered = [workingModel, ...remaining.filter((m) => m !== workingModel)];
    cachedDiscovery = {
      ...cachedDiscovery,
      candidates: reordered,
      activeModel: workingModel,
    };
  } else if (remaining.length > 0) {
    cachedDiscovery = {
      ...cachedDiscovery,
      candidates: remaining,
      activeModel: remaining[0]!,
    };
  }
}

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

export function isModelNotFoundError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 404) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes("404") ||
    msg.includes("not_found") ||
    msg.includes("no longer available") ||
    msg.includes("is not found") ||
    msg.includes("not supported for generatecontent") ||
    (msg.includes("not supported") && msg.includes("model")) ||
    (status === 400 &&
      (msg.includes("model") ||
        msg.includes("not supported") ||
        msg.includes("unknown model") ||
        msg.includes("no longer available")))
  ) {
    return true;
  }
  return false;
}

export function isRateLimitError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 429) return true;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("quota exceeded")
  );
}

export function isRetryableGeminiError(err: unknown): boolean {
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

export type GeminiPartInput =
  | { text: string }
  | { fileData: { fileUri: string; mimeType: string } }
  | { inlineData: { mimeType: string; data: string } };

export async function callGeminiWithAutoModel(
  contentsOrParams:
    | string
    | { parts: GeminiPartInput[] }
    | {
        contents: string | { parts: GeminiPartInput[] };
        systemInstruction?: string;
        responseSchema?: Record<string, unknown>;
        lowLatency?: boolean;
        timeoutMs?: number;
        tools?: Array<{ googleSearch?: Record<string, unknown> }>;
        ai?: GoogleGenAI;
      },
  options?: {
    systemInstruction?: string;
    responseSchema?: Record<string, unknown>;
    timeoutMs?: number;
    tools?: Array<{ googleSearch?: Record<string, unknown> }>;
    lowLatency?: boolean;
    ai?: GoogleGenAI;
  },
) {
  let contents: string | { parts: GeminiPartInput[] };
  let systemInstruction = "You are a professional chef and recipe extraction assistant.";
  let responseSchema: Record<string, unknown> | undefined;
  let timeoutMs: number | undefined;
  let tools: Array<{ googleSearch?: Record<string, unknown> }> | undefined;
  let lowLatency: boolean | undefined;
  let aiInstance: GoogleGenAI | undefined;

  if (contentsOrParams && typeof contentsOrParams === "object" && "contents" in contentsOrParams) {
    contents = contentsOrParams.contents;
    if (contentsOrParams.systemInstruction) systemInstruction = contentsOrParams.systemInstruction;
    responseSchema = contentsOrParams.responseSchema;
    timeoutMs = contentsOrParams.timeoutMs;
    tools = contentsOrParams.tools;
    lowLatency = contentsOrParams.lowLatency;
    aiInstance = contentsOrParams.ai;
  } else {
    contents = contentsOrParams as string | { parts: GeminiPartInput[] };
    if (options?.systemInstruction) systemInstruction = options.systemInstruction;
    responseSchema = options?.responseSchema;
    timeoutMs = options?.timeoutMs;
    tools = options?.tools;
    lowLatency = options?.lowLatency;
    aiInstance = options?.ai;
  }

  const ai = aiInstance ?? getGeminiClient();
  return await generateContentWithModelFallback(ai, {
    contents,
    systemInstruction,
    responseSchema,
    timeoutMs,
    tools,
    lowLatency,
  });
}

export async function generateContentWithModelFallback(
  ai: GoogleGenAI,
  params: {
    contents: string | { parts: GeminiPartInput[] };
    systemInstruction: string;
    responseSchema?: Record<string, unknown> | undefined;
    lowLatency?: boolean;
    timeoutMs?: number | undefined;
    tools?: Array<{ googleSearch?: Record<string, unknown> }> | undefined;
  },
) {
  let discovery: DiscoveryCacheEntry;
  if (cachedDiscovery) {
    discovery = cachedDiscovery;
  } else {
    discovery = await discoverGeminiFlashModels();
  }
  let lastError: unknown;
  const attemptedModels = new Set<string>();

  for (let pass = 0; pass < 2; pass++) {
    const candidates = discovery.candidates.filter((m) => !attemptedModels.has(m));
    let saw404Only = candidates.length > 0;

    for (const model of candidates) {
      attemptedModels.add(model);
      const thinkingConfig = getThinkingConfigForModel(model);

      for (let attempt = 0; attempt <= MAX_RETRIES_PER_MODEL; attempt++) {
        try {
          // Strict 12000ms timeout per model attempt: fails fast on hung sockets and immediately moves to next model
          const response = await ai.models.generateContent({
            model,
            contents: params.contents,
            config: {
              systemInstruction: params.systemInstruction,
              abortSignal: AbortSignal.timeout(INDIVIDUAL_ATTEMPT_TIMEOUT_MS),
              ...(params.responseSchema
                ? {
                    responseMimeType: "application/json",
                    responseSchema: params.responseSchema,
                  }
                : {}),
              // Do NOT pass tools: [{ googleSearch: {} }] — causes Gemini to hang past 45s on Instagram URLs.
              // Pure extraction from scraped caption/title/metadata text passed in contents.
              thinkingConfig,
            },
          });

          // Cache whichever model succeeds first
          demoteFailedModelInCache(discovery.activeModel, model);
          if (cachedDiscovery) {
            discovery = cachedDiscovery;
          }
          return { response, model };
        } catch (err) {
          lastError = err;
          const isTimeout =
            err instanceof Error &&
            (err.name === "TimeoutError" ||
              err.name === "AbortError" ||
              err.message.includes("timed out") ||
              err.message.includes("aborted"));

          if (isTimeout) {
            console.warn(
              `[Gemini] Model ${model} attempt timed out after ${INDIVIDUAL_ATTEMPT_TIMEOUT_MS}ms. Failing fast to next model in cascade...`,
            );
            demoteFailedModelInCache(model);
            if (cachedDiscovery) {
              discovery = cachedDiscovery;
            }
            break; // immediately fail over to next candidate model
          }

          if (isModelNotFoundError(err)) {
            console.warn(
              `[Gemini] Model ${model} returned 404/NOT_FOUND, demoting and trying next cascade candidate.`,
            );
            demoteFailedModelInCache(model);
            if (cachedDiscovery) {
              discovery = cachedDiscovery;
            }
            break;
          }
          saw404Only = false;
          if (isRateLimitError(err)) {
            if (attempt < 1) {
              console.warn(
                `[Gemini] ${model} returned 429 (rate limit), waiting 18000ms before retrying once...`,
              );
              await sleep(18_000);
              continue;
            }
            console.warn(
              `[Gemini] ${model} rate limit retry exhausted, failing over to next model in cascade.`,
            );
            break;
          }
          if (isRetryableGeminiError(err)) {
            if (attempt < MAX_RETRIES_PER_MODEL) {
              const delayMs = BASE_BACKOFF_MS * 2 ** attempt + Math.floor(Math.random() * 220);
              console.warn(
                `[Gemini] ${model} returned retryable error (attempt ${attempt + 1}/${MAX_RETRIES_PER_MODEL + 1}), retrying in ${delayMs}ms...`,
              );
              await sleep(delayMs);
              continue;
            }
            console.warn(
              `[Gemini] ${model} exhausted retries, failing over to next model in cascade.`,
            );
            break;
          }
          throw err;
        }
      }
    }

    // If every initial candidate returned 404, query v1beta/models once to auto-heal
    if (pass === 0 && saw404Only) {
      discovery = await discoverGeminiFlashModels({ forceRefresh: true });
      continue;
    }
    break;
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Gemini request timed out: all candidate models exceeded 12000ms timeout");
}
