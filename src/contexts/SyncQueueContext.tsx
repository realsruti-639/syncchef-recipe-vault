import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  areSocialUrlsEquivalent,
  buildMutableVaultUrlMatcher,
  buildVaultUrlMatcher,
  filterNewLinksAgainstVault,
  normalizeSocialUrl,
  normalizeUrlComparisonKey,
  type ParsedImportLink,
} from "@/lib/import-parsers";
import {
  buildQuickLinkNeedsCaptionInput,
  buildPendingImportRecipeInput,
  deleteRecipesFromVault,
  detectPlatform,
  fetchLiveCompletedVaultUrls,
  isCompletedVaultRecipe,
  markRecipeErrorStatus,
  recipesQuery,
  saveExtractedRecipe,
  savePendingRecipesBatch,
  updateRecipeAfterReExtract,
  type Recipe,
} from "@/lib/recipes";
import { tryClientCorsInstagramFallback } from "@/lib/client-instagram-fallback";
import { extractRecipeInBrowserFallback } from "@/lib/browser-gemini-fallback";
import { extractRecipeBatchFn, extractRecipeFn } from "@/lib/sync-server-fns";

export const SYNC_QUEUE_STORAGE_KEY = "syncchef_bg_sync_queue_v1";
export const QUEUE_BATCH_SIZE = 1;
export const QUEUE_CONCURRENCY = QUEUE_BATCH_SIZE;
export const QUEUE_STAGGER_MS = 4_500;
export const QUEUE_PACING_MS = QUEUE_STAGGER_MS;

export type BatchSourceType = "bulk" | "playlist";
export type BatchQueueStatus = "running" | "paused" | "completed" | "cancelled";

export interface BatchItemStatus {
  url: string;
  rawUrl?: string | undefined;
  existingRecipeId?: string | undefined;
  label: string;
  hintTitle?: string | undefined;
  boardName?: string | undefined;
  status: "pending" | "processing" | "done" | "quick_link" | "skipped" | "error";
  attempts: number;
  message?: string | undefined;
  blockedOrPrivate?: boolean | undefined;
  partialAuthor?: string | undefined;
  partialTitle?: string | undefined;
  partialThumbnail?: string | null | undefined;
}

export interface BatchQueueState {
  id: string;
  sourceType: BatchSourceType;
  title: string;
  status: BatchQueueStatus;
  skipNonRecipes: boolean;
  items: BatchItemStatus[];
  currentIndex: number | null;
  currentTitle: string | null;
  skippedAlreadyInVault: number;
  restoredFromStorage?: boolean | undefined;
  updatedAt: string;
}

export interface QueueStats {
  total: number;
  done: number;
  quickLink: number;
  extracted: number;
  skipped: number;
  failed: number;
  processing: number;
  pending: number;
  processed: number;
  pct: number;
}

export function summarizeBatchQueue(items: BatchItemStatus[]): QueueStats {
  let done = 0;
  let quickLink = 0;
  let skipped = 0;
  let failed = 0;
  let processing = 0;
  let pending = 0;

  for (const item of items) {
    if (item.status === "done") done++;
    else if (item.status === "quick_link") quickLink++;
    else if (item.status === "skipped") skipped++;
    else if (item.status === "error") failed++;
    else if (item.status === "processing") processing++;
    else pending++;
  }

  const total = items.length;
  const extracted = done + quickLink;
  const processed = extracted + skipped + failed;
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

  return {
    total,
    done,
    quickLink,
    extracted,
    skipped,
    failed,
    processing,
    pending,
    processed,
    pct,
  };
}

function compactItemForStorage(item: BatchItemStatus): BatchItemStatus {
  return {
    url: item.url,
    ...(item.rawUrl && item.rawUrl !== item.url ? { rawUrl: item.rawUrl } : {}),
    ...(item.existingRecipeId ? { existingRecipeId: item.existingRecipeId } : {}),
    label: item.label,
    ...(item.hintTitle ? { hintTitle: item.hintTitle } : {}),
    ...(item.boardName ? { boardName: item.boardName } : {}),
    status: item.status === "processing" ? "pending" : item.status,
    attempts: item.attempts ?? 0,
    ...(item.message ? { message: item.message } : {}),
    ...(item.blockedOrPrivate ? { blockedOrPrivate: true } : {}),
    ...(item.partialAuthor ? { partialAuthor: item.partialAuthor } : {}),
    ...(item.partialTitle ? { partialTitle: item.partialTitle } : {}),
    ...(item.partialThumbnail ? { partialThumbnail: item.partialThumbnail } : {}),
  };
}

function persistQueueToStorage(state: BatchQueueState | null) {
  if (typeof window === "undefined") return;
  try {
    if (!state) {
      window.localStorage.removeItem(SYNC_QUEUE_STORAGE_KEY);
      return;
    }
    const payload: BatchQueueState = {
      ...state,
      items: state.items.map(compactItemForStorage),
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(SYNC_QUEUE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota errors cleanly
  }
}

function loadQueueFromStorage(): BatchQueueState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SYNC_QUEUE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatchQueueState;
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) {
      return null;
    }

    const normalizedItems: BatchItemStatus[] = parsed.items.map((item) => ({
      ...item,
      status: item.status === "processing" ? "pending" : item.status,
      attempts: typeof item.attempts === "number" ? item.attempts : 0,
    }));

    const firstPendingIdx = normalizedItems.findIndex((i) => i.status === "pending");
    const hasFailed = normalizedItems.some((i) => i.status === "error");

    if (firstPendingIdx === -1 && !hasFailed) {
      window.localStorage.removeItem(SYNC_QUEUE_STORAGE_KEY);
      return null;
    }

    const nextStatus: BatchQueueStatus = firstPendingIdx >= 0 ? "paused" : "completed";

    return {
      ...parsed,
      status: nextStatus,
      items: normalizedItems,
      currentIndex: firstPendingIdx >= 0 ? firstPendingIdx : null,
      currentTitle: firstPendingIdx >= 0 ? (normalizedItems[firstPendingIdx]?.label ?? null) : null,
      restoredFromStorage: true,
    };
  } catch {
    return null;
  }
}

function extractCollectionTagFromRecipe(recipe: Recipe): string | undefined {
  return (recipe.cuisine ?? []).find((tag) => {
    const lower = tag.trim().toLowerCase();
    return (
      Boolean(lower) &&
      lower !== "quick link" &&
      lower !== "needs caption" &&
      lower !== "uncategorized" &&
      lower !== "uncategorised" &&
      lower !== "instagram"
    );
  });
}

function getUsableHintTitleForRecipe(recipe: Recipe): string | undefined {
  const trimmed = recipe.title?.trim() ?? "";
  if (
    !trimmed ||
    /^instagram recipe\b/i.test(trimmed) ||
    /^instagram reel\b/i.test(trimmed) ||
    /^youtube recipe\b/i.test(trimmed) ||
    /^pinterest (?:pin|recipe)\b/i.test(trimmed) ||
    /^(?:media|reel|post|instagram|pinterest|youtube|social quick link|recipe not detected)$/i.test(
      trimmed,
    ) ||
    /\(queued\)$/i.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

interface SyncQueueContextValue {
  batchState: BatchQueueState | null;
  stats: QueueStats | null;
  queueActive: boolean;
  canResumePrevious: boolean;
  dialogOpen: boolean;
  setDialogOpen: (open: boolean) => void;
  dialogTab: string;
  setDialogTab: (tab: string) => void;
  startBatchQueue: (
    sourceType: BatchSourceType,
    title: string,
    links: ParsedImportLink[],
    options?: { skipNonRecipes?: boolean },
  ) => Promise<{ started: boolean; skippedCount: number; newCount: number }>;
  resumePreviousSync: () => Promise<void>;
  pauseResumeQueue: () => void;
  cancelQueue: () => void;
  retryFailedItems: () => Promise<void>;
  retryBatchQuickLinks: () => Promise<void>;
  retryQuickLinkRecipes: (recipesToRetry: Recipe[], options?: { label?: string }) => Promise<void>;
  retrySingleRecipe: (recipe: Recipe, options?: { forceDeepVideo?: boolean }) => Promise<void>;
  saveAllFailedAsQuickLinks: () => Promise<void>;
  cancelAndClearQueue: () => void;
  dismissQueue: () => void;
  openImportDetails: (tab?: BatchSourceType) => void;
}

const SyncQueueContext = createContext<SyncQueueContextValue | null>(null);

export function SyncQueueProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  const [batchState, setBatchState] = useState<BatchQueueState | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogTab, setDialogTab] = useState("quick");

  const batchStateRef = useRef<BatchQueueState | null>(null);
  const pausedRef = useRef(false);
  const cancelRef = useRef(false);
  const resumeResolversRef = useRef<Array<() => void>>([]);
  const activeWorkerIdRef = useRef<number>(0);

  const commitState = useCallback(
    (
      updater: BatchQueueState | null | ((prev: BatchQueueState | null) => BatchQueueState | null),
    ) => {
      setBatchState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        batchStateRef.current = next;
        persistQueueToStorage(next);
        return next;
      });
    },
    [],
  );

  // Hydrate persisted queue on mount in Paused state (never auto-loops on reload)
  useEffect(() => {
    const restored = loadQueueFromStorage();
    if (restored) {
      pausedRef.current = restored.status === "paused";
      cancelRef.current = false;
      batchStateRef.current = restored;
      setBatchState(restored);
    }
    const resolversList = resumeResolversRef.current;
    return () => {
      cancelRef.current = true;
      pausedRef.current = false;
      const resolvers = resolversList.splice(0);
      resolvers.forEach((resolve) => resolve());
    };
  }, []);

  const getCompletedVaultUrls = useCallback(async (): Promise<string[]> => {
    const cachedRecipes = qc.getQueryData<Recipe[]>(["recipes"]);
    if (Array.isArray(cachedRecipes)) {
      const urls: string[] = [];
      for (const r of cachedRecipes) {
        if (
          r.source_url &&
          (isCompletedVaultRecipe(r) || (r.user_id === null && r.sync_status === "synced"))
        ) {
          urls.push(r.source_url);
        }
      }
      return urls;
    }
    return fetchLiveCompletedVaultUrls();
  }, [qc]);

  const upsertRecipeIntoCache = useCallback(
    (saved: Recipe, options?: { skipInvalidate?: boolean }) => {
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => {
        const exists = prev.some((r) => r.id === saved.id);
        if (exists) {
          return prev.map((r) => (r.id === saved.id ? saved : r));
        }
        return [saved, ...prev];
      });
      qc.setQueryData<Recipe>(["recipes", saved.id], saved);
      if (!options?.skipInvalidate) {
        void qc.invalidateQueries({ queryKey: ["recipes"] });
      }
    },
    [qc],
  );

  const setRecipesSyncStatusInCache = useCallback(
    (recipeIds: string[], syncStatus: string) => {
      const idSet = new Set(recipeIds.filter(Boolean));
      if (idSet.size === 0) return;
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) =>
        prev.map((r) => (idSet.has(r.id) ? { ...r, sync_status: syncStatus } : r)),
      );
      for (const id of idSet) {
        qc.setQueryData<Recipe | null>(["recipes", id], (prev) =>
          prev ? { ...prev, sync_status: syncStatus } : prev,
        );
      }
    },
    [qc],
  );

  const removeRecipeFromCache = useCallback(
    (recipeId: string) => {
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => prev.filter((r) => r.id !== recipeId));
      qc.removeQueries({ queryKey: ["recipes", recipeId] });
    },
    [qc],
  );

  const findRecipeForItem = useCallback(
    (item: BatchItemStatus): Recipe | undefined => {
      const cached = qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
      if (item.existingRecipeId) {
        const byId = cached.find((r) => r.id === item.existingRecipeId);
        if (byId) return byId;
      }
      const rawUrl = item.rawUrl ?? item.url;
      const targetKey = normalizeUrlComparisonKey(rawUrl);
      const candidates = cached.filter((r) => {
        if (r.user_id === null && !r.id.startsWith("offline-")) return false;
        const rKey = normalizeUrlComparisonKey(r.source_url);
        if (targetKey && rKey && rKey === targetKey) return true;
        return Boolean(r.source_url && rawUrl && areSocialUrlsEquivalent(r.source_url, rawUrl));
      });
      return candidates.find((r) => !isCompletedVaultRecipe(r)) ?? candidates[0];
    },
    [qc],
  );

  const triggerResume = useCallback(() => {
    pausedRef.current = false;
    const resolvers = resumeResolversRef.current.splice(0);
    resolvers.forEach((resolve) => resolve());
  }, []);

  const waitIfPausedOrCancelled = useCallback(
    async (runId: number): Promise<boolean> => {
      if (cancelRef.current || activeWorkerIdRef.current !== runId) return false;
      while (pausedRef.current && !cancelRef.current && activeWorkerIdRef.current === runId) {
        commitState((prev) => (prev ? { ...prev, status: "paused" } : prev));
        await new Promise<void>((resolve) => {
          resumeResolversRef.current.push(resolve);
        });
      }
      if (cancelRef.current || activeWorkerIdRef.current !== runId) return false;
      commitState((prev) =>
        prev ? { ...prev, status: "running", restoredFromStorage: false } : prev,
      );
      return true;
    },
    [commitState],
  );

  const paceDelay = useCallback(
    async (ms: number, runId: number): Promise<boolean> => {
      let remaining = ms;
      while (remaining > 0) {
        if (cancelRef.current || activeWorkerIdRef.current !== runId) return false;
        if (pausedRef.current) {
          const cont = await waitIfPausedOrCancelled(runId);
          if (!cont) return false;
        }
        const step = Math.min(150, remaining);
        await new Promise((resolve) => setTimeout(resolve, step));
        remaining -= step;
      }
      return !cancelRef.current && activeWorkerIdRef.current === runId;
    },
    [waitIfPausedOrCancelled],
  );

  const saveQuickLinkFallback = useCallback(
    async (item: BatchItemStatus, failureReason?: string, existing?: Recipe): Promise<Recipe> => {
      const targetUrl = item.rawUrl ?? item.url;
      const detectedPlatform = detectPlatform(targetUrl) ?? "instagram";
      const quickInput = buildQuickLinkNeedsCaptionInput({
        url: normalizeSocialUrl(targetUrl),
        platform: detectedPlatform,
        hintTitle: item.partialTitle ?? item.hintTitle ?? item.label,
        collectionTag: item.boardName,
        creatorName: item.partialAuthor,
        thumbnailUrl: item.partialThumbnail ?? null,
        ...(failureReason ? { failureReason } : {}),
      });
      const saved = existing
        ? await updateRecipeAfterReExtract(existing, quickInput)
        : await saveExtractedRecipe(quickInput);
      upsertRecipeIntoCache(saved, { skipInvalidate: true });
      return saved;
    },
    [upsertRecipeIntoCache],
  );

  const retrySingleRecipe = useCallback(
    async (recipe: Recipe, options?: { forceDeepVideo?: boolean }) => {
      const targetUrl = recipe.source_url;
      const platform = detectPlatform(targetUrl) ?? recipe.platform ?? "instagram";
      const colTag = extractCollectionTagFromRecipe(recipe);
      const hintTitle = getUsableHintTitleForRecipe(recipe);

      setRecipesSyncStatusInCache([recipe.id], "extracting");

      try {
        let res = await extractRecipeFn({
          data: {
            url: targetUrl,
            ...(hintTitle ? { hintTitle } : {}),
            ...(colTag ? { collectionTag: colTag } : {}),
            ...(options?.forceDeepVideo ? { forceDeepVideo: true } : {}),
            allowSearchFallback: true,
          },
        });

        let combinedFailureReason = !res.ok ? res.failureReason : undefined;
        let fallbackAuthor = !res.ok ? res.partialAuthor : undefined;
        let fallbackTitle = !res.ok ? res.partialTitle : undefined;
        let fallbackThumbnail = !res.ok ? res.partialThumbnail : undefined;

        if (!res.ok && res.blockedOrPrivate && platform === "instagram") {
          const clientFallback = await tryClientCorsInstagramFallback(targetUrl);
          if (!fallbackAuthor && clientFallback.author) fallbackAuthor = clientFallback.author;
          if (!fallbackTitle && clientFallback.title) fallbackTitle = clientFallback.title;
          if (!fallbackThumbnail && clientFallback.thumbnailUrl) {
            fallbackThumbnail = clientFallback.thumbnailUrl;
          }
          if (clientFallback.caption || clientFallback.title) {
            res = await extractRecipeFn({
              data: {
                url: targetUrl,
                ...(clientFallback.caption ? { notes: clientFallback.caption } : {}),
                ...((clientFallback.title ?? hintTitle)
                  ? { hintTitle: clientFallback.title ?? hintTitle }
                  : {}),
                ...(colTag ? { collectionTag: colTag } : {}),
                ...(fallbackThumbnail && /^https?:\/\//i.test(fallbackThumbnail)
                  ? { clientThumbnailUrl: fallbackThumbnail }
                  : {}),
                ...(fallbackAuthor ? { clientAuthor: fallbackAuthor } : {}),
                allowSearchFallback: false,
              },
            });
            combinedFailureReason = !res.ok ? res.failureReason : undefined;
          } else if (clientFallback.errorReason) {
            combinedFailureReason = combinedFailureReason
              ? `${combinedFailureReason} · ${clientFallback.errorReason}`
              : clientFallback.errorReason;
          }
        }

        if (res.ok) {
          const updated = await updateRecipeAfterReExtract(recipe, res.recipe);
          upsertRecipeIntoCache(updated);
          if (options?.forceDeepVideo && updated.recipe_ingredients.length === 0) {
            toast.info("Still looks like a non-recipe clip — you can remove it cleanly below.");
          } else {
            toast.success(`Extracted "${updated.title}"!`);
          }
          return;
        }

        const reason = combinedFailureReason ?? res.error;

        // Direct Browser-Side Gemini Fallback: If server extraction timed out or failed, retry directly from the browser
        try {
          console.warn(
            "[SyncQueue] Server extraction returned error/timeout. Attempting direct browser Gemini fallback...",
          );
          const browserRes = await extractRecipeInBrowserFallback({
            url: targetUrl,
            hintTitle: fallbackTitle ?? hintTitle ?? recipe.title,
            collectionTag: colTag,
            existingRecipe: recipe,
          });
          if (browserRes.ok && browserRes.recipe) {
            const updated = await updateRecipeAfterReExtract(recipe, browserRes.recipe);
            upsertRecipeIntoCache(updated);
            toast.success(`Extracted "${updated.title}" via browser!`);
            return;
          }
        } catch (browserErr) {
          console.warn("[SyncQueue] Browser fallback failed:", browserErr);
        }

        if (res.blockedOrPrivate || res.needsNotes) {
          const quickInput = buildQuickLinkNeedsCaptionInput({
            url: normalizeSocialUrl(targetUrl),
            platform: platform as "instagram" | "youtube" | "pinterest",
            hintTitle: fallbackTitle ?? hintTitle ?? recipe.title,
            collectionTag: colTag,
            creatorName: fallbackAuthor,
            thumbnailUrl: fallbackThumbnail ?? recipe.thumbnail_url ?? null,
            failureReason: reason,
          });
          const updated = await updateRecipeAfterReExtract(recipe, quickInput);
          upsertRecipeIntoCache(updated);
          toast.info(`Saved as Quick Link (${reason})`);
          return;
        }

        const errored = await markRecipeErrorStatus(recipe, reason);
        upsertRecipeIntoCache(errored);
        toast.error(reason);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Extraction failed";

        // Direct Browser-Side Gemini Fallback: On server network exception or timeout
        try {
          console.warn(
            "[SyncQueue] Server threw exception. Attempting direct browser Gemini fallback...",
          );
          const browserRes = await extractRecipeInBrowserFallback({
            url: targetUrl,
            hintTitle: hintTitle ?? recipe.title,
            collectionTag: colTag,
            existingRecipe: recipe,
          });
          if (browserRes.ok && browserRes.recipe) {
            const updated = await updateRecipeAfterReExtract(recipe, browserRes.recipe);
            upsertRecipeIntoCache(updated);
            toast.success(`Extracted "${updated.title}" via browser!`);
            return;
          }
        } catch (browserErr) {
          console.warn("[SyncQueue] Browser fallback failed:", browserErr);
        }

        const errored = await markRecipeErrorStatus(recipe, msg);
        upsertRecipeIntoCache(errored);
        toast.error(msg);
      }
    },
    [setRecipesSyncStatusInCache, upsertRecipeIntoCache],
  );

  const isApiConfigError = (msg: string): boolean => {
    const m = msg.toLowerCase();
    return (
      m.includes("401") ||
      m.includes("403") ||
      m.includes("404") ||
      m.includes("429") ||
      m.includes("quota") ||
      m.includes("unauthorized") ||
      m.includes("forbidden") ||
      m.includes("rate limit") ||
      m.includes("resource_exhausted") ||
      m.includes("api key")
    );
  };

  const processIndices = useCallback(
    async (indicesToRun: number[], options?: { skipNonRecipes?: boolean }) => {
      const runId = Date.now() + Math.random();
      activeWorkerIdRef.current = runId;

      const shouldSkipNonRecipes = options?.skipNonRecipes ?? false;
      const initialVaultUrls = await getCompletedVaultUrls();
      const vaultMatcher = buildMutableVaultUrlMatcher(initialVaultUrls);
      const inFlightKeys = new Set<string>();

      let sessionDone = 0;
      let sessionQuickLinks = 0;
      let sessionSkipped = 0;
      let sessionFailed = 0;
      let consecutiveConfigErrors = 0;

      for (let cursor = 0; cursor < indicesToRun.length; cursor += QUEUE_BATCH_SIZE) {
        const canProceed = await waitIfPausedOrCancelled(runId);
        if (!canProceed) break;

        if (cursor > 0) {
          const ok = await paceDelay(QUEUE_STAGGER_MS, runId);
          if (!ok) break;
        }

        const batchSlice = indicesToRun.slice(cursor, cursor + QUEUE_BATCH_SIZE);
        const currentState = batchStateRef.current;
        if (!currentState) break;

        const activeEntries: Array<{
          idx: number;
          item: BatchItemStatus;
          nextAttempt: number;
          rawUrl: string;
          compKey: string;
        }> = [];
        const preSkippedIndices: number[] = [];

        for (const idx of batchSlice) {
          const item = currentState.items[idx];
          if (!item) continue;
          const rawUrl = item.rawUrl ?? item.url;
          const compKey = normalizeUrlComparisonKey(rawUrl) || normalizeUrlComparisonKey(item.url);

          if (
            !item.existingRecipeId &&
            (vaultMatcher.has(rawUrl) ||
              vaultMatcher.has(item.url) ||
              (compKey && inFlightKeys.has(compKey)))
          ) {
            preSkippedIndices.push(idx);
            continue;
          }
          if (compKey) {
            inFlightKeys.add(compKey);
          }
          activeEntries.push({
            idx,
            item,
            nextAttempt: (item.attempts ?? 0) + 1,
            rawUrl,
            compKey,
          });
        }

        if (preSkippedIndices.length > 0) {
          const skipSet = new Set(preSkippedIndices);
          sessionSkipped += preSkippedIndices.length;
          commitState((prev) => {
            if (!prev) return prev;
            const nextItems = prev.items.map((entry, i) =>
              skipSet.has(i)
                ? { ...entry, status: "skipped" as const, message: "Already in vault" }
                : entry,
            );
            return { ...prev, items: nextItems };
          });
        }

        if (activeEntries.length === 0) continue;

        const activeIdxSet = new Set(activeEntries.map((e) => e.idx));
        const attemptByIdx = new Map(activeEntries.map((e) => [e.idx, e.nextAttempt]));
        const firstActive = activeEntries[0]!;

        commitState((prev) => {
          if (!prev) return prev;
          const nextItems = prev.items.map((entry, i) =>
            activeIdxSet.has(i)
              ? {
                  ...entry,
                  status: "processing" as const,
                  attempts: attemptByIdx.get(i) ?? entry.attempts + 1,
                  message: undefined,
                }
              : entry,
          );
          return {
            ...prev,
            status: "running",
            restoredFromStorage: false,
            currentIndex: firstActive.idx,
            currentTitle: firstActive.item.label,
            items: nextItems,
          };
        });

        const extractingRecipeIds = activeEntries
          .map((e) => e.item.existingRecipeId ?? findRecipeForItem(e.item)?.id)
          .filter((id): id is string => Boolean(id));
        setRecipesSyncStatusInCache(extractingRecipeIds, "extracting");

        try {
          const { results } = await extractRecipeBatchFn({
            data: {
              items: activeEntries.map((e) => ({
                url: e.rawUrl,
                ...(e.item.hintTitle ? { hintTitle: e.item.hintTitle } : {}),
                ...(e.item.boardName ? { collectionTag: e.item.boardName } : {}),
              })),
              ...(shouldSkipNonRecipes ? { skipNonRecipes: true } : {}),
            },
          });

          for (let pos = 0; pos < activeEntries.length; pos++) {
            const entry = activeEntries[pos]!;
            const resObj = results[pos]?.outcome ?? {
              ok: false as const,
              blockedOrPrivate: false,
              failureReason: "Missing response from batch extractor",
              error: "Missing response from batch extractor",
            };

            const existingRecipe = findRecipeForItem(entry.item);

            if (resObj.ok && resObj.skippedNonRecipe) {
              if (existingRecipe) {
                try {
                  await deleteRecipesFromVault([existingRecipe.id]);
                  removeRecipeFromCache(existingRecipe.id);
                } catch {
                  // Non-fatal cleanup error
                }
              }
              sessionSkipped++;
              commitState((prev) => {
                if (!prev) return prev;
                const nextItems = prev.items.map((itemEntry, i) =>
                  i === entry.idx
                    ? {
                        ...itemEntry,
                        status: "skipped" as const,
                        label: resObj.recipe.title || itemEntry.label,
                        message: resObj.recipe.flavor_profile || "Non-recipe post discarded",
                      }
                    : itemEntry,
                );
                return { ...prev, items: nextItems };
              });
              continue;
            }

            if (resObj.ok) {
              try {
                const saved = existingRecipe
                  ? await updateRecipeAfterReExtract(existingRecipe, resObj.recipe)
                  : await saveExtractedRecipe(resObj.recipe);
                upsertRecipeIntoCache(saved, { skipInvalidate: true });
                vaultMatcher.add(saved.source_url);
                sessionDone++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          existingRecipeId: saved.id,
                          status: "done" as const,
                          label: saved.title,
                          attempts: entry.nextAttempt,
                          message: undefined,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
              } catch (saveErr) {
                const msg = saveErr instanceof Error ? saveErr.message : "Failed to save recipe";
                if (existingRecipe) {
                  const errored = await markRecipeErrorStatus(existingRecipe, msg);
                  upsertRecipeIntoCache(errored, { skipInvalidate: true });
                }
                sessionFailed++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          status: "error" as const,
                          attempts: entry.nextAttempt,
                          message: msg,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
              }
              continue;
            }

            const failureReason = resObj.failureReason ?? resObj.error;
            const errMessage = failureReason || resObj.error || "Extraction failed";
            const isRateLimit =
              errMessage.includes("429") ||
              errMessage.includes("503") ||
              errMessage.includes("resource_exhausted") ||
              errMessage.includes("rate limit") ||
              errMessage.includes("overloaded");

            if (isRateLimit) {
              for (let sec = 20; sec > 0; sec--) {
                if (cancelRef.current || activeWorkerIdRef.current !== runId) break;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          status: "pending" as const,
                          message: `Rate limit cooldown (${sec}s)...`,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
                await new Promise((r) => setTimeout(r, 1000));
              }
              cursor -= QUEUE_BATCH_SIZE;
              continue;
            }

            const isBlocked = Boolean(resObj.blockedOrPrivate ?? resObj.needsNotes);

            if (isBlocked) {
              try {
                const savedQuick = await saveQuickLinkFallback(
                  {
                    ...entry.item,
                    partialAuthor: resObj.partialAuthor ?? entry.item.partialAuthor,
                    partialTitle: resObj.partialTitle ?? entry.item.partialTitle,
                    partialThumbnail: resObj.partialThumbnail ?? entry.item.partialThumbnail,
                  },
                  failureReason,
                  existingRecipe,
                );
                vaultMatcher.add(savedQuick.source_url);
                sessionQuickLinks++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          existingRecipeId: savedQuick.id,
                          status: "quick_link" as const,
                          label: savedQuick.title,
                          attempts: entry.nextAttempt,
                          message: failureReason || "Saved as Quick Link / Needs Caption",
                          blockedOrPrivate: true,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
              } catch (qlErr) {
                const qlMsg =
                  qlErr instanceof Error ? qlErr.message : "Could not save Quick Link fallback";
                if (existingRecipe) {
                  const errored = await markRecipeErrorStatus(existingRecipe, qlMsg);
                  upsertRecipeIntoCache(errored, { skipInvalidate: true });
                }
                sessionFailed++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          status: "error" as const,
                          attempts: entry.nextAttempt,
                          message: qlMsg,
                          blockedOrPrivate: true,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
              }
              continue;
            }

            // Direct Browser-Side Gemini Fallback: If server returned failure or timeout, try direct browser extraction
            let browserSucceeded = false;
            try {
              console.warn(
                `[SyncQueue] Item ${entry.rawUrl} failed on server (${failureReason}). Attempting direct browser Gemini fallback...`,
              );
              const browserRes = await extractRecipeInBrowserFallback({
                url: entry.rawUrl,
                hintTitle: entry.item.hintTitle,
                collectionTag: entry.item.boardName,
                existingRecipe,
              });
              if (browserRes.ok && browserRes.recipe) {
                const saved = existingRecipe
                  ? await updateRecipeAfterReExtract(existingRecipe, browserRes.recipe)
                  : await saveExtractedRecipe(browserRes.recipe);
                upsertRecipeIntoCache(saved, { skipInvalidate: true });
                vaultMatcher.add(saved.source_url);
                sessionDone++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          existingRecipeId: saved.id,
                          status: "done" as const,
                          label: saved.title,
                          attempts: entry.nextAttempt,
                          message: undefined,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
                browserSucceeded = true;
              }
            } catch (browserErr) {
              console.warn(
                "[SyncQueue] Browser fallback failed for item:",
                entry.rawUrl,
                browserErr,
              );
            }
            if (browserSucceeded) continue;

            if (existingRecipe) {
              const errored = await markRecipeErrorStatus(existingRecipe, failureReason);
              upsertRecipeIntoCache(errored, { skipInvalidate: true });
            }
            sessionFailed++;

            const cardErrMessage = failureReason || resObj.error || "Extraction failed";
            if (isApiConfigError(cardErrMessage)) {
              consecutiveConfigErrors++;
              if (consecutiveConfigErrors >= 3) {
                pausedRef.current = true;
                commitState((prev) => (prev ? { ...prev, status: "paused" } : prev));
                toast.error(
                  `Circuit Breaker Tripped: 3 consecutive API configuration errors encountered. Queue paused.\n\nError: ${cardErrMessage}`,
                  { duration: 25_000 },
                );
                break;
              }
            } else {
              consecutiveConfigErrors = 0;
            }

            commitState((prev) => {
              if (!prev) return prev;
              const nextItems = prev.items.map((itemEntry, i) =>
                i === entry.idx
                  ? {
                      ...itemEntry,
                      status: "error" as const,
                      attempts: entry.nextAttempt,
                      message: failureReason,
                      blockedOrPrivate: false,
                      partialAuthor: resObj.partialAuthor ?? itemEntry.partialAuthor,
                      partialTitle: resObj.partialTitle ?? itemEntry.partialTitle,
                      partialThumbnail:
                        resObj.partialThumbnail !== undefined
                          ? resObj.partialThumbnail
                          : itemEntry.partialThumbnail,
                    }
                  : itemEntry,
              );
              return { ...prev, items: nextItems };
            });
          }

          if (pausedRef.current) break;
        } catch (batchErr) {
          const msg = batchErr instanceof Error ? batchErr.message : "Batch request failed";
          const isRateLimit =
            msg.includes("429") ||
            msg.includes("503") ||
            msg.includes("resource_exhausted") ||
            msg.includes("rate limit") ||
            msg.includes("overloaded");

          if (isRateLimit) {
            for (let sec = 20; sec > 0; sec--) {
              if (cancelRef.current || activeWorkerIdRef.current !== runId) break;
              await new Promise((r) => setTimeout(r, 1000));
            }
            cursor -= QUEUE_BATCH_SIZE;
            continue;
          }

          console.error("[SyncQueue] Batch extraction failed on server:", msg, batchErr);
          for (const entry of activeEntries) {
            const existingRecipe = findRecipeForItem(entry.item);
            let browserSucceeded = false;
            try {
              console.warn(
                `[SyncQueue] Server batch failed. Attempting direct browser Gemini fallback for ${entry.rawUrl}...`,
              );
              const browserRes = await extractRecipeInBrowserFallback({
                url: entry.rawUrl,
                hintTitle: entry.item.hintTitle,
                collectionTag: entry.item.boardName,
                existingRecipe,
              });
              if (browserRes.ok && browserRes.recipe) {
                const saved = existingRecipe
                  ? await updateRecipeAfterReExtract(existingRecipe, browserRes.recipe)
                  : await saveExtractedRecipe(browserRes.recipe);
                upsertRecipeIntoCache(saved, { skipInvalidate: true });
                vaultMatcher.add(saved.source_url);
                sessionDone++;
                commitState((prev) => {
                  if (!prev) return prev;
                  const nextItems = prev.items.map((itemEntry, i) =>
                    i === entry.idx
                      ? {
                          ...itemEntry,
                          existingRecipeId: saved.id,
                          status: "done" as const,
                          label: saved.title,
                          attempts: entry.nextAttempt,
                          message: undefined,
                        }
                      : itemEntry,
                  );
                  return { ...prev, items: nextItems };
                });
                browserSucceeded = true;
              }
            } catch (browserErr) {
              console.warn(
                "[SyncQueue] Browser fallback in batch error handler failed:",
                browserErr,
              );
            }

            if (!browserSucceeded) {
              if (existingRecipe) {
                const errored = await markRecipeErrorStatus(existingRecipe, msg);
                upsertRecipeIntoCache(errored, { skipInvalidate: true });
              }
              sessionFailed++;
              commitState((prev) => {
                if (!prev) return prev;
                const nextItems = prev.items.map((itemEntry, i) =>
                  i === entry.idx
                    ? {
                        ...itemEntry,
                        status: "error" as const,
                        attempts: attemptByIdx.get(i) ?? itemEntry.attempts + 1,
                        message: msg,
                      }
                    : itemEntry,
                );
                return { ...prev, items: nextItems };
              });
            }
          }
        } finally {
          for (const entry of activeEntries) {
            if (entry.compKey) inFlightKeys.delete(entry.compKey);
          }
        }
      }

      if (activeWorkerIdRef.current !== runId) return;

      // Reset only interrupted 'extracting' cards back to 'pending' so untouched quick_link/error cards keep their state
      const latestState = batchStateRef.current;
      if (latestState) {
        const cachedById = new Map(
          (qc.getQueryData<Recipe[]>(["recipes"]) ?? []).map((r) => [r.id, r]),
        );
        const leftoverIds = latestState.items
          .filter((it) => {
            if (it.status !== "pending" || !it.existingRecipeId) return false;
            return cachedById.get(it.existingRecipeId)?.sync_status === "extracting";
          })
          .map((it) => it.existingRecipeId!);
        if (leftoverIds.length > 0) {
          setRecipesSyncStatusInCache(leftoverIds, "pending");
        }
      }

      if (sessionDone > 0 || sessionQuickLinks > 0 || sessionSkipped > 0 || sessionFailed > 0) {
        void qc.invalidateQueries({ queryKey: ["recipes"] });
      }

      const wasCancelled = cancelRef.current;
      commitState((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          status: wasCancelled ? "cancelled" : "completed",
          currentIndex: null,
          currentTitle: null,
        };
      });

      if (wasCancelled) {
        const savedTotal = sessionDone + sessionQuickLinks;
        toast.info(
          savedTotal > 0
            ? `Sync paused/stopped. ${savedTotal} recipe${savedTotal === 1 ? "" : "s"} saved to your vault.`
            : "Sync stopped.",
        );
      } else if (sessionDone > 0 || sessionQuickLinks > 0 || sessionSkipped > 0) {
        const parts: string[] = [];
        if (sessionDone > 0) parts.push(`extracted ${sessionDone}`);
        if (sessionQuickLinks > 0) parts.push(`saved ${sessionQuickLinks} as Quick Links`);
        if (sessionSkipped > 0) parts.push(`skipped ${sessionSkipped}`);
        if (sessionFailed > 0) parts.push(`${sessionFailed} failed`);
        toast.success(`Sync complete: ${parts.join(", ")}`);
      } else if (sessionFailed > 0) {
        toast.error(
          `${sessionFailed} link${sessionFailed === 1 ? "" : "s"} failed — click "Retry Failed".`,
        );
      }
    },
    [
      commitState,
      findRecipeForItem,
      getCompletedVaultUrls,
      paceDelay,
      qc,
      removeRecipeFromCache,
      saveQuickLinkFallback,
      setRecipesSyncStatusInCache,
      upsertRecipeIntoCache,
      waitIfPausedOrCancelled,
    ],
  );

  const startBatchQueue = useCallback(
    async (
      sourceType: BatchSourceType,
      title: string,
      links: ParsedImportLink[],
      options?: { skipNonRecipes?: boolean },
    ) => {
      if (links.length === 0) return { started: false, skippedCount: 0, newCount: 0 };

      const existingVaultUrls = await getCompletedVaultUrls();
      const { newLinks, skippedCount } = filterNewLinksAgainstVault(links, existingVaultUrls);

      if (newLinks.length === 0) {
        toast.info(
          `All ${skippedCount.toLocaleString()} link${skippedCount === 1 ? "" : "s"} are already completely extracted in your vault!`,
        );
        return { started: false, skippedCount, newCount: 0 };
      }

      cancelRef.current = false;
      pausedRef.current = false;
      resumeResolversRef.current.splice(0);

      let cachedRecipes = qc.getQueryData<Recipe[]>(["recipes"]);
      if (!Array.isArray(cachedRecipes)) {
        try {
          cachedRecipes = await qc.ensureQueryData(recipesQuery);
        } catch {
          cachedRecipes = [];
        }
      }

      const editableRecipes = (cachedRecipes ?? []).filter(
        (r) => r.user_id !== null || r.id.startsWith("offline-"),
      );
      const existingByKey = new Map<string, Recipe>();
      for (const r of editableRecipes) {
        const key = normalizeUrlComparisonKey(r.source_url);
        if (key && (!existingByKey.has(key) || !isCompletedVaultRecipe(r))) {
          existingByKey.set(key, r);
        }
      }

      const matchedExistingByLinkIdx = new Map<number, Recipe>();
      const brandNewLinks: ParsedImportLink[] = [];

      newLinks.forEach((l, idx) => {
        const key1 = normalizeUrlComparisonKey(l.normalizedUrl);
        const key2 = normalizeUrlComparisonKey(l.url);
        let match = (key1 && existingByKey.get(key1)) || (key2 && existingByKey.get(key2));
        if (!match) {
          const candidates = editableRecipes.filter((r) =>
            areSocialUrlsEquivalent(r.source_url, l.url || l.normalizedUrl),
          );
          match = candidates.find((r) => !isCompletedVaultRecipe(r)) ?? candidates[0];
        }
        if (match) {
          matchedExistingByLinkIdx.set(idx, match);
        } else {
          brandNewLinks.push(l);
        }
      });

      const retryExistingCount = matchedExistingByLinkIdx.size;
      if (skippedCount > 0 || retryExistingCount > 0) {
        const parts: string[] = [];
        if (skippedCount > 0) {
          parts.push(`Skipped ${skippedCount.toLocaleString()} completed`);
        }
        if (brandNewLinks.length > 0) {
          parts.push(`${brandNewLinks.length.toLocaleString()} new`);
        }
        if (retryExistingCount > 0) {
          parts.push(
            `${retryExistingCount.toLocaleString()} incomplete retries (updated in place)`,
          );
        }
        if (parts.length > 0) {
          toast.info(parts.join(" · "));
        }
      }

      // Pre-insert 'pending' placeholders ONLY for truly brand-new links (never duplicate existing incomplete rows)
      let insertedByKey = new Map<string, Recipe>();
      if (brandNewLinks.length > 0) {
        try {
          const pendingInputs = brandNewLinks.map((l) =>
            buildPendingImportRecipeInput({
              url: l.normalizedUrl,
              platform: l.platform,
              hintTitle: l.hintTitle,
              collectionTag: l.boardName,
            }),
          );
          const insertedRows = await savePendingRecipesBatch(pendingInputs);
          if (insertedRows.length > 0) {
            qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => {
              const existingIds = new Set(prev.map((r) => r.id));
              const fresh = insertedRows.filter((r) => !existingIds.has(r.id));
              return [...fresh, ...prev];
            });
            insertedByKey = new Map(
              insertedRows
                .map((r) => [normalizeUrlComparisonKey(r.source_url), r] as const)
                .filter(([k]) => Boolean(k)),
            );
          }
        } catch (err) {
          console.warn("[SyncQueue] Could not pre-insert pending cards:", err);
        }
      }

      const initialItems: BatchItemStatus[] = newLinks.map((l, idx) => {
        const existingRow = matchedExistingByLinkIdx.get(idx);
        const key = normalizeUrlComparisonKey(l.normalizedUrl) || normalizeUrlComparisonKey(l.url);
        const pendingRow = existingRow ?? (key ? insertedByKey.get(key) : undefined);
        const usableHint =
          l.hintTitle || (existingRow ? getUsableHintTitleForRecipe(existingRow) : undefined);
        return {
          url: l.normalizedUrl,
          ...(l.url !== l.normalizedUrl ? { rawUrl: l.url } : {}),
          ...(pendingRow ? { existingRecipeId: pendingRow.id } : {}),
          label: usableHint || pendingRow?.title || l.normalizedUrl,
          ...(usableHint ? { hintTitle: usableHint } : {}),
          ...(l.boardName ? { boardName: l.boardName } : {}),
          status: "pending",
          attempts: 0,
        };
      });

      const nextState: BatchQueueState = {
        id: `sync-${Date.now()}`,
        sourceType,
        title,
        status: "running",
        skipNonRecipes: options?.skipNonRecipes ?? false,
        items: initialItems,
        currentIndex: 0,
        currentTitle: initialItems[0]?.label ?? null,
        skippedAlreadyInVault: skippedCount,
        restoredFromStorage: false,
        updatedAt: new Date().toISOString(),
      };

      commitState(nextState);

      const indices = initialItems.map((_, i) => i);
      void processIndices(indices, { skipNonRecipes: nextState.skipNonRecipes });

      return { started: true, skippedCount, newCount: newLinks.length };
    },
    [commitState, getCompletedVaultUrls, processIndices, qc],
  );

  const resumePreviousSync = useCallback(async () => {
    const current = batchStateRef.current;
    if (!current) return;

    const existingVaultUrls = await getCompletedVaultUrls();
    const isAlreadyInVault = buildVaultUrlMatcher(existingVaultUrls);

    const pendingIndices: number[] = [];
    let preSkippedCount = 0;

    const updatedItems = current.items.map((item, idx) => {
      if (item.status === "pending" || item.status === "processing") {
        if (!item.existingRecipeId && isAlreadyInVault(item.rawUrl ?? item.url)) {
          preSkippedCount++;
          return { ...item, status: "skipped" as const, message: "Already in vault" };
        }
        pendingIndices.push(idx);
        return { ...item, status: "pending" as const };
      }
      return item;
    });

    if (pendingIndices.length === 0) {
      commitState({
        ...current,
        status: "completed",
        items: updatedItems,
        currentIndex: null,
        currentTitle: null,
        restoredFromStorage: false,
        skippedAlreadyInVault: current.skippedAlreadyInVault + preSkippedCount,
      });
      toast.info("All remaining links from your previous sync are already in your vault!");
      return;
    }

    if (preSkippedCount > 0) {
      toast.info(
        `Skipped ${preSkippedCount} already in vault — Resuming straight at ${pendingIndices.length} remaining links`,
      );
    }

    cancelRef.current = false;
    pausedRef.current = false;
    resumeResolversRef.current.splice(0);

    commitState({
      ...current,
      status: "running",
      items: updatedItems,
      currentIndex: pendingIndices[0] ?? null,
      currentTitle: updatedItems[pendingIndices[0] ?? 0]?.label ?? null,
      restoredFromStorage: false,
      skippedAlreadyInVault: current.skippedAlreadyInVault + preSkippedCount,
    });

    void processIndices(pendingIndices, { skipNonRecipes: current.skipNonRecipes });
  }, [commitState, getCompletedVaultUrls, processIndices]);

  const pauseResumeQueue = useCallback(() => {
    const current = batchStateRef.current;
    if (!current) return;
    if (current.status === "running") {
      pausedRef.current = true;
      commitState((prev) => (prev ? { ...prev, status: "paused" } : prev));
    } else if (current.status === "paused") {
      if (current.restoredFromStorage || activeWorkerIdRef.current === 0) {
        void resumePreviousSync();
      } else {
        commitState((prev) => (prev ? { ...prev, status: "running" } : prev));
        triggerResume();
      }
    }
  }, [commitState, resumePreviousSync, triggerResume]);

  const cancelQueue = useCallback(() => {
    cancelRef.current = true;
    triggerResume();
    commitState((prev) =>
      prev
        ? {
            ...prev,
            status: "cancelled",
            currentIndex: null,
            currentTitle: null,
            restoredFromStorage: false,
          }
        : prev,
    );
  }, [commitState, triggerResume]);

  const retryFailedItems = useCallback(async () => {
    const current = batchStateRef.current;
    if (!current || current.status === "running") return;

    const failedIndices: number[] = [];
    const nextItems = current.items.map((item, idx) => {
      if (item.status === "error") {
        failedIndices.push(idx);
        return { ...item, status: "pending" as const, message: undefined };
      }
      return item;
    });

    if (failedIndices.length === 0) return;

    cancelRef.current = false;
    pausedRef.current = false;
    resumeResolversRef.current.splice(0);

    commitState({
      ...current,
      status: "running",
      items: nextItems,
      currentIndex: failedIndices[0] ?? null,
      currentTitle: nextItems[failedIndices[0] ?? 0]?.label ?? null,
      restoredFromStorage: false,
    });

    void processIndices(failedIndices, {
      skipNonRecipes: current.sourceType === "bulk" && current.skipNonRecipes,
    });
  }, [commitState, processIndices]);

  const retryBatchQuickLinks = useCallback(async () => {
    const current = batchStateRef.current;
    if (!current || current.status === "running") return;

    const cachedRecipes = qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
    const recipeByKey = new Map<string, Recipe>();
    for (const r of cachedRecipes) {
      const k = normalizeUrlComparisonKey(r.source_url);
      if (k) recipeByKey.set(k, r);
    }

    const quickIndices: number[] = [];
    const nextItems = current.items.map((item, idx) => {
      if (item.status === "quick_link") {
        quickIndices.push(idx);
        const key = normalizeUrlComparisonKey(item.rawUrl ?? item.url);
        const existingId = item.existingRecipeId ?? (key ? recipeByKey.get(key)?.id : undefined);
        return {
          ...item,
          ...(existingId ? { existingRecipeId: existingId } : {}),
          status: "pending" as const,
          message: undefined,
        };
      }
      return item;
    });

    if (quickIndices.length === 0) return;

    cancelRef.current = false;
    pausedRef.current = false;
    resumeResolversRef.current.splice(0);

    commitState({
      ...current,
      status: "running",
      items: nextItems,
      currentIndex: quickIndices[0] ?? null,
      currentTitle: nextItems[quickIndices[0] ?? 0]?.label ?? null,
      restoredFromStorage: false,
    });

    void processIndices(quickIndices, {
      skipNonRecipes: current.sourceType === "bulk" && current.skipNonRecipes,
    });
  }, [commitState, processIndices, qc]);

  const retryQuickLinkRecipes = useCallback(
    async (recipesToRetry: Recipe[], options?: { label?: string }) => {
      if (recipesToRetry.length === 0) return;
      if (recipesToRetry.length === 1) {
        await retrySingleRecipe(recipesToRetry[0]!);
        return;
      }

      if (batchStateRef.current?.status === "running") {
        toast.info(
          "A background sync is already running — pause or wait before retrying Quick Links.",
        );
        return;
      }

      cancelRef.current = false;
      pausedRef.current = false;
      resumeResolversRef.current.splice(0);

      const initialItems: BatchItemStatus[] = recipesToRetry.map((r) => {
        const normalized = normalizeSocialUrl(r.source_url);
        const colTag = extractCollectionTagFromRecipe(r);
        return {
          url: normalized,
          ...(r.source_url !== normalized ? { rawUrl: r.source_url } : {}),
          existingRecipeId: r.id,
          label: r.title,
          ...(colTag ? { boardName: colTag } : {}),
          status: "pending",
          attempts: 0,
        };
      });

      const queueLabel = options?.label?.trim() || "Retry Quick Links";
      const nextState: BatchQueueState = {
        id: `retry-ql-${Date.now()}`,
        sourceType: "bulk",
        title: queueLabel,
        status: "running",
        skipNonRecipes: false,
        items: initialItems,
        currentIndex: 0,
        currentTitle: initialItems[0]?.label ?? null,
        skippedAlreadyInVault: 0,
        restoredFromStorage: false,
        updatedAt: new Date().toISOString(),
      };

      commitState(nextState);
      toast.info(
        `Retrying ${initialItems.length.toLocaleString()} item${initialItems.length === 1 ? "" : "s"} 1 URL at a time…`,
      );
      void processIndices(
        initialItems.map((_, i) => i),
        { skipNonRecipes: false },
      );
    },
    [commitState, processIndices, retrySingleRecipe],
  );

  const saveAllFailedAsQuickLinks = useCallback(async () => {
    const current = batchStateRef.current;
    if (!current || current.status === "running") return;

    const failedEntries = current.items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.status === "error");

    if (failedEntries.length === 0) return;

    const existingUrls = await getCompletedVaultUrls();
    const isAlreadyInVault = buildVaultUrlMatcher(existingUrls);

    let savedCount = 0;
    const updatedItems = [...current.items];

    for (const { item, idx } of failedEntries) {
      const existingRecipe = findRecipeForItem(item);
      if (!existingRecipe && isAlreadyInVault(item.rawUrl ?? item.url)) {
        updatedItems[idx] = { ...item, status: "skipped", message: "Already in vault" };
        continue;
      }
      try {
        const savedQuick = await saveQuickLinkFallback(item, item.message, existingRecipe);
        savedCount++;
        updatedItems[idx] = {
          ...item,
          existingRecipeId: savedQuick.id,
          status: "quick_link",
          label: savedQuick.title,
          message: "Saved as Quick Link / Needs Caption",
        };
      } catch {
        // Leave item failed if save throws
      }
    }

    commitState((prev) => (prev ? { ...prev, items: updatedItems } : prev));
    if (savedCount > 0) {
      toast.success(
        `Saved ${savedCount} blocked recipe${savedCount === 1 ? "" : "s"} as Quick Link / Needs Caption cards in your vault.`,
      );
    }
  }, [commitState, findRecipeForItem, getCompletedVaultUrls, saveQuickLinkFallback]);

  const cancelAndClearQueue = useCallback(() => {
    cancelRef.current = true;
    pausedRef.current = false;
    activeWorkerIdRef.current = 0;
    const resolvers = resumeResolversRef.current.splice(0);
    resolvers.forEach((resolve) => resolve());
    commitState(null);
    toast.info("Sync queue cancelled and cleared.");
  }, [commitState]);

  const dismissQueue = useCallback(() => {
    cancelAndClearQueue();
  }, [cancelAndClearQueue]);

  const openImportDetails = useCallback((tab?: BatchSourceType) => {
    const targetTab = tab ?? batchStateRef.current?.sourceType ?? "bulk";
    setDialogTab(targetTab);
    setDialogOpen(true);
  }, []);

  const stats = useMemo(
    () => (batchState ? summarizeBatchQueue(batchState.items) : null),
    [batchState],
  );
  const queueActive = batchState?.status === "running" || batchState?.status === "paused";
  const canResumePrevious = Boolean(
    batchState &&
    stats &&
    stats.pending > 0 &&
    (batchState.status === "paused" || batchState.status === "cancelled"),
  );

  const value = useMemo<SyncQueueContextValue>(
    () => ({
      batchState,
      stats,
      queueActive,
      canResumePrevious,
      dialogOpen,
      setDialogOpen,
      dialogTab,
      setDialogTab,
      startBatchQueue,
      resumePreviousSync,
      pauseResumeQueue,
      cancelQueue,
      retryFailedItems,
      retryBatchQuickLinks,
      retryQuickLinkRecipes,
      retrySingleRecipe,
      saveAllFailedAsQuickLinks,
      cancelAndClearQueue,
      dismissQueue,
      openImportDetails,
    }),
    [
      batchState,
      stats,
      queueActive,
      canResumePrevious,
      dialogOpen,
      dialogTab,
      startBatchQueue,
      resumePreviousSync,
      pauseResumeQueue,
      cancelQueue,
      retryFailedItems,
      retryBatchQuickLinks,
      retryQuickLinkRecipes,
      retrySingleRecipe,
      saveAllFailedAsQuickLinks,
      cancelAndClearQueue,
      dismissQueue,
      openImportDetails,
    ],
  );

  return <SyncQueueContext.Provider value={value}>{children}</SyncQueueContext.Provider>;
}

export function useSyncQueue() {
  const ctx = useContext(SyncQueueContext);
  if (!ctx) {
    throw new Error("useSyncQueue must be used inside SyncQueueProvider");
  }
  return ctx;
}
