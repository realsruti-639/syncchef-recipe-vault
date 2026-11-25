import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RefreshCw } from "lucide-react";
import { useOnlineOfflineState } from "@/lib/offline-store";
import { flushOfflineQueue } from "@/lib/offline-sync";
import { cn } from "@/lib/utils";

export function OfflineStatusBadge({ className }: { className?: string | undefined }) {
  const qc = useQueryClient();
  const { isOnline, pendingCount, isSyncing } = useOnlineOfflineState();

  if (isOnline && pendingCount > 0 && !isSyncing) {
    return (
      <button
        type="button"
        onClick={() => void flushOfflineQueue(qc)}
        title="Click to sync queued offline changes now"
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-primary/35 bg-terracotta-soft/75 px-3 text-xs font-semibold text-primary transition hover:bg-primary hover:text-primary-foreground whitespace-nowrap",
          className,
        )}
      >
        <RefreshCw className="size-3.5 shrink-0" />
        <span className="tabular-nums">Sync {pendingCount} Queued</span>
      </button>
    );
  }

  if (isSyncing) {
    return (
      <div
        role="status"
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-primary/30 bg-terracotta-soft/60 px-3 text-xs font-medium text-primary whitespace-nowrap",
          className,
        )}
      >
        <Loader2 className="size-3.5 shrink-0 animate-spin" />
        <span>Syncing changes…</span>
      </div>
    );
  }

  if (!isOnline) {
    return (
      <div
        role="status"
        title="Your vault, ingredients, steps, and edits remain available offline."
        className={cn(
          "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/45 bg-amber-500/15 px-3 text-xs font-semibold text-amber-900 dark:text-amber-200 whitespace-nowrap",
          className,
        )}
      >
        <span className="size-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true" />
        <span>Offline Mode — Vault Ready</span>
        {pendingCount > 0 && (
          <span className="ml-0.5 rounded-full bg-amber-600/20 px-1.5 py-0.5 text-[10px] font-bold tabular-nums">
            {pendingCount} queued
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      title="Connected — vault synced and offline cache active"
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-card px-2.5 text-xs font-medium text-foreground whitespace-nowrap",
        className,
      )}
    >
      <span className="size-2 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
      <span>Online</span>
    </div>
  );
}
