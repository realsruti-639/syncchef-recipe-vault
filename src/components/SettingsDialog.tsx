import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Cpu,
  HardDriveDownload,
  Loader2,
  RefreshCw,
  Settings,
  Sparkles,
  Tags,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { getResolvedRecipeMeta, normalizeSmartTags } from "@/lib/companion-meta";
import {
  cacheRecipesOffline,
  readCachedGeminiModelInfo,
  useOnlineOfflineState,
  warmOfflineThumbnailCache,
  type CachedGeminiModelInfo,
} from "@/lib/offline-store";
import { flushOfflineQueue, syncActiveGeminiModelToCache } from "@/lib/offline-sync";
import { saveRecipeTags, type Recipe } from "@/lib/recipes";
import { autoTagRecipesFn } from "@/lib/sync-server-fns";
import { PantryStaplesDialog } from "./PantryStaplesDialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const AUTO_TAG_BATCH_SIZE = 20;

export function SettingsDialog({ recipes }: { recipes: Recipe[] }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { isOnline, pendingCount, isSyncing } = useOnlineOfflineState();

  const [modelInfo, setModelInfo] = useState<CachedGeminiModelInfo | null>(() =>
    readCachedGeminiModelInfo(),
  );
  const [refreshingModel, setRefreshingModel] = useState(false);

  const [retagAll, setRetagAll] = useState(false);
  const [taggingBusy, setTaggingBusy] = useState(false);
  const [tagProgress, setTagProgress] = useState<{
    done: number;
    total: number;
    modelUsed?: string | undefined;
  } | null>(null);

  const [cachingOfflineBusy, setCachingOfflineBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setModelInfo(readCachedGeminiModelInfo());
    if (isOnline) {
      void syncActiveGeminiModelToCache().then((info) => {
        if (info) setModelInfo(info);
      });
    }
  }, [open, isOnline]);

  const untaggedRecipes = useMemo(
    () =>
      recipes.filter((r) => {
        const meta = getResolvedRecipeMeta(r);
        return !meta.aiTagged;
      }),
    [recipes],
  );

  const targetsForTagging = retagAll ? recipes : untaggedRecipes;

  async function handleRefreshModel() {
    if (!isOnline) {
      toast.info("Connect to the internet to query active Gemini models.");
      return;
    }
    setRefreshingModel(true);
    try {
      const updated = await syncActiveGeminiModelToCache({ forceRefresh: true });
      if (updated) {
        setModelInfo(updated);
        toast.success(`Active Gemini model: ${updated.activeModel}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not refresh Gemini model.");
    } finally {
      setRefreshingModel(false);
    }
  }

  async function handleAutoTagBatch() {
    if (!isOnline) {
      toast.error("Auto-tagging requires an internet connection.");
      return;
    }
    if (targetsForTagging.length === 0) {
      toast.info("All recipes already have AI smart tags! Toggle 'Re-tag all' to refresh them.");
      return;
    }

    setTaggingBusy(true);
    setTagProgress({ done: 0, total: targetsForTagging.length });
    let processed = 0;
    let updatedCount = 0;
    let lastModelUsed = modelInfo?.activeModel;

    try {
      for (let i = 0; i < targetsForTagging.length; i += AUTO_TAG_BATCH_SIZE) {
        const chunk = targetsForTagging.slice(i, i + AUTO_TAG_BATCH_SIZE);
        const res = await autoTagRecipesFn({
          data: {
            recipes: chunk.map((r) => ({
              id: r.id,
              title: r.title,
              platform: r.platform,
              cuisine: r.cuisine,
              meal_type: r.meal_type,
              prep_time_minutes: r.prep_time_minutes,
              difficulty: r.difficulty,
              equipment: r.equipment,
              dietary_tags: r.dietary_tags,
              flavor_profile: r.flavor_profile,
              ingredients: r.recipe_ingredients.map((ing) => ing.canonical_name),
            })),
          },
        });

        if (res.modelUsed) lastModelUsed = res.modelUsed;
        const chunkById = new Map(chunk.map((r) => [r.id, r]));

        for (const item of res.tagged) {
          const targetRecipe = chunkById.get(item.id);
          if (!targetRecipe) continue;
          const existingMeta = getResolvedRecipeMeta(targetRecipe);
          const mergedTags = normalizeSmartTags([...(existingMeta.tags ?? []), ...item.tags]);
          await saveRecipeTags(targetRecipe, mergedTags, { aiTagged: true });
          updatedCount++;
        }

        processed += chunk.length;
        setTagProgress({
          done: processed,
          total: targetsForTagging.length,
          ...(lastModelUsed ? { modelUsed: lastModelUsed } : {}),
        });
      }

      await qc.invalidateQueries({ queryKey: ["recipes"] });
      toast.success(
        `Smart-tagged ${updatedCount} recipes using ${lastModelUsed || "Gemini Flash"}!`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Batch auto-tagging failed.");
    } finally {
      setTaggingBusy(false);
    }
  }

  async function handleRefreshOfflineCache() {
    setCachingOfflineBusy(true);
    try {
      await cacheRecipesOffline(recipes);
      await warmOfflineThumbnailCache(recipes);
      toast.success(`Refreshed offline vault snapshot (${recipes.length} recipes & thumbnails)`);
    } catch {
      toast.error("Could not update offline snapshot.");
    } finally {
      setCachingOfflineBusy(false);
    }
  }

  const pct =
    tagProgress && tagProgress.total > 0
      ? Math.round((tagProgress.done / tagProgress.total) * 100)
      : 0;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Vault settings, smart tags & offline sync"
          title="Settings, Smart Tags & Offline Engine"
          className="shrink-0"
        >
          <Settings className="size-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">
            Vault Settings &amp; AI Engine
          </DialogTitle>
          <DialogDescription>
            Manage smart recipe tagging, offline storage, pantry staples, and self-healing Gemini
            model routing.
          </DialogDescription>
        </DialogHeader>

        <div className="mt-2 space-y-5">
          {/* 1. Smart Recipe Auto-Tagging */}
          <section className="space-y-3 rounded-2xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <Tags className="size-4 text-primary" />
                  Smart Recipe Auto-Tagging
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Automatically assign filterable cooking tags like{" "}
                  <span className="font-medium text-foreground">Quick &lt;15m</span>,{" "}
                  <span className="font-medium text-foreground">One-Pan</span>,{" "}
                  <span className="font-medium text-foreground">High-Protein</span>, and{" "}
                  <span className="font-medium text-foreground">Meal-Prep</span>.
                </p>
              </div>
              <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-[11px] font-semibold text-foreground tabular-nums">
                {untaggedRecipes.length === 0
                  ? `${recipes.length}/${recipes.length} tagged`
                  : `${untaggedRecipes.length} untagged`}
              </span>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                checked={retagAll}
                disabled={taggingBusy}
                onCheckedChange={(v) => setRetagAll(Boolean(v))}
              />
              <span>Re-analyze all {recipes.length} recipes (merges with custom tags)</span>
            </label>

            {tagProgress && (
              <div className="space-y-1.5 rounded-xl bg-secondary/40 p-3 text-xs">
                <div className="flex items-center justify-between gap-2 font-medium tabular-nums">
                  <span>
                    {taggingBusy
                      ? `Tagging ${tagProgress.done} / ${tagProgress.total} recipes…`
                      : `Finished ${tagProgress.done} / ${tagProgress.total} recipes`}
                  </span>
                  <span>{pct}%</span>
                </div>
                <Progress value={pct} className="h-1.5" />
                {tagProgress.modelUsed && (
                  <div className="text-[11px] text-muted-foreground">
                    Model:{" "}
                    <span className="font-mono text-foreground">{tagProgress.modelUsed}</span>
                  </div>
                )}
              </div>
            )}

            <Button
              type="button"
              disabled={taggingBusy || !isOnline || targetsForTagging.length === 0}
              onClick={() => void handleAutoTagBatch()}
              className="w-full rounded-full"
            >
              {taggingBusy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Auto-Tagging Recipes…
                </>
              ) : !isOnline ? (
                <>
                  <WifiOff className="size-4" />
                  Auto-Tagging Requires Internet
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />✨ Auto-Tag{" "}
                  {retagAll
                    ? `All ${recipes.length} Recipes`
                    : untaggedRecipes.length > 0
                      ? `${untaggedRecipes.length} Untagged Recipe${untaggedRecipes.length === 1 ? "" : "s"}`
                      : "All Recipes"}
                </>
              )}
            </Button>
          </section>

          {/* 2. Self-Healing Gemini Model Status */}
          <section className="space-y-3 rounded-2xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <Cpu className="size-4 text-accent" />
                  Self-Healing Gemini Model Router
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Queries <code className="font-mono text-[11px]">v1beta/models</code> dynamically
                  and caches active Flash models with instant failover on 404/503.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!isOnline || refreshingModel}
                onClick={() => void handleRefreshModel()}
                className="h-8 shrink-0 rounded-full text-xs"
              >
                <RefreshCw className={`size-3.5 ${refreshingModel ? "animate-spin" : ""}`} />
                Refresh
              </Button>
            </div>

            {modelInfo ? (
              <div className="space-y-1.5 rounded-xl bg-secondary/40 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Active Flash Model:</span>
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-foreground">
                    <CheckCircle2 className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                    {modelInfo.activeModel}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  Failover cascade:{" "}
                  <span className="font-mono text-foreground/85">
                    {modelInfo.candidates.slice(0, 4).join(" → ")}
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Active Flash model resolves automatically on your first AI request.
              </p>
            )}
          </section>

          {/* 3. Offline Vault & Queue */}
          <section className="space-y-3 rounded-2xl border bg-card p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  <HardDriveDownload className="size-4 text-primary" />
                  Offline Vault &amp; Sync Queue
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Recipes, saved edits, tags, and thumbnails are stored locally in IndexedDB for
                  100% offline kitchen browsing.
                </p>
              </div>
              <span className="shrink-0 rounded-md bg-secondary px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                {recipes.length} cached
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={cachingOfflineBusy || !isOnline}
                onClick={() => void handleRefreshOfflineCache()}
                className="rounded-full text-xs"
              >
                {cachingOfflineBusy ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    Caching…
                  </>
                ) : (
                  <>
                    <HardDriveDownload className="size-3.5" />
                    Refresh Offline Snapshot
                  </>
                )}
              </Button>

              {pendingCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  disabled={!isOnline || isSyncing}
                  onClick={() => void flushOfflineQueue(qc)}
                  className="rounded-full text-xs"
                >
                  {isSyncing ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      Syncing…
                    </>
                  ) : (
                    <>
                      <RefreshCw className="size-3.5" />
                      Sync {pendingCount} Queued Change{pendingCount === 1 ? "" : "s"}
                    </>
                  )}
                </Button>
              )}

              <PantryStaplesDialog />
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
