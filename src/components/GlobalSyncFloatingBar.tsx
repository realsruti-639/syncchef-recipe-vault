import { useLocation, useNavigate } from "@tanstack/react-router";
import { CheckCircle2, Loader2, Pause, Play, RotateCcw, Square, X } from "lucide-react";
import { useSyncQueue } from "@/contexts/SyncQueueContext";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

export function GlobalSyncFloatingBar() {
  const {
    batchState,
    stats,
    queueActive,
    canResumePrevious,
    dialogOpen,
    pauseResumeQueue,
    resumePreviousSync,
    retryFailedItems,
    retryBatchQuickLinks,
    cancelAndClearQueue,
    openImportDetails,
  } = useSyncQueue();

  const navigate = useNavigate();
  const location = useLocation();

  if (!batchState || !stats || dialogOpen) return null;

  const isRunning = batchState.status === "running";
  const isPaused = batchState.status === "paused";

  function handleOpenDetails() {
    openImportDetails(batchState?.sourceType ?? "bulk");
    if (!location.pathname.startsWith("/vault")) {
      void navigate({ to: "/vault" });
    }
  }

  return (
    <div
      role="region"
      aria-label="Background recipe sync progress"
      className="fixed right-4 bottom-4 z-50 w-[min(24.5rem,calc(100vw-2rem))] rounded-2xl border border-border bg-card/95 p-3 shadow-lg backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-foreground">
          {isRunning && <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />}
          {isPaused && <Pause className="size-3.5 shrink-0 text-primary" />}
          {batchState.status === "completed" && (
            <CheckCircle2 className="size-3.5 shrink-0 text-accent" />
          )}
          {batchState.status === "cancelled" && (
            <Square className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate tabular-nums">
            {isRunning
              ? `Syncing ${stats.processed.toLocaleString()}/${stats.total.toLocaleString()}`
              : isPaused
                ? `Paused ${stats.processed.toLocaleString()}/${stats.total.toLocaleString()}`
                : batchState.status === "cancelled"
                  ? `Stopped ${stats.processed.toLocaleString()}/${stats.total.toLocaleString()}`
                  : `Synced ${stats.extracted.toLocaleString()}/${stats.total.toLocaleString()}`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isRunning && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={pauseResumeQueue}
              className="h-7 rounded-full px-2.5 text-[11px] font-medium whitespace-nowrap"
            >
              <Pause className="size-3" />
              Pause
            </Button>
          )}

          {!isRunning && canResumePrevious && (
            <Button
              type="button"
              size="sm"
              onClick={() => void resumePreviousSync()}
              className="h-7 rounded-full px-2.5 text-[11px] font-medium whitespace-nowrap"
            >
              <Play className="size-3" />
              {batchState.restoredFromStorage ? "Resume" : "Resume"}
            </Button>
          )}

          {!queueActive && stats.failed > 0 && !canResumePrevious && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void retryFailedItems()}
              className="h-7 rounded-full border-destructive/30 px-2.5 text-[11px] font-medium text-destructive hover:bg-destructive/10 whitespace-nowrap"
            >
              <RotateCcw className="size-3" />
              Retry ({stats.failed})
            </Button>
          )}

          {!queueActive && stats.quickLink > 0 && !canResumePrevious && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void retryBatchQuickLinks()}
              className="h-7 rounded-full px-2.5 text-[11px] font-medium whitespace-nowrap"
            >
              <RotateCcw className="size-3" />
              Retry Quick Links ({stats.quickLink})
            </Button>
          )}

          <button
            type="button"
            title="Cancel / Clear Queue"
            aria-label="Cancel / Clear Queue"
            onClick={cancelAndClearQueue}
            className="inline-flex h-7 items-center gap-1 rounded-full border border-destructive/25 bg-destructive/5 px-2 text-[11px] font-medium text-destructive transition-colors hover:bg-destructive hover:text-destructive-foreground whitespace-nowrap"
          >
            <X className="size-3" />
            <span className="hidden sm:inline">Clear</span>
          </button>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={handleOpenDetails}
            className="h-7 rounded-full px-2 text-[11px] whitespace-nowrap"
          >
            Details
          </Button>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <Progress value={stats.pct} className="h-1.5 flex-1" />
        <span className="shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums">
          {stats.pct}%
        </span>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">
          {(() => {
            const currentBoard =
              batchState.currentIndex != null
                ? batchState.items[batchState.currentIndex]?.boardName
                : undefined;
            if (isRunning && batchState.currentTitle) {
              const prefix = currentBoard ? `[${currentBoard}] ` : "";
              return stats.processing > 1
                ? `Batch (${stats.processing} URLs) · ${prefix}${batchState.currentTitle}`
                : `${prefix}${batchState.currentTitle}`;
            }
            if (canResumePrevious) {
              return `${stats.pending.toLocaleString()} left · saved in browser`;
            }
            return `${stats.extracted.toLocaleString()} saved${stats.quickLink > 0 ? ` (${stats.quickLink} quick links)` : ""}${stats.failed > 0 ? ` · ${stats.failed} failed` : ""}`;
          })()}
        </span>
        {batchState.skippedAlreadyInVault > 0 && (
          <span className="shrink-0 tabular-nums">
            {batchState.skippedAlreadyInVault.toLocaleString()} skipped
          </span>
        )}
      </div>
    </div>
  );
}
