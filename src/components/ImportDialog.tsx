import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Camera,
  CheckCircle2,
  Download,
  FileUp,
  FolderOpen,
  GitMerge,
  ImagePlus,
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
  buildOfflinePendingRecipePlaceholder,
  enqueueOfflineAction,
  isBrowserOnline,
  isNetworkError,
  upsertRecipeOfflineCache,
  useOnlineOfflineState,
} from "@/lib/offline-store";
import {
  detectPlatform,
  fetchLiveCompletedVaultUrls,
  isIncompleteOrFailedRecipe,
  mergeExtractedRecipe,
  PLATFORM_LABEL,
  saveExtractedRecipe,
  type Platform,
  type Recipe,
  type SaveRecipeInput,
} from "@/lib/recipes";
import {
  buildVaultUrlMatcher,
  clearStaleSeenUrlsState,
  extractYoutubePlaylistId,
  extractYoutubeVideoId,
  normalizeSocialUrl,
  parseImportFileContent,
  parsePastedRecipeUrls,
  resolveImportCandidateUrl,
  type BulkParseResult,
  type ParsedImportLink,
} from "@/lib/import-parsers";
import { downloadVaultBackupJson, findDuplicateRecipe } from "@/lib/power-features";
import { readAndCompressScreenshot, type QueuedScreenshotItem } from "@/lib/screenshot-utils";
import {
  useSyncQueue,
  type BatchItemStatus,
  type BatchSourceType,
} from "@/contexts/SyncQueueContext";
import { tryClientCorsInstagramFallback } from "@/lib/client-instagram-fallback";
import {
  extractRecipeFn,
  extractRecipeFromScreenshotsFn,
  fetchYoutubePlaylistFn,
} from "@/lib/sync-server-fns";
import type { PlaylistFetchResult } from "@/lib/extractor.server";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

const MAX_VISIBLE_LOG_ITEMS = 30;

const FOOD_COLLECTION_HINT_REGEX =
  /\b(food|recipe|recipes|cook|cooking|bake|baking|meal|meals|dinner|lunch|breakfast|brunch|dessert|desserts|snack|snacks|chicken|vegan|vegetarian|keto|protein|pasta|ramen|curry|indian|street|salad|drink|drinks|smoothie|paneer|healthy|craving)\b/i;

interface PendingDuplicateResolution {
  existing: Recipe;
  reason: "url" | "title";
  extracted: SaveRecipeInput;
}

function getVisibleBatchItems(items: BatchItemStatus[]): BatchItemStatus[] {
  if (items.length <= MAX_VISIBLE_LOG_ITEMS) return items;

  const processing = items.filter((i) => i.status === "processing");
  const failed = items.filter((i) => i.status === "error");
  const completed = items.filter(
    (i) => i.status === "done" || i.status === "quick_link" || i.status === "skipped",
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
  const {
    batchState,
    stats,
    queueActive,
    canResumePrevious,
    dialogOpen: open,
    setDialogOpen: setOpen,
    dialogTab: tab,
    setDialogTab: setTab,
    startBatchQueue,
    resumePreviousSync,
    pauseResumeQueue,
    cancelQueue,
    retryFailedItems,
    retryBatchQuickLinks,
    saveAllFailedAsQuickLinks,
    cancelAndClearQueue,
    dismissQueue,
  } = useSyncQueue();
  const qc = useQueryClient();
  const { isOnline } = useOnlineOfflineState();

  // Tab 1: Quick Add Link
  const [url, setUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingDuplicateResolution | null>(null);
  const pastedMultiLinks = useMemo(() => parsePastedRecipeUrls(url), [url]);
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
  const [selectedCollections, setSelectedCollections] = useState<string[]>([]);
  const [autoSkipNonRecipes, setAutoSkipNonRecipes] = useState(true);
  const skipNonRecipesRef = useRef(autoSkipNonRecipes);
  skipNonRecipesRef.current = autoSkipNonRecipes;
  const [fileParsing, setFileParsing] = useState(false);

  // Tab 4: Screenshot / Photo OCR Importer
  const screenshotInputRef = useRef<HTMLInputElement>(null);
  const [screenshotDragOver, setScreenshotDragOver] = useState(false);
  const [screenshotFiles, setScreenshotFiles] = useState<QueuedScreenshotItem[]>([]);
  const [screenshotPlatform, setScreenshotPlatform] = useState<"instagram" | "pinterest">(
    "instagram",
  );
  const [screenshotSourceUrl, setScreenshotSourceUrl] = useState("");
  const [screenshotHintTitle, setScreenshotHintTitle] = useState("");
  const [screenshotNotes, setScreenshotNotes] = useState("");
  const [screenshotCollectionTag, setScreenshotCollectionTag] = useState("");
  const [screenshotBusy, setScreenshotBusy] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);

  // Tab 3: YouTube Playlist Sync
  const [playlistUrl, setPlaylistUrl] = useState("");
  const [playlistLoading, setPlaylistLoading] = useState(false);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlistData, setPlaylistData] = useState<{
    info: PlaylistFetchResult;
    newLinks: ParsedImportLink[];
    duplicateCount: number;
  } | null>(null);

  useEffect(() => {
    clearStaleSeenUrlsState();
  }, []);

  useEffect(() => {
    if (open) {
      clearStaleSeenUrlsState();
    }
  }, [open, tab]);

  function getExistingRecipes(): Recipe[] {
    return qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
  }

  function getExistingUrls(): string[] {
    return getExistingRecipes().map((r) => r.source_url);
  }

  /**
   * Directly queries the 'recipes' database table live for COMPLETED recipes only,
   * so failed, timed-out, pending, or incomplete placeholders remain eligible for re-sync.
   */
  async function getLiveExistingUrls(): Promise<string[]> {
    clearStaleSeenUrlsState();
    return await fetchLiveCompletedVaultUrls();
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
      setScreenshotFiles([]);
      setScreenshotSourceUrl("");
      setScreenshotHintTitle("");
      setScreenshotNotes("");
      setScreenshotCollectionTag("");
      setScreenshotError(null);
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to save recipe.";
      setQuickError(msg);
      toast.error(msg);
    } finally {
      setQuickBusy(false);
    }
  }

  async function handleScreenshotFilesAdded(fileList: FileList | File[]) {
    const incoming = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
    if (incoming.length === 0) {
      toast.error("Please select valid image files (PNG, JPG, WebP).");
      return;
    }

    const remainingSlots = Math.max(0, 6 - screenshotFiles.length);
    if (remainingSlots === 0) {
      toast.info("You can attach up to 6 screenshots per recipe.");
      return;
    }

    setScreenshotError(null);
    try {
      const processed = await Promise.all(
        incoming.slice(0, remainingSlots).map((f) => readAndCompressScreenshot(f)),
      );
      setScreenshotFiles((prev) => [...prev, ...processed].slice(0, 6));
      if (incoming.length > remainingSlots) {
        toast.info("Attached up to the 6-image limit.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load selected images.");
    }
  }

  async function handleScreenshotSubmit(e: React.FormEvent) {
    e.preventDefault();
    setScreenshotError(null);
    setPendingDuplicate(null);

    if (screenshotFiles.length === 0) {
      setScreenshotError("Upload at least 1 recipe screenshot or photo first.");
      return;
    }

    setScreenshotBusy(true);
    try {
      const res = await extractRecipeFromScreenshotsFn({
        data: {
          images: screenshotFiles.map((f) => ({
            mimeType: f.mimeType,
            base64Data: f.base64Data,
          })),
          platformSource: screenshotPlatform,
          ...(screenshotSourceUrl.trim() ? { sourceUrl: screenshotSourceUrl.trim() } : {}),
          ...(screenshotHintTitle.trim() ? { hintTitle: screenshotHintTitle.trim() } : {}),
          ...(screenshotNotes.trim() ? { notes: screenshotNotes.trim() } : {}),
          ...(screenshotCollectionTag.trim()
            ? { collectionTag: screenshotCollectionTag.trim() }
            : {}),
        },
      });

      if (!res.ok) {
        setScreenshotError(res.error);
        return;
      }

      const duplicate = findDuplicateRecipe(getExistingRecipes(), {
        ...(screenshotSourceUrl.trim() ? { url: res.recipe.source_url } : {}),
        title: res.recipe.title,
      });

      if (duplicate) {
        setPendingDuplicate({
          existing: duplicate.recipe,
          reason: duplicate.reason,
          extracted: res.recipe,
        });
        return;
      }

      const saved = await saveExtractedRecipe(res.recipe);
      upsertRecipeIntoCache(saved, false);
      toast.success(`Extracted "${res.recipe.title}" from screenshot!`);
      setScreenshotFiles([]);
      setScreenshotSourceUrl("");
      setScreenshotHintTitle("");
      setScreenshotNotes("");
      setScreenshotCollectionTag("");
      setScreenshotError(null);
      setOpen(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to read recipe from screenshots.";
      setScreenshotError(msg);
      toast.error(msg);
    } finally {
      setScreenshotBusy(false);
    }
  }

  async function queueQuickUrlOffline(
    targetUrl: string,
    targetPlatform: Platform,
    rawNotes: string,
  ) {
    const tempId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const placeholder = buildOfflinePendingRecipePlaceholder({
      tempId,
      url: targetUrl,
      platform: targetPlatform,
      ...(rawNotes.trim() ? { notes: rawNotes.trim() } : {}),
    });
    await enqueueOfflineAction({
      id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      type: "extract_and_save_url",
      tempId,
      url: targetUrl,
      ...(rawNotes.trim() ? { notes: rawNotes.trim() } : {}),
    });
    await upsertRecipeOfflineCache(placeholder);
    upsertRecipeIntoCache(placeholder, false);
    toast.success("Offline Mode: Link queued — it will auto-extract when back online!");
    setUrl("");
    setNotes("");
    setQuickError(null);
    setOpen(false);
  }

  async function handleQuickSubmit(e: React.FormEvent) {
    e.preventDefault();
    setQuickError(null);
    setPendingDuplicate(null);

    if (pastedMultiLinks.length > 1) {
      if (!isBrowserOnline()) {
        setQuickError("Offline Mode: connect to the internet to queue multiple links at once.");
        return;
      }
      setQuickBusy(true);
      try {
        const res = await startBatchQueue("bulk", "Pasted Links", pastedMultiLinks, {
          skipNonRecipes: false,
        });
        if (res.started) {
          setUrl("");
          setNotes("");
          setQuickError(null);
          setParsedBulk(null);
          setFileName(null);
          setTab("bulk");
        }
      } finally {
        setQuickBusy(false);
      }
      return;
    }

    if (!platform || !resolvedQuickUrl) {
      setQuickError("Paste a valid Instagram, YouTube, or Pinterest link.");
      return;
    }

    setQuickBusy(true);
    try {
      if (!isBrowserOnline()) {
        await queueQuickUrlOffline(resolvedQuickUrl, platform, notes);
        return;
      }

      let result = await extractRecipeFn({
        data: {
          url: resolvedQuickUrl,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          allowSearchFallback: true,
        },
      });

      if (!result.ok && result.blockedOrPrivate && platform === "instagram" && !notes.trim()) {
        const clientFallback = await tryClientCorsInstagramFallback(resolvedQuickUrl);
        if (clientFallback.caption || clientFallback.title) {
          result = await extractRecipeFn({
            data: {
              url: resolvedQuickUrl,
              ...(clientFallback.caption ? { notes: clientFallback.caption } : {}),
              ...(clientFallback.title ? { hintTitle: clientFallback.title } : {}),
              ...(clientFallback.thumbnailUrl && /^https?:\/\//i.test(clientFallback.thumbnailUrl)
                ? { clientThumbnailUrl: clientFallback.thumbnailUrl }
                : {}),
              ...(clientFallback.author ? { clientAuthor: clientFallback.author } : {}),
            },
          });
        }
      }

      if (!result.ok) {
        console.error("[ImportDialog] Recipe extraction failed:", resolvedQuickUrl, result.error);
        setQuickError(result.error);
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
      if (isNetworkError(err)) {
        await queueQuickUrlOffline(resolvedQuickUrl, platform, notes);
        return;
      }
      const msg = err instanceof Error ? err.message : "Failed to extract recipe.";
      setQuickError(msg);
      toast.error(msg);
    } finally {
      setQuickBusy(false);
    }
  }

  // Queue handlers are managed globally via SyncQueueContext

  async function handleFileSelected(file: File) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith(".json") && !lower.endsWith(".html") && !lower.endsWith(".htm")) {
      toast.error("Please upload a .json or .html export file.");
      return;
    }
    setFileParsing(true);
    try {
      const content = await file.text();
      // Directly query 'recipes' database table live (ignoring localStorage cache)
      const liveUrls = await getLiveExistingUrls();
      const rawResult = parseImportFileContent(content, file.name, liveUrls);
      const uniqueLinks = rawResult.links;

      // Recompute newCount per board so dropdown/checkbox counts match exactly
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
      if (rawResult.exportKind === "instagram" && syncedBoards.length > 0) {
        const foodBoards = syncedBoards
          .filter((b) => FOOD_COLLECTION_HINT_REGEX.test(b.name))
          .map((b) => b.name);
        setSelectedCollections(
          foodBoards.length > 0 ? foodBoards : syncedBoards.map((b) => b.name),
        );
      } else {
        setSelectedCollections([]);
      }
      setParsedBulk({
        totalFound: rawResult.totalFound,
        duplicateCount: rawResult.duplicateCount,
        titleDuplicateCount: 0,
        links: uniqueLinks,
        boards: syncedBoards,
        exportKind: rawResult.exportKind,
      });
      if (
        batchState?.sourceType === "bulk" &&
        batchState.status !== "running" &&
        batchState.status !== "paused" &&
        !canResumePrevious
      ) {
        dismissQueue();
      }
    } catch (err) {
      console.error("[SyncChef] Failed to parse import file:", err);
      toast.error(
        "Failed to parse file. Please verify it is a valid Instagram or Pinterest export.",
      );
    } finally {
      setFileParsing(false);
    }
  }

  const boardFilteredBulkLinks = useMemo(() => {
    if (!parsedBulk) return [];
    if (parsedBulk.exportKind === "instagram" && parsedBulk.boards.length > 0) {
      const chosen = new Set(selectedCollections);
      return parsedBulk.links.filter((l) => l.boardName && chosen.has(l.boardName));
    }
    if (selectedBoard === "__ALL__") return parsedBulk.links;
    return parsedBulk.links.filter((l) => l.boardName === selectedBoard);
  }, [parsedBulk, selectedBoard, selectedCollections]);

  const bulkIncompleteRetryCount = useMemo(() => {
    if (boardFilteredBulkLinks.length === 0) return 0;
    const cached = qc.getQueryData<Recipe[]>(["recipes"]) ?? [];
    const incompleteUrls = cached
      .filter(
        (r) => (r.user_id !== null || r.id.startsWith("offline-")) && isIncompleteOrFailedRecipe(r),
      )
      .map((r) => r.source_url);
    if (incompleteUrls.length === 0) return 0;
    const matchesIncomplete = buildVaultUrlMatcher(incompleteUrls);
    return boardFilteredBulkLinks.filter((l) => matchesIncomplete(l.url || l.normalizedUrl)).length;
  }, [boardFilteredBulkLinks, qc]);

  async function handleStartBulkImport() {
    if (!parsedBulk || boardFilteredBulkLinks.length === 0) return;
    const label =
      parsedBulk.exportKind === "instagram" && selectedCollections.length > 0
        ? `Instagram · ${selectedCollections.slice(0, 2).join(", ")}${selectedCollections.length > 2 ? ` +${selectedCollections.length - 2}` : ""}`
        : selectedBoard !== "__ALL__"
          ? `${fileName ?? "Pinterest"} · ${selectedBoard}`
          : (fileName ?? "Saved Export File");
    await startBatchQueue("bulk", label, boardFilteredBulkLinks, {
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
      const existingUrls = await getLiveExistingUrls();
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

      setPlaylistData({
        info,
        newLinks: urlFiltered,
        duplicateCount: info.videos.length - urlFiltered.length,
      });
      if (
        batchState?.sourceType === "playlist" &&
        batchState.status !== "running" &&
        batchState.status !== "paused" &&
        !canResumePrevious
      ) {
        dismissQueue();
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
    await startBatchQueue("playlist", playlistData.info.playlistTitle, playlistData.newLinks);
  }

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
        {batchState.skippedAlreadyInVault > 0 && (
          <div className="rounded-lg border border-accent/30 bg-sage-soft/50 px-2.5 py-1.5 text-xs font-medium text-accent tabular-nums">
            Skipped {batchState.skippedAlreadyInVault.toLocaleString()} already in vault — Starting
            straight at {stats.total.toLocaleString()} brand-new link
            {stats.total === 1 ? "" : "s"}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold text-foreground tabular-nums">
              {stats.extracted.toLocaleString()} / {stats.total.toLocaleString()} saved to vault
            </div>
            <div className="mt-0.5 max-w-sm truncate text-xs text-muted-foreground">
              {isRunning && batchState.currentTitle
                ? stats.processing > 1
                  ? `Extracting ${stats.processing} URLs in batch · ${batchState.currentTitle}`
                  : `Extracting: ${batchState.currentTitle}`
                : isPaused
                  ? `Paused${batchState.currentTitle ? ` • ${batchState.currentTitle}` : ""}`
                  : batchState.status === "cancelled"
                    ? "Sync paused/stopped (progress saved in browser)"
                    : "Sync finished"}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            {stats.quickLink > 0 && (
              <span className="rounded-md bg-amber-500/15 px-2 py-0.5 font-medium text-amber-800 dark:text-amber-200">
                {stats.quickLink} quick link{stats.quickLink === 1 ? "" : "s"}
              </span>
            )}
            {stats.skipped > 0 && (
              <span className="rounded-md bg-muted px-2 py-0.5 font-medium text-muted-foreground">
                {stats.skipped} skipped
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
                onClick={pauseResumeQueue}
                className="rounded-full"
              >
                {isPaused ? (
                  <>
                    <Play className="size-3.5" />
                    {batchState.restoredFromStorage ? "Resume Previous Sync" : "Resume"}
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
                onClick={cancelQueue}
                className="rounded-full text-destructive hover:text-destructive"
              >
                <Square className="size-3.5" />
                Stop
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

          {!isActive && canResumePrevious && (
            <Button
              type="button"
              size="sm"
              onClick={() => void resumePreviousSync()}
              className="rounded-full"
            >
              <Play className="size-3.5" />
              Resume Previous Sync ({stats.pending.toLocaleString()} left)
            </Button>
          )}

          {!isRunning && stats.failed > 0 && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void retryFailedItems()}
                className="rounded-full border-destructive/30 text-destructive hover:bg-destructive/10"
              >
                <RotateCcw className="size-3.5" />
                Retry Failed ({stats.failed})
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void saveAllFailedAsQuickLinks()}
                className="rounded-full"
              >
                Save Failed as Quick Links
              </Button>
            </>
          )}

          {!isRunning && stats.quickLink > 0 && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void retryBatchQuickLinks()}
              className="rounded-full"
            >
              <RotateCcw className="size-3.5" />
              Retry Quick Links ({stats.quickLink})
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={cancelAndClearQueue}
            className="ml-auto rounded-full text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            <X className="size-3.5" />
            Cancel / Clear Queue
          </Button>
        </div>

        <div className="space-y-1.5">
          {batchState.items.length > MAX_VISIBLE_LOG_ITEMS && (
            <p className="text-[11px] text-muted-foreground">
              Showing active, failed &amp; latest {visibleItems.length} of{" "}
              {batchState.items.length.toLocaleString()} queued items (persists across tabs &amp;
              refreshes)
            </p>
          )}
          <div className="max-h-48 space-y-1.5 overflow-y-auto">
            {visibleItems.map((item) => {
              const showFallback =
                item.status === "error" &&
                !isRunning &&
                (item.blockedOrPrivate ||
                  /instagram|pinterest|blocked|private|caption|notes/i.test(item.message ?? ""));
              return (
                <div
                  key={item.url}
                  className="space-y-1.5 rounded-lg bg-card px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{item.label}</span>
                    <span className="shrink-0 tabular-nums">
                      {item.status === "processing" && (
                        <span className="inline-flex items-center gap-1 font-medium text-primary">
                          <Loader2 className="size-3.5 animate-spin" />
                          Extracting…
                        </span>
                      )}
                      {item.status === "done" && (
                        <span className="inline-flex items-center gap-1 font-medium text-accent">
                          <CheckCircle2 className="size-3.5" />
                          Done
                        </span>
                      )}
                      {item.status === "quick_link" && (
                        <span className="inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-300">
                          Quick Link Saved
                        </span>
                      )}
                      {item.status === "skipped" && (
                        <span
                          className="inline-flex items-center gap-1 font-medium text-muted-foreground"
                          title={item.message}
                        >
                          <Ban className="size-3" />{" "}
                          {item.message === "Already in vault" ? "In vault" : "Skipped"}
                        </span>
                      )}
                      {item.status === "error" && (
                        <span
                          className="inline-flex items-center gap-1 font-medium text-destructive"
                          title={item.message}
                        >
                          Failed{item.message ? `: ${item.message.slice(0, 40)}` : ""}
                        </span>
                      )}
                      {item.status === "pending" && (
                        <span className="text-muted-foreground">Queued</span>
                      )}
                    </span>
                  </div>
                  {showFallback && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border/50 pt-1.5 text-[11px]">
                      <span className="text-muted-foreground">
                        Blocked — paste caption or upload screenshot:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setUrl(item.rawUrl ?? item.url);
                            setNotes("");
                            setQuickError(null);
                            setTab("quick");
                          }}
                          className="rounded-md border bg-secondary/60 px-2 py-0.5 font-medium text-foreground transition hover:border-primary/40 hover:text-primary"
                        >
                          Paste Caption
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setScreenshotSourceUrl(item.rawUrl ?? item.url);
                            setScreenshotHintTitle(item.label !== item.url ? item.label : "");
                            setScreenshotCollectionTag(item.boardName ?? "");
                            setScreenshotPlatform(
                              item.url.includes("pinterest") || item.url.includes("pin.it")
                                ? "pinterest"
                                : "instagram",
                            );
                            setScreenshotError(null);
                            setTab("screenshot");
                          }}
                          className="rounded-md border border-primary/35 bg-terracotta-soft/60 px-2 py-0.5 font-medium text-primary transition hover:bg-primary hover:text-primary-foreground"
                        >
                          Upload Screenshot
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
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
                ? `Syncing (${stats.processed.toLocaleString()}/${stats.total.toLocaleString()})`
                : canResumePrevious && stats
                  ? `Resume Sync (${stats.pending.toLocaleString()} left)`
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
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger
                value="quick"
                disabled={quickBusy || screenshotBusy || queueActive}
                className="gap-1 text-[11px] sm:text-xs"
              >
                <Link2 className="size-3.5 shrink-0" />
                <span className="truncate">Quick Link</span>
              </TabsTrigger>
              <TabsTrigger
                value="bulk"
                disabled={
                  quickBusy || screenshotBusy || (queueActive && batchState?.sourceType !== "bulk")
                }
                className="gap-1 text-[11px] sm:text-xs"
              >
                <FileUp className="size-3.5 shrink-0" />
                <span className="truncate">Bulk Files</span>
              </TabsTrigger>
              <TabsTrigger
                value="playlist"
                disabled={
                  quickBusy ||
                  screenshotBusy ||
                  (queueActive && batchState?.sourceType !== "playlist")
                }
                className="gap-1 text-[11px] sm:text-xs"
              >
                <ListVideo className="size-3.5 shrink-0" />
                <span className="truncate">YT Playlist</span>
              </TabsTrigger>
              <TabsTrigger
                value="screenshot"
                disabled={quickBusy || screenshotBusy || queueActive}
                className="gap-1 text-[11px] sm:text-xs"
              >
                <Camera className="size-3.5 shrink-0" />
                <span className="truncate">Screenshot</span>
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
                    <Label htmlFor="quick-url">Video or Pin URL(s)</Label>
                    <Textarea
                      id="quick-url"
                      rows={pastedMultiLinks.length > 1 ? 3 : 2}
                      required
                      value={url}
                      onChange={(e) => {
                        setUrl(e.target.value);
                        setQuickError(null);
                      }}
                      placeholder="Paste 1 link or multiple Instagram Reels / YouTube Shorts / Pinterest URLs (one per line)…"
                    />
                    {url && (
                      <p className="text-xs text-muted-foreground">
                        {pastedMultiLinks.length > 1
                          ? `Detected ${pastedMultiLinks.length} unique links — will save to Vault immediately and extract 2 URLs per batch`
                          : platform
                            ? `Detected platform: ${PLATFORM_LABEL[platform]}`
                            : "Paste one or more Instagram Reel, YouTube Short/video, or Pinterest Pin links"}
                      </p>
                    )}
                    {pastedMultiLinks.length <= 1 && instantUrlDuplicate && (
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

                  {pastedMultiLinks.length <= 1 && (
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
                  )}

                  {quickError && (
                    <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 size-4 shrink-0" />
                      <span>{quickError}</span>
                    </div>
                  )}

                  {!isOnline && (
                    <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                      Offline Mode active: Save any recipe link now to queue it locally — SyncChef
                      will automatically extract ingredients, tags &amp; steps once reconnected.
                    </div>
                  )}

                  <Button type="submit" disabled={quickBusy} className="w-full rounded-full">
                    {quickBusy ? (
                      <>
                        <Loader2 className="animate-spin" />
                        {pastedMultiLinks.length > 1
                          ? "Queueing links in Vault…"
                          : isOnline
                            ? "Extracting recipe with Gemini AI…"
                            : "Queueing offline…"}
                      </>
                    ) : pastedMultiLinks.length > 1 ? (
                      <>
                        <Sparkles />
                        Queue &amp; Extract {pastedMultiLinks.length} Links (1 URL at a time)
                      </>
                    ) : !isOnline ? (
                      <>
                        <Plus />
                        Queue Link Offline (Auto-Syncs Later)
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
              {batchState?.sourceType === "bulk" && !parsedBulk && renderQueueProgressPanel("bulk")}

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

              {fileParsing && (
                <div className="flex items-center justify-center gap-2.5 rounded-2xl border bg-secondary/30 p-4 text-xs font-medium text-muted-foreground animate-pulse">
                  <Loader2 className="size-4 animate-spin text-primary" />
                  <span>Checking live database table &amp; scanning collection links...</span>
                </div>
              )}

              {parsedBulk && (
                <div className="space-y-3 rounded-2xl border bg-card p-4">
                  <div className="text-sm">
                    Found <strong className="tabular-nums">{parsedBulk.totalFound}</strong>{" "}
                    supported link{parsedBulk.totalFound === 1 ? "" : "s"}{" "}
                    <span className="text-muted-foreground tabular-nums">
                      (<strong>{parsedBulk.links.length}</strong> ready to sync
                      {parsedBulk.duplicateCount > 0
                        ? `, ${parsedBulk.duplicateCount} complete in vault`
                        : ""}
                      )
                    </span>
                  </div>

                  {parsedBulk.boards.length > 0 && parsedBulk.exportKind === "instagram" ? (
                    <div className="space-y-2 rounded-xl border bg-secondary/25 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-xs font-semibold">
                          <FolderOpen className="size-3.5 text-primary" />
                          Instagram Collections ({selectedCollections.length} / 3 folders selected)
                        </span>
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            disabled={queueActive}
                            onClick={() => {
                              const first3 = parsedBulk.boards.slice(0, 3).map((b) => b.name);
                              setSelectedCollections(first3);
                              if (parsedBulk.boards.length > 3) {
                                toast.info("Selected first 3 collections (max 3 allowed at once).");
                              }
                            }}
                            className="font-medium text-primary hover:underline disabled:opacity-50"
                          >
                            Select Top 3
                          </button>
                          <span className="text-muted-foreground">·</span>
                          <button
                            type="button"
                            disabled={queueActive}
                            onClick={() => setSelectedCollections([])}
                            className="font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Select up to 3 collection folders at once (e.g., food, chicken, vegan
                        recipes).
                      </p>
                      <div className="grid max-h-40 gap-1.5 overflow-y-auto sm:grid-cols-2">
                        {parsedBulk.boards.map((board) => {
                          const checkedCol = selectedCollections.includes(board.name);
                          const maxReached = selectedCollections.length >= 3 && !checkedCol;
                          return (
                            <label
                              key={board.name}
                              className={cn(
                                "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition",
                                checkedCol
                                  ? "border-primary/40 bg-terracotta-soft/50 text-foreground"
                                  : maxReached
                                    ? "opacity-50 bg-secondary/20 cursor-not-allowed"
                                    : "bg-card text-muted-foreground hover:bg-secondary/40",
                              )}
                            >
                              <span className="flex min-w-0 items-center gap-2">
                                <Checkbox
                                  checked={checkedCol}
                                  disabled={queueActive || maxReached}
                                  onCheckedChange={(val) => {
                                    setSelectedCollections((prev) => {
                                      if (val) {
                                        if (prev.includes(board.name)) return prev;
                                        if (prev.length >= 3) {
                                          toast.info(
                                            "You can select up to 3 collection folders at once.",
                                          );
                                          return prev;
                                        }
                                        return [...prev, board.name];
                                      }
                                      return prev.filter((c) => c !== board.name);
                                    });
                                  }}
                                />
                                <span className="truncate font-medium">{board.name}</span>
                              </span>
                              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                                {board.newCount === board.count ? (
                                  <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                    {board.newCount} new
                                  </span>
                                ) : board.newCount === 0 ? (
                                  <span className="text-muted-foreground">
                                    All {board.count} in vault
                                  </span>
                                ) : (
                                  <span>
                                    <strong className="text-emerald-600 dark:text-emerald-400">
                                      {board.newCount} new
                                    </strong>{" "}
                                    · {board.count - board.newCount} in vault
                                  </span>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ) : parsedBulk.boards.length > 0 ? (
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
                  ) : null}

                  <div className="flex items-center justify-between gap-3 rounded-xl border bg-secondary/40 px-3 py-2.5">
                    <div className="space-y-0.5">
                      <Label htmlFor="auto-skip-non-recipes" className="text-xs font-semibold">
                        Auto-Skip Non-Recipes
                      </Label>
                      <p className="text-[11px] text-muted-foreground">
                        Automatically discard outfits, quotes, decor &amp; non-food posts instead of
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
                      {parsedBulk.exportKind === "instagram" &&
                      parsedBulk.boards.length > 0 &&
                      selectedCollections.length === 0
                        ? "Select at least one Instagram collection above to start syncing."
                        : selectedBoard !== "__ALL__"
                          ? `All links from "${selectedBoard}" are already saved in your vault.`
                          : "All links from the selected collections are already saved in your vault."}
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
                      {bulkIncompleteRetryCount > 0 ? (
                        <>
                          Sync {boardFilteredBulkLinks.length} Recipe
                          {boardFilteredBulkLinks.length === 1 ? "" : "s"} (
                          {bulkIncompleteRetryCount} incomplete{" "}
                          {bulkIncompleteRetryCount === 1 ? "retry" : "retries"})
                        </>
                      ) : (
                        <>
                          Sync {boardFilteredBulkLinks.length} New Recipe
                          {boardFilteredBulkLinks.length === 1 ? "" : "s"}
                        </>
                      )}
                      {selectedBoard !== "__ALL__" && parsedBulk.exportKind !== "instagram"
                        ? ` from "${selectedBoard}"`
                        : ""}{" "}
                      (1 URL at a time)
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
                      {playlistData.newLinks.length === 1 ? "" : "s"} (1 URL at a time)
                    </Button>
                  )}
                </div>
              )}
            </TabsContent>

            {/* TAB 4: Screenshot / Photo-to-Recipe OCR Importer */}
            <TabsContent value="screenshot" className="mt-4">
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
                <form onSubmit={handleScreenshotSubmit} className="space-y-4">
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setScreenshotDragOver(true);
                    }}
                    onDragLeave={() => setScreenshotDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setScreenshotDragOver(false);
                      if (e.dataTransfer.files?.length) {
                        void handleScreenshotFilesAdded(e.dataTransfer.files);
                      }
                    }}
                    onClick={() => screenshotInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        screenshotInputRef.current?.click();
                      }
                    }}
                    className={cn(
                      "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-5 text-center transition",
                      screenshotDragOver
                        ? "border-primary bg-terracotta-soft/50"
                        : "border-border bg-secondary/40 hover:border-primary/60",
                    )}
                  >
                    <ImagePlus className="size-8 text-primary" />
                    <div className="text-sm font-medium">
                      Drop recipe screenshots or photos here, or click to upload
                    </div>
                    <p className="max-w-sm text-xs text-muted-foreground">
                      Supports up to 6 images (Instagram carousel slides, Pinterest infographics, or
                      cookbook pages). Gemini Vision reads ingredients, steps &amp; macros directly.
                    </p>
                    <input
                      ref={screenshotInputRef}
                      type="file"
                      multiple
                      accept="image/png,image/jpeg,image/webp,image/*"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files?.length) {
                          void handleScreenshotFilesAdded(e.target.files);
                        }
                        e.target.value = "";
                      }}
                    />
                  </div>

                  {screenshotFiles.length > 0 && (
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                      {screenshotFiles.map((item) => (
                        <div
                          key={item.id}
                          className="group relative aspect-square overflow-hidden rounded-xl border bg-muted"
                        >
                          <img
                            src={item.previewUrl}
                            alt={item.fileName}
                            className="size-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setScreenshotFiles((prev) => prev.filter((f) => f.id !== item.id))
                            }
                            aria-label={`Remove ${item.fileName}`}
                            className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-background/90 text-foreground shadow-sm transition hover:bg-destructive hover:text-destructive-foreground"
                          >
                            <X className="size-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="screenshot-platform" className="text-xs font-semibold">
                        Source Platform Tag
                      </Label>
                      <Select
                        value={screenshotPlatform}
                        onValueChange={(v) =>
                          setScreenshotPlatform(v === "pinterest" ? "pinterest" : "instagram")
                        }
                      >
                        <SelectTrigger id="screenshot-platform" className="h-9 text-xs sm:text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="instagram">Instagram Carousel / Story</SelectItem>
                          <SelectItem value="pinterest">Pinterest / Infographic</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="screenshot-title" className="text-xs font-semibold">
                        Dish Hint{" "}
                        <span className="font-normal text-muted-foreground">(optional)</span>
                      </Label>
                      <Input
                        id="screenshot-title"
                        value={screenshotHintTitle}
                        onChange={(e) => setScreenshotHintTitle(e.target.value)}
                        placeholder="e.g. Crispy Chili Paneer"
                        className="h-9 text-xs sm:text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="screenshot-url" className="text-xs font-semibold">
                        Original Post URL{" "}
                        <span className="font-normal text-muted-foreground">(optional)</span>
                      </Label>
                      <Input
                        id="screenshot-url"
                        value={screenshotSourceUrl}
                        onChange={(e) => setScreenshotSourceUrl(e.target.value)}
                        placeholder="https://www.instagram.com/p/..."
                        className="h-9 text-xs sm:text-sm"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="screenshot-collection" className="text-xs font-semibold">
                        Collection / Folder Tag{" "}
                        <span className="font-normal text-muted-foreground">(optional)</span>
                      </Label>
                      <Input
                        id="screenshot-collection"
                        value={screenshotCollectionTag}
                        onChange={(e) => setScreenshotCollectionTag(e.target.value)}
                        placeholder="e.g. High Protein Meals"
                        className="h-9 text-xs sm:text-sm"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="screenshot-notes" className="text-xs font-semibold">
                      Extra Notes / Missing Caption{" "}
                      <span className="font-normal text-muted-foreground">(optional)</span>
                    </Label>
                    <Textarea
                      id="screenshot-notes"
                      rows={2}
                      value={screenshotNotes}
                      onChange={(e) => setScreenshotNotes(e.target.value)}
                      placeholder="Any context not shown in the image..."
                    />
                  </div>

                  {screenshotError && (
                    <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                      <AlertCircle className="mt-0.5 size-4 shrink-0" />
                      <span>{screenshotError}</span>
                    </div>
                  )}

                  <Button
                    type="submit"
                    disabled={screenshotBusy || screenshotFiles.length === 0}
                    className="w-full rounded-full"
                  >
                    {screenshotBusy ? (
                      <>
                        <Loader2 className="animate-spin" />
                        Reading recipe from {screenshotFiles.length}{" "}
                        {screenshotFiles.length === 1 ? "image" : "images"}…
                      </>
                    ) : (
                      <>
                        <Camera />
                        Extract Recipe from {screenshotFiles.length || ""}{" "}
                        {screenshotFiles.length === 1 ? "Screenshot" : "Screenshots"}
                      </>
                    )}
                  </Button>
                </form>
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
    </>
  );
}
