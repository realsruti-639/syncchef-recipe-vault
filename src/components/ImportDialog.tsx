import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  FileUp,
  FolderOpen,
  GitMerge,
  Link2,
  ListVideo,
  Loader2,
  Minimize2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  UploadCloud,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  detectPlatform,
  mergeExtractedRecipe,
  PLATFORM_LABEL,
  saveExtractedRecipe,
  type Recipe,
  type SaveRecipeInput,
} from "@/lib/recipes";
import {
  extractYoutubePlaylistId,
  extractYoutubeVideoId,
  normalizeSocialUrl,
  parseImportFileContent,
  resolveImportCandidateUrl,
  type BulkParseResult,
  type ParsedImportLink,
} from "@/lib/import-parsers";
import {
  areTitlesNearIdentical,
  downloadVaultBackupJson,
  findDuplicateRecipe,
} from "@/lib/power-features";
import { extractRecipeFn, fetchYoutubePlaylistFn } from "@/lib/sync-server-fns";
import type { PlaylistFetchResult } from "@/lib/extractor.server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const QUEUE_PACING_MS = 3000;
const MAX_VISIBLE_LOG_ITEMS = 30;

interface BatchItemStatus {
  url: string;
  label: string;
  status: "pending" | "processing" | "done" | "merged" | "skipped" | "error";
  message?: string | undefined;
}

type BatchSourceType = "bulk" | "playlist";
type BatchQueueStatus = "running" | "paused" | "completed" | "cancelled";

interface BatchQueueState {
  sourceType: BatchSourceType;
  title: string;
  status: BatchQueueStatus;
  items: BatchItemStatus[];
  currentIndex: number | null;
  currentTitle: string | null;
}

interface PendingDuplicateResolution {
  existing: Recipe;
  reason: "url" | "title";
  extracted: SaveRecipeInput;
}

function summarizeQueue(items: BatchItemStatus[]) {
  let done = 0;
  let merged = 0;
  let skipped = 0;
  let failed = 0;
  let processing = 0;
  let pending = 0;

  for (const item of items) {
    if (item.status === "done") done++;
    else if (item.status === "merged") merged++;
    else if (item.status === "skipped") skipped++;
    else if (item.status === "error") failed++;
    else if (item.status === "processing") processing++;
    else pending++;
  }

  const total = items.length;
  const extracted = done + merged;
  const processed = extracted + skipped + failed;
  const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

  return { total, done, merged, skipped, extracted, failed, processing, pending, processed, pct };
}

function getVisibleBatchItems(items: BatchItemStatus[]): BatchItemStatus[] {
  if (items.length <= MAX_VISIBLE_LOG_ITEMS) return items;

  const processing = items.filter((i) => i.status === "processing");
  const failed = items.filter((i) => i.status === "error");
  const completed = items.filter(
    (i) => i.status === "done" || i.status === "merged" || i.status === "skipped",
  );
  const recentCompleted = completed.slice(
    -Math.max(5, MAX_VISIBLE_LOG_ITEMS - processing.length - Math.min(failed.length, 10)),
  );

  const picked = new Set<BatchItemStatus>([
    ...processing,
    ...failed.slice(-10),
    ...recentCompleted,
  ]);
  return items.filter((i) => picked.has(i));
}

export function ImportDialog() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("quick");
  const qc = useQueryClient();

  // Tab 1: Quick Add Link
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicateResolution | null>(null);
  const resolvedQuickUrl = resolveImportCandidateUrl(url) ?? url.trim();
  const platform = detectPlatform(resolvedQuickUrl);

  // Tab 2: Bulk Import Saved Files
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedBulk, setParsedBulk] = useState<
    (BulkParseResult & { titleDuplicateCount: number }) | null
  >(null);
  const [selectedBoard, setSelectedBoard] = useState<string>("__ALL__");
  const [autoSkipNonRecipes, setAutoSkipNonRecipes] = useState(true);
  const skipNonRecipesRef = useRef(autoSkipNonRecipes);
  skipNonRecipesRef.current = autoSkipNonRecipes;

  // Tab 3: YouTube Playlist Sync
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [playlistLoading, setPlaylistLoading] = useState(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlistData, setPlaylistData] = useState<{
    info: PlaylistFetchResult;
    newLinks: ParsedImportLink[];
    duplicateCount: number;
  } | null>(null);

  // Shared Paced Sequential Queue Worker (handles both Bulk File & YouTube Playlist)
  const [batchState, setBatchState] = useState<BatchQueueState | null>(null);
  const batchItemsRef = useRef<BatchItemStatus[]>([]);
  const linksByUrlRef = useRef<Map<string, ParsedImportLink>>(new Map());
  const pausedRef = useRef(false);
  const cancelRef = useRef(false);
  const resumeResolversRef = useRef<Array<() => void>>([]);

  useEffect(() => {
    const resolversList = resumeResolversRef.current;
    return () => {
      cancelRef.current = true;
      pausedRef.current = false;
      const resolvers = resolversList.splice(0);
      resolvers.forEach((resolve) => resolve());
    };
  }, []);

  function getExistingRecipes(): Recipe[] {
    return qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
  }

  function getExistingUrls(): string[] {
    return getExistingRecipes().map((r) => r.source_url);
  }

  function upsertRecipeIntoCache(saved: Recipe, isMerge: boolean) {
    qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => {
      if (isMerge) {
        const exists = prev.some((r) => r.id === saved.id);
        return exists ? prev.map((r) => (r.id === saved.id ? saved : r)) : [saved, ...prev];
      }
      if (prev.some((r) => r.id === saved.id)) return prev;
      return [saved, ...prev];
    });
    void qc.invalidateQueries({ queryKey: ["recipes"] });
  }

  // Instant URL duplicate check as the user types/pastes in Tab 1
  const instantUrlDuplicate = useMemo(() => {
    if (!resolvedQuickUrl || !platform) return null;
    const existing = qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
    return findDuplicateRecipe(existing, { url: resolvedQuickUrl });
  }, [resolvedQuickUrl, platform, qc]);

  async function finalizeQuickSave(mode: "new" | "merge") {
    if (!pendingDuplicate) return;
    setQuickBusy(true);
    try {
      if (mode === "merge") {
        const merged = await mergeExtractedRecipe(
          pendingDuplicate.existing,
          pendingDuplicate.extracted,
        );
        upsertRecipeIntoCache(merged, true);
        toast.success(`Merged new details into "${pendingDuplicate.existing.title}"`);
      } else {
        const created = await saveExtractedRecipe(pendingDuplicate.extracted);
        upsertRecipeIntoCache(created, false);
        toast.success(`Saved "${pendingDuplicate.extracted.title}" as a separate recipe`);
      }
      setPendingDuplicate(null);
      setUrl("");
      setNotes("");
      setQuickError(null);
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save recipe.";
      setQuickError(msg);
      toast.error(msg);
    } finally {
      setQuickBusy(false);
    }
  }

  async function handleQuickSubmit(e: React.FormEvent) {
    e.preventDefault();
    setQuickError(null);
    setPendingDuplicate(null);
    if (!platform || !resolvedQuickUrl) {
      setQuickError("Paste a valid Instagram, YouTube, or Pinterest link.");
      return;
    }

    setQuickBusy(true);
    try {
      const result = await extractRecipeFn({
        data: {
          url: resolvedQuickUrl,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        },
      });

      if (!result.ok) {
        setQuickError(result.error);
        setQuickBusy(false);
        return;
      }

      const duplicate = findDuplicateRecipe(getExistingRecipes(), {
        url: result.recipe.source_url,
        title: result.recipe.title,
      });

      if (duplicate) {
        setPendingDuplicate({
          existing: duplicate.recipe,
          reason: duplicate.reason,
          extracted: result.recipe,
        });
        setQuickBusy(false);
        return;
      }

      const saved = await saveExtractedRecipe(result.recipe);
      upsertRecipeIntoCache(saved, false);
      toast.success(`Saved "${result.recipe.title}" to your vault`);
      setUrl("");
      setNotes("");
      setQuickError(null);
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to extract recipe.";
      setQuickError(msg);
      toast.error(msg);
    } finally {
      setQuickBusy(false);
    }
  }

  function triggerResume() {
    pausedRef.current = false;
    const resolvers = resumeResolversRef.current.splice(0);
    resolvers.forEach((resolve) => resolve());
  }

  function handlePauseResume() {
    if (!batchState) return;
    if (batchState.status === "running") {
      pausedRef.current = true;
      setBatchState((prev) => (prev ? { ...prev, status: "paused" } : prev));
    } else if (batchState.status === "paused") {
      setBatchState((prev) => (prev ? { ...prev, status: "running" } : prev));
      triggerResume();
    }
  }

  function handleCancelQueue() {
    cancelRef.current = true;
    triggerResume();
    setBatchState((prev) =>
      prev
        ? {
            ...prev,
            status: "cancelled",
            currentIndex: null,
            currentTitle: null,
          }
        : prev,
    );
  }

  async function waitIfPausedOrCancelled(): Promise<boolean> {
    if (cancelRef.current) return false;
    while (pausedRef.current && !cancelRef.current) {
      setBatchState((prev) => (prev ? { ...prev, status: "paused" } : prev));
      await new Promise<void>((resolve) => {
        resumeResolversRef.current.push(resolve);
      });
    }
    if (cancelRef.current) return false;
    setBatchState((prev) => (prev ? { ...prev, status: "running" } : prev));
    return true;
  }

  async function paceDelay(ms: number): Promise<boolean> {
    let remaining = ms;
    while (remaining > 0) {
      if (cancelRef.current) return false;
      if (pausedRef.current) {
        const cont = await waitIfPausedOrCancelled();
        if (!cont) return false;
      }
      const step = Math.min(150, remaining);
      await new Promise((resolve) => setTimeout(resolve, step));
      remaining -= step;
    }
    return !cancelRef.current;
  }

  function updateItemAt(idx: number, updater: (entry: BatchItemStatus) => BatchItemStatus) {
    const nextItems = batchItemsRef.current.map((entry, i) => (i === idx ? updater(entry) : entry));
    batchItemsRef.current = nextItems;
    setBatchState((prev) => (prev ? { ...prev, items: nextItems } : prev));
  }

  async function processSequentialIndices(
    indicesToRun: number[],
    options?: { skipNonRecipes?: boolean },
  ) {
    const shouldSkipNonRecipes = options?.skipNonRecipes ?? false;
    let sessionDone = 0;
    let sessionMerged = 0;
    let sessionSkipped = 0;
    let sessionFailed = 0;

    for (let pos = 0; pos < indicesToRun.length; pos++) {
      const idx = indicesToRun[pos];
      if (idx === undefined) continue;

      const canProceed = await waitIfPausedOrCancelled();
      if (!canProceed) break;

      const target = batchItemsRef.current[idx];
      if (!target) continue;

      const itemUrl = target.url;
      const nextItems = batchItemsRef.current.map((entry, i) =>
        i === idx ? { url: entry.url, label: entry.label, status: "processing" as const } : entry,
      );
      batchItemsRef.current = nextItems;
      setBatchState((prev) =>
        prev
          ? {
              ...prev,
              status: "running",
              currentIndex: idx,
              currentTitle: target.label,
              items: nextItems,
            }
          : prev,
      );

      const parsedLink = linksByUrlRef.current.get(itemUrl);
      const rawUrl = parsedLink?.url ?? itemUrl;
      const hintTitle = parsedLink?.hintTitle;

      try {
        // Double-check against live cache in case it was already saved earlier
        const preExisting = findDuplicateRecipe(getExistingRecipes(), { url: rawUrl });
        if (preExisting) {
          sessionMerged++;
          updateItemAt(idx, (entry) => ({
            ...entry,
            status: "merged",
            label: preExisting.recipe.title,
            message: "Already in vault",
          }));
        } else {
          const res = await extractRecipeFn({
            data: {
              url: rawUrl,
              ...(hintTitle ? { hintTitle } : {}),
              ...(shouldSkipNonRecipes ? { skipNonRecipes: true } : {}),
            },
          });

          if (!res.ok) {
            sessionFailed++;
            updateItemAt(idx, (entry) => ({
              ...entry,
              status: "error",
              message: res.error,
            }));
          } else if (res.skippedNonRecipe) {
            sessionSkipped++;
            updateItemAt(idx, (entry) => ({
              ...entry,
              status: "skipped",
              label: res.recipe.title || entry.label,
              message: res.recipe.flavor_profile || "Non-recipe pin discarded",
            }));
          } else {
            const duplicate = findDuplicateRecipe(getExistingRecipes(), {
              url: res.recipe.source_url,
              title: res.recipe.title,
            });
            if (duplicate) {
              const merged = await mergeExtractedRecipe(duplicate.recipe, res.recipe);
              upsertRecipeIntoCache(merged, true);
              sessionMerged++;
              updateItemAt(idx, (entry) => ({
                ...entry,
                status: "merged",
                label: merged.title,
                message: "Merged duplicate",
              }));
            } else {
              const saved = await saveExtractedRecipe(res.recipe);
              upsertRecipeIntoCache(saved, false);
              sessionDone++;
              updateItemAt(idx, (entry) => ({
                ...entry,
                status: "done",
                label: saved.title,
              }));
            }
          }
        }
      } catch (err) {
        sessionFailed++;
        const msg = err instanceof Error ? err.message : "Extraction failed";
        updateItemAt(idx, (entry) => ({
          ...entry,
          status: "error",
          message: msg,
        }));
      }

      // Strictly wait 3 seconds between requests unless cancelled or this was the final item
      if (pos < indicesToRun.length - 1) {
        const contAfterDelay = await paceDelay(QUEUE_PACING_MS);
        if (!contAfterDelay) break;
      }
    }

    const wasCancelled = cancelRef.current;
    setBatchState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        status: wasCancelled ? "cancelled" : "completed",
        currentIndex: null,
        currentTitle: null,
      };
    });

    if (wasCancelled) {
      const savedCount = sessionDone + sessionMerged;
      toast.info(
        savedCount > 0
          ? `Sync paused/stopped. ${savedCount} recipe${savedCount === 1 ? "" : "s"} already saved to your vault.`
          : "Sync stopped.",
      );
    } else if (sessionDone > 0 || sessionMerged > 0 || sessionSkipped > 0) {
      const parts: string[] = [];
      if (sessionDone > 0) parts.push(`extracted ${sessionDone} new`);
      if (sessionMerged > 0)
        parts.push(`merged ${sessionMerged} duplicate${sessionMerged === 1 ? "" : "s"}`);
      if (sessionSkipped > 0) parts.push(`skipped ${sessionSkipped} non-recipe`);
      if (sessionFailed > 0) parts.push(`${sessionFailed} failed`);
      toast.success(`Sync complete: ${parts.join(", ")}`);
    } else if (sessionFailed > 0) {
      toast.error(
        `Could not extract ${sessionFailed} video${sessionFailed === 1 ? "" : "s"}. Click "Retry Failed" to try again.`,
      );
    }
  }

  async function startPacedQueue(
    sourceType: BatchSourceType,
    title: string,
    links: ParsedImportLink[],
    options?: { skipNonRecipes?: boolean },
  ) {
    if (links.length === 0) return;

    cancelRef.current = false;
    pausedRef.current = false;
    resumeResolversRef.current.splice(0);

    const map = new Map<string, ParsedImportLink>();
    for (const l of links) {
      map.set(l.normalizedUrl, l);
    }
    linksByUrlRef.current = map;

    const initialItems: BatchItemStatus[] = links.map((l) => ({
      url: l.normalizedUrl,
      label: l.hintTitle || l.normalizedUrl,
      status: "pending",
    }));

    batchItemsRef.current = initialItems;
    setBatchState({
      sourceType,
      title,
      status: "running",
      items: initialItems,
      currentIndex: 0,
      currentTitle: initialItems[0]?.label ?? null,
    });

    const indices = links.map((_, i) => i);
    await processSequentialIndices(indices, options);
  }

  async function handleRetryFailed() {
    if (!batchState) return;
    if (batchState.status === "running" || batchState.status === "paused") return;

    const failedIndices: number[] = [];
    const nextItems = batchState.items.map((item, idx) => {
      if (item.status === "error") {
        failedIndices.push(idx);
        return { url: item.url, label: item.label, status: "pending" as const };
      }
      return item;
    });

    if (failedIndices.length === 0) return;

    cancelRef.current = false;
    pausedRef.current = false;
    resumeResolversRef.current.splice(0);

    batchItemsRef.current = nextItems;
    setBatchState({
      ...batchState,
      status: "running",
      items: nextItems,
      currentIndex: failedIndices[0] ?? null,
      currentTitle: nextItems[failedIndices[0] ?? 0]?.label ?? null,
    });

    await processSequentialIndices(failedIndices, {
      skipNonRecipes: batchState.sourceType === "bulk" && skipNonRecipesRef.current,
    });
  }

  function filterBatchLinksWithTitleDedup(rawLinks: ParsedImportLink[]): {
    uniqueLinks: ParsedImportLink[];
    titleDupCount: number;
  } {
    const existing = getExistingRecipes();
    const accepted: ParsedImportLink[] = [];
    let titleDupCount = 0;

    for (const item of rawLinks) {
      if (item.hintTitle) {
        const matchesExisting = existing.some((r) =>
          areTitlesNearIdentical(r.title, item.hintTitle ?? ""),
        );
        const matchesBatch = accepted.some(
          (a) => a.hintTitle && areTitlesNearIdentical(a.hintTitle, item.hintTitle ?? ""),
        );
        if (matchesExisting || matchesBatch) {
          titleDupCount++;
          continue;
        }
      }
      accepted.push(item);
    }

    return { uniqueLinks: accepted, titleDupCount };
  }

  async function handleFileSelected(file: File) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".json") && !lower.endsWith(".html") && !lower.endsWith(".htm")) {
      toast.error("Please upload a .json or .html export file.");
      return;
    }
    const content = await file.text();
    const rawResult = parseImportFileContent(content, file.name, getExistingUrls());
    const { uniqueLinks, titleDupCount } = filterBatchLinksWithTitleDedup(rawResult.links);

    // Recompute newCount per board after title deduplication so dropdown counts match exactly
    const newCountsByBoard = new Map<string, number>();
    for (const item of uniqueLinks) {
      if (item.boardName) {
        newCountsByBoard.set(item.boardName, (newCountsByBoard.get(item.boardName) ?? 0) + 1);
      }
    }
    const syncedBoards = rawResult.boards.map((b) => ({
      ...b,
      newCount: newCountsByBoard.get(b.name) ?? 0,
    }));

    setFileName(file.name);
    setSelectedBoard("__ALL__");
    setParsedBulk({
      totalFound: rawResult.totalFound,
      duplicateCount: rawResult.duplicateCount + titleDupCount,
      titleDuplicateCount: titleDupCount,
      links: uniqueLinks,
      boards: syncedBoards,
    });
    if (
      batchState?.sourceType === "bulk" &&
      batchState.status !== "running" &&
      batchState.status !== "paused"
    ) {
      setBatchState(null);
    }
  }

  const boardFilteredBulkLinks = useMemo(() => {
    if (!parsedBulk) return [];
    if (selectedBoard === "__ALL__") return parsedBulk.links;
    return parsedBulk.links.filter((l) => l.boardName === selectedBoard);
  }, [parsedBulk, selectedBoard]);

  async function handleStartBulkImport() {
    if (!parsedBulk || boardFilteredBulkLinks.length === 0) return;
    const label =
      selectedBoard !== "__ALL__"
        ? `${fileName ?? "Pinterest"} · ${selectedBoard}`
        : (fileName ?? "Saved Export File");
    await startPacedQueue("bulk", label, boardFilteredBulkLinks, {
      skipNonRecipes: autoSkipNonRecipes,
    });
  }

  async function handleFetchPlaylist(e: React.FormEvent) {
    e.preventDefault();
    setPlaylistError(null);
    setPlaylistData(null);

    if (!extractYoutubePlaylistId(playlistUrl)) {
      setPlaylistError(
        "Paste a YouTube playlist URL containing ?list=... (e.g. https://www.youtube.com/playlist?list=PL...).",
      );
      return;
    }

    setPlaylistLoading(true);
    try {
      const info = await fetchYoutubePlaylistFn({ data: { url: playlistUrl.trim() } });
      const existingUrls = getExistingUrls();
      const existingSet = new Set(existingUrls.map(normalizeSocialUrl));
      const existingYtIds = new Set(
        existingUrls.map((u) => extractYoutubeVideoId(u)).filter((id): id is string => Boolean(id)),
      );
      const urlFiltered: ParsedImportLink[] = info.videos
        .map((v) => ({
          url: v.url,
          normalizedUrl: normalizeSocialUrl(v.url),
          platform: "youtube" as const,
          hintTitle: v.title,
          videoId: v.videoId,
        }))
        .filter((v) => !existingSet.has(v.normalizedUrl) && !existingYtIds.has(v.videoId))
        .map(({ videoId: _videoId, ...rest }) => rest);

      const { uniqueLinks } = filterBatchLinksWithTitleDedup(urlFiltered);

      setPlaylistData({
        info,
        newLinks: uniqueLinks,
        duplicateCount: info.videos.length - uniqueLinks.length,
      });
      if (
        batchState?.sourceType === "playlist" &&
        batchState.status !== "running" &&
        batchState.status !== "paused"
      ) {
        setBatchState(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to load playlist.";
      setPlaylistError(msg);
    } finally {
      setPlaylistLoading(false);
    }
  }

  async function handleSyncPlaylist() {
    if (!playlistData || playlistData.newLinks.length === 0) return;
    await startPacedQueue("playlist", playlistData.info.playlistTitle, playlistData.newLinks);
  }

  const queueActive = batchState?.status === "running" || batchState?.status === "paused";
  const stats = useMemo(() => (batchState ? summarizeQueue(batchState.items) : null), [batchState]);
  const visibleItems = useMemo(
    () => (batchState ? getVisibleBatchItems(batchState.items) : []),
    [batchState],
  );

  function renderQueueProgressPanel(targetSource: BatchSourceType) {
    if (!batchState || batchState.sourceType !== targetSource || !stats) return null;

    const isRunning = batchState.status === "running";
    const isPaused = batchState.status === "paused";
    const isActive = isRunning || isPaused;

    return (
      <div className="space-y-3 rounded-2xl border border-primary/20 bg-secondary/30 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-foreground tabular-nums">
              Extracted {stats.extracted} / {stats.total} recipes
            </div>
            <div className="mt-0.5 max-w-sm truncate text-xs text-muted-foreground">
              {isRunning && batchState.currentTitle
                ? `Processing: ${batchState.currentTitle}`
                : isPaused
                  ? `Paused${batchState.currentTitle ? ` • ${batchState.currentTitle}` : ""}`
                  : batchState.status === "cancelled"
                    ? "Sync stopped (all extracted recipes saved)"
                    : "Sync finished"}
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs tabular-nums">
            {stats.skipped > 0 && (
              <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-muted-foreground">
                {stats.skipped} non-recipe skipped
              </span>
            )}
            {stats.failed > 0 && (
              <span className="rounded-md bg-destructive/10 px-2 py-0.5 font-medium text-destructive">
                {stats.failed} failed
              </span>
            )}
            <span className="font-semibold text-muted-foreground">{stats.pct}%</span>
          </div>
        </div>

        <Progress value={stats.pct} />

        <div className="flex flex-wrap items-center gap-2">
          {isActive && (
            <>
              <Button
                type="button"
                size="sm"
                variant={isPaused ? "default" : "outline"}
                onClick={handlePauseResume}
                className="rounded-full"
              >
                {isPaused ? (
                  <>
                    <Play className="size-3.5" />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause className="size-3.5" />
                    Pause
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleCancelQueue}
                className="rounded-full text-destructive hover:text-destructive"
              >
                <Square className="size-3.5" />
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setOpen(false)}
                className="ml-auto rounded-full text-xs text-muted-foreground"
              >
                <Minimize2 className="size-3.5" />
                Run in background
              </Button>
            </>
          )}

          {!isActive && stats.failed > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleRetryFailed()}
              className="rounded-full border-destructive/30 text-destructive hover:bg-destructive/10"
            >
              <RotateCcw className="size-3.5" />
              Retry Failed ({stats.failed})
            </Button>
          )}
        </div>

        <div className="space-y-1.5">
          {batchState.items.length > MAX_VISIBLE_LOG_ITEMS && (
            <p className="text-[11px] text-muted-foreground">
              Showing active, failed &amp; latest {visibleItems.length} of {batchState.items.length}{" "}
              queued items (every recipe auto-saves immediately)
            </p>
          )}
          <div className="max-h-44 space-y-1.5 overflow-y-auto">
            {visibleItems.map((item) => (
              <div
                key={item.url}
                className="flex items-center justify-between gap-2 rounded-lg bg-card px-2.5 py-1.5 text-xs"
              >
                <span className="truncate font-medium">{item.label}</span>
                <span className="shrink-0">
                  {item.status === "processing" && (
                    <Loader2 className="size-3.5 animate-spin text-primary" />
                  )}
                  {item.status === "done" && <CheckCircle2 className="size-3.5 text-accent" />}
                  {item.status === "merged" && (
                    <span className="inline-flex items-center gap-1 font-medium text-primary">
                      <GitMerge className="size-3" /> Merged
                    </span>
                  )}
                  {item.status === "skipped" && (
                    <span
                      className="inline-flex items-center gap-1 font-medium text-muted-foreground"
                      title={item.message}
                    >
                      <Ban className="size-3" /> Non-recipe
                    </span>
                  )}
                  {item.status === "error" && (
                    <span className="text-destructive" title={item.message}>
                      Failed
                    </span>
                  )}
                  {item.status === "pending" && (
                    <span className="text-muted-foreground">Queued</span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && quickBusy) return;
          setOpen(next);
          if (!next) setPendingDuplicate(null);
        }}
      >
        <DialogTrigger asChild>
          <Button className="shrink-0 rounded-full whitespace-nowrap">
            {queueActive ? <Loader2 className="animate-spin" /> : <Plus />}
            <span className="hidden sm:inline">
              {queueActive && stats
                ? `Syncing (${stats.extracted}/${stats.total})`
                : "Sync / Import"}
            </span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="font-display text-2xl">Sync &amp; Import Recipes</DialogTitle>
            <DialogDescription>
              Auto-extract ingredients, cooking steps, and tags with immediate auto-save &amp;
              rate-limit protection.
            </DialogDescription>
          </DialogHeader>

          <Tabs value={tab} onValueChange={setTab} className="mt-1">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger
                value="quick"
                disabled={quickBusy || queueActive}
                className="gap-1.5 text-xs sm:text-sm"
              >
                <Link2 className="size-3.5" />
                <span className="truncate">Quick Add Link</span>
              </TabsTrigger>
              <TabsTrigger
                value="bulk"
                disabled={quickBusy || (queueActive && batchState?.sourceType !== "bulk")}
                className="gap-1.5 text-xs sm:text-sm"
              >
                <FileUp className="size-3.5" />
                <span className="truncate">Bulk Files</span>
              </TabsTrigger>
              <TabsTrigger
                value="playlist"
                disabled={quickBusy || (queueActive && batchState?.sourceType !== "playlist")}
                className="gap-1.5 text-xs sm:text-sm"
              >
                <ListVideo className="size-3.5" />
                <span className="truncate">YT Playlist</span>
              </TabsTrigger>
            </TabsList>

            {/* TAB 1: Quick Add Link */}
            <TabsContent value="quick" className="mt-4">
              {pendingDuplicate ? (
                <div className="space-y-4 rounded-2xl border border-amber-500/35 bg-terracotta-soft/60 p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 size-5 shrink-0 text-primary" />
                    <div className="space-y-1 text-sm">
                      <h4 className="font-semibold text-foreground">
                        {pendingDuplicate.reason === "url"
                          ? "This link is already in your vault"
                          : "Near-identical recipe already saved"}
                      </h4>
                      <p className="text-muted-foreground">
                        Matched saved recipe:{" "}
                        <strong className="text-foreground">
                          {pendingDuplicate.existing.title}
                        </strong>
                        {pendingDuplicate.reason === "title" &&
                          ` (extracted as "${pendingDuplicate.extracted.title}")`}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={quickBusy}
                      onClick={() => void finalizeQuickSave("merge")}
                      className="rounded-full"
                    >
                      <GitMerge className="size-3.5" />
                      Merge into Existing
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={quickBusy}
                      onClick={() => void finalizeQuickSave("new")}
                      className="rounded-full bg-card"
                    >
                      Save as Separate Copy
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={quickBusy}
                      onClick={() => setPendingDuplicate(null)}
                      className="rounded-full"
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleQuickSubmit} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="quick-url">Video or Pin URL</Label>
                    <Input
                      id="quick-url"
                      required
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value);
                        setQuickError(null);
                      }}
                      placeholder="https://www.instagram.com/reel/… or YouTube Short / Pinterest Pin"
                    />
                    {url && (
                      <p className="text-xs text-muted-foreground">
                        {platform
                          ? `Detected platform: ${PLATFORM_LABEL[platform]}`
                          : "Paste an Instagram Reel, YouTube Short/video, or Pinterest Pin link"}
                      </p>
                    )}
                    {instantUrlDuplicate && (
                      <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-terracotta-soft/60 px-3 py-2 text-xs">
                        <span className="flex items-center gap-1.5 text-foreground">
                          <AlertTriangle className="size-3.5 shrink-0 text-primary" />
                          Already saved as <strong>{instantUrlDuplicate.recipe.title}</strong>
                        </span>
                        <Link
                          to="/recipes/$id"
                          params={{ id: instantUrlDuplicate.recipe.id }}
                          onClick={() => setOpen(false)}
                          className="shrink-0 font-semibold text-primary underline-offset-2 hover:underline"
                        >
                          View
                        </Link>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="quick-notes">
                      Paste Caption / Recipe Notes{" "}
                      <span className="font-normal text-muted-foreground">
                        (optional — useful if Instagram/Pinterest blocks auto-reading)
                      </span>
                    </Label>
                    <Textarea
                      id="quick-notes"
                      rows={4}
                      value={notes}
                      onChange={(e) => {
                        setNotes(e.target.value);
                        setQuickError(null);
                      }}
                      placeholder="Paste the video caption, ingredient list, or instructions here..."
                    />
                  </div>

                  {quickError && (
                    <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 size-4 shrink-0" />
                      <span>{quickError}</span>
                    </div>
                  )}

                  <Button type="submit" disabled={quickBusy} className="w-full rounded-full">
                    {quickBusy ? (
                      <>
                        <Loader2 className="animate-spin" />
                        Extracting recipe with Gemini AI…
                      </>
                    ) : instantUrlDuplicate ? (
                      <>
                        <GitMerge />
                        Re-extract &amp; Merge Existing
                      </>
                    ) : (
                      <>
                        <Sparkles />
                        Sync &amp; Extract Recipe
                      </>
                    )}
                  </Button>
                </form>
              )}
            </TabsContent>

            {/* TAB 2: Bulk Import Saved Files */}
            <TabsContent value="bulk" className="mt-4 space-y-4">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (queueActive) return;
                  const file = e.dataTransfer.files?.[0];
                  if (file) void handleFileSelected(file);
                }}
                onClick={() => {
                  if (!queueActive) fileInputRef.current?.click();
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.key === "Enter" || e.key === " ") && !queueActive) {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
                className={cn(
                  "flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-6 text-center transition",
                  queueActive ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                  dragOver
                    ? "border-primary bg-terracotta-soft/50"
                    : "border-border bg-secondary/40 hover:border-primary/60",
                )}
              >
                <UploadCloud className="size-8 text-primary" />
                <div className="text-sm font-medium">
                  {fileName
                    ? `Loaded: ${fileName}`
                    : "Drop your saved export file here, or click to browse"}
                </div>
                <p className="max-w-sm text-xs text-muted-foreground">
                  Accepts <code className="font-mono">.json</code> or{" "}
                  <code className="font-mono">.html</code> exports from Instagram (Download Your
                  Information → Saved), YouTube (Google Takeout), or Pinterest.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.html,.htm,application/json,text/html"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleFileSelected(file);
                    e.target.value = "";
                  }}
                />
              </div>

              {parsedBulk && (
                <div className="space-y-3 rounded-2xl border bg-card p-4">
                  <div className="text-sm">
                    Found <strong className="tabular-nums">{parsedBulk.totalFound}</strong>{" "}
                    supported link{parsedBulk.totalFound === 1 ? "" : "s"}{" "}
                    <span className="text-muted-foreground tabular-nums">
                      (<strong>{parsedBulk.links.length}</strong> new, {parsedBulk.duplicateCount}{" "}
                      already in vault)
                    </span>
                  </div>

                  {parsedBulk.boards.length > 0 && (
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="pinterest-board-select"
                        className="flex items-center gap-1.5 text-xs font-semibold"
                      >
                        <FolderOpen className="size-3.5 text-primary" />
                        Filter by Board
                      </Label>
                      <Select
                        value={selectedBoard}
                        onValueChange={setSelectedBoard}
                        disabled={queueActive}
                      >
                        <SelectTrigger
                          id="pinterest-board-select"
                          className="h-9 text-xs sm:text-sm"
                        >
                          <SelectValue placeholder="Choose a board…" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__ALL__">
                            All Boards ({parsedBulk.links.length} new)
                          </SelectItem>
                          {parsedBulk.boards.map((board) => (
                            <SelectItem key={board.name} value={board.name}>
                              {board.name} ({board.newCount} new · {board.count} total)
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3 rounded-xl border bg-secondary/40 px-3 py-2.5">
                    <div className="space-y-0.5">
                      <Label htmlFor="auto-skip-non-recipes" className="text-xs font-semibold">
                        Auto-Skip Non-Recipes
                      </Label>
                      <p className="text-[11px] text-muted-foreground">
                        Automatically discard outfits, quotes, decor &amp; non-food pins instead of
                        cluttering your vault.
                      </p>
                    </div>
                    <Switch
                      id="auto-skip-non-recipes"
                      checked={autoSkipNonRecipes}
                      disabled={queueActive}
                      onCheckedChange={setAutoSkipNonRecipes}
                    />
                  </div>

                  {batchState?.sourceType === "bulk" ? (
                    renderQueueProgressPanel("bulk")
                  ) : boardFilteredBulkLinks.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {selectedBoard !== "__ALL__"
                        ? `All pins from board "${selectedBoard}" are already saved in your vault.`
                        : "All links from this file are already saved in your vault (or match existing titles)."}
                    </p>
                  ) : null}

                  {(!batchState ||
                    batchState.sourceType !== "bulk" ||
                    (batchState.status !== "running" && batchState.status !== "paused")) && (
                    <Button
                      type="button"
                      disabled={boardFilteredBulkLinks.length === 0 || queueActive}
                      onClick={handleStartBulkImport}
                      className="w-full rounded-full"
                    >
                      <Sparkles />
                      Sync {boardFilteredBulkLinks.length} New Recipe
                      {boardFilteredBulkLinks.length === 1 ? "" : "s"}
                      {selectedBoard !== "__ALL__" ? ` from "${selectedBoard}"` : ""} (1 every 3s)
                    </Button>
                  )}
                </div>
              )}
            </TabsContent>

            {/* TAB 3: YouTube Playlist Sync */}
            <TabsContent value="playlist" className="mt-4 space-y-4">
              <form onSubmit={handleFetchPlaylist} className="space-y-3">
                <div className="space-y-2">
                  <Label htmlFor="playlist-url">YouTube Playlist URL</Label>
                  <div className="flex gap-2">
                    <Input
                      id="playlist-url"
                      required
                      disabled={queueActive}
                      value={playlistUrl}
                      onChange={(e) => {
                        setPlaylistUrl(e.target.value);
                        setPlaylistError(null);
                      }}
                      placeholder="https://www.youtube.com/playlist?list=PL..."
                    />
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={playlistLoading || queueActive}
                      className="shrink-0 rounded-full"
                    >
                      {playlistLoading ? <Loader2 className="animate-spin" /> : "Scan"}
                    </Button>
                  </div>
                </div>
              </form>

              {playlistError && (
                <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <span>{playlistError}</span>
                </div>
              )}

              {playlistData && (
                <div className="space-y-3 rounded-2xl border bg-card p-4">
                  <div>
                    <h4 className="font-display text-base font-semibold">
                      {playlistData.info.playlistTitle}
                    </h4>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      Found{" "}
                      <strong className="text-foreground">{playlistData.info.videos.length}</strong>{" "}
                      video{playlistData.info.videos.length === 1 ? "" : "s"} (
                      <strong className="text-foreground">{playlistData.newLinks.length}</strong>{" "}
                      new, {playlistData.duplicateCount} already in vault)
                    </p>
                  </div>

                  {batchState?.sourceType === "playlist" ? (
                    renderQueueProgressPanel("playlist")
                  ) : playlistData.newLinks.length > 0 ? (
                    <div className="max-h-36 space-y-1 overflow-y-auto text-xs text-muted-foreground">
                      {playlistData.newLinks.slice(0, 8).map((v) => (
                        <div key={v.normalizedUrl} className="truncate">
                          • {v.hintTitle || v.url}
                        </div>
                      ))}
                      {playlistData.newLinks.length > 8 && (
                        <div>+ {playlistData.newLinks.length - 8} more videos ready to queue</div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Every video in this playlist is already saved in your vault.
                    </p>
                  )}

                  {(!batchState ||
                    batchState.sourceType !== "playlist" ||
                    (batchState.status !== "running" && batchState.status !== "paused")) && (
                    <Button
                      type="button"
                      disabled={playlistData.newLinks.length === 0 || queueActive}
                      onClick={handleSyncPlaylist}
                      className="w-full rounded-full"
                    >
                      <Sparkles />
                      Sync {playlistData.newLinks.length} Playlist Video
                      {playlistData.newLinks.length === 1 ? "" : "s"} (1 every 3s)
                    </Button>
                  )}
                </div>
              )}
            </TabsContent>
          </Tabs>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {getExistingRecipes().length} recipes stored in vault
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                const recipes = getExistingRecipes();
                const filename = downloadVaultBackupJson(recipes);
                toast.success(`Exported ${recipes.length} recipes to ${filename}`);
              }}
              className="rounded-full text-xs"
            >
              <Download className="size-3.5" />
              Export Vault Backup (.json)
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Floating Sync Progress Bar when modal is minimized/closed */}
      {!open && batchState && stats && (
        <div
          role="region"
          aria-label="Sync progress"
          className="fixed right-4 bottom-4 z-40 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card p-3.5 shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                {batchState.status === "running" && <Loader2 className="size-3.5 animate-spin" />}
                {batchState.status === "paused" && <Pause className="size-3.5" />}
                {batchState.status === "completed" && (
                  <CheckCircle2 className="size-3.5 text-accent" />
                )}
                {batchState.status === "cancelled" && <Square className="size-3.5" />}
                <span className="truncate">
                  {batchState.sourceType === "playlist" ? "Playlist Sync" : "Bulk Import"} ·{" "}
                  <span className="tabular-nums">
                    Extracted {stats.extracted} / {stats.total} recipes
                  </span>
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {batchState.status === "running" && batchState.currentTitle
                  ? batchState.currentTitle
                  : batchState.status === "paused"
                    ? `Paused${batchState.currentTitle ? ` • ${batchState.currentTitle}` : ""}`
                    : batchState.status === "cancelled"
                      ? "Stopped — progress saved"
                      : `Complete (${
                          [
                            stats.skipped > 0 ? `${stats.skipped} non-recipe skipped` : null,
                            stats.failed > 0 ? `${stats.failed} failed` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "all saved"
                        })`}
              </p>
            </div>
            {!queueActive && (
              <button
                type="button"
                aria-label="Dismiss sync bar"
                onClick={() => setBatchState(null)}
                className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <Progress value={stats.pct} className="mt-2.5 h-1.5" />

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {queueActive && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant={batchState.status === "paused" ? "default" : "outline"}
                  onClick={handlePauseResume}
                  className="h-7 rounded-full px-2.5 text-xs"
                >
                  {batchState.status === "paused" ? (
                    <>
                      <Play className="size-3" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="size-3" />
                      Pause
                    </>
                  )}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleCancelQueue}
                  className="h-7 rounded-full px-2.5 text-xs text-destructive hover:text-destructive"
                >
                  Cancel
                </Button>
              </>
            )}

            {!queueActive && stats.failed > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void handleRetryFailed()}
                className="h-7 rounded-full border-destructive/30 px-2.5 text-xs text-destructive hover:bg-destructive/10"
              >
                <RotateCcw className="size-3" />
                Retry Failed ({stats.failed})
              </Button>
            )}

            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setTab(batchState.sourceType);
                setOpen(true);
              }}
              className="ml-auto h-7 rounded-full px-2.5 text-xs"
            >
              Details
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
