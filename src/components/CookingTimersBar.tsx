import { useEffect } from "react";
import { Pause, Play, Plus, RotateCcw, Timer, X } from "lucide-react";
import { toast } from "sonner";
import { formatTimerCountdown } from "@/lib/power-features";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface CookingTimerInstance {
  id: string;
  label: string;
  initialSeconds: number;
  remainingSeconds: number;
  running: boolean;
  completedNotified?: boolean;
}

function playKitchenChime() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.16);
      gain.gain.setValueAtTime(0.08, now + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.38);
    });
  } catch {
    // ignore Web Audio restrictions
  }
}

export function CookingTimersBar({
  timers,
  setTimers,
}: {
  timers: CookingTimerInstance[];
  setTimers: React.Dispatch<React.SetStateAction<CookingTimerInstance[]>>;
}) {
  useEffect(() => {
    const hasRunning = timers.some((t) => t.running && t.remainingSeconds > 0);
    if (!hasRunning) return;

    const interval = window.setInterval(() => {
      setTimers((prev) =>
        prev.map((t) => {
          if (!t.running || t.remainingSeconds <= 0) return t;
          const nextRemaining = t.remainingSeconds - 1;
          if (nextRemaining === 0 && !t.completedNotified) {
            playKitchenChime();
            toast.success(`Timer finished: ${t.label}`);
            return {
              ...t,
              remainingSeconds: 0,
              running: false,
              completedNotified: true,
            };
          }
          return { ...t, remainingSeconds: nextRemaining };
        }),
      );
    }, 1000);

    return () => window.clearInterval(interval);
  }, [timers, setTimers]);

  if (timers.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-40 flex max-w-sm flex-col gap-2 sm:bottom-6 sm:right-6"
      aria-live="polite"
    >
      {timers.map((timer) => {
        const isDone = timer.remainingSeconds === 0;
        return (
          <div
            key={timer.id}
            className={cn(
              "flex items-center gap-3 rounded-2xl border bg-card/95 px-4 py-3 shadow-lift backdrop-blur",
              isDone && "border-primary bg-terracotta-soft/95",
            )}
          >
            <Timer className={cn("size-4 shrink-0", isDone ? "text-primary" : "text-accent")} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-muted-foreground">
                {timer.label}
              </div>
              <div className="font-mono text-xl font-semibold tracking-tight text-foreground tabular-nums">
                {isDone ? "Done!" : formatTimerCountdown(timer.remainingSeconds)}
              </div>
            </div>
            <div className="flex items-center gap-1">
              {!isDone && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 rounded-full"
                  onClick={() =>
                    setTimers((prev) =>
                      prev.map((t) => (t.id === timer.id ? { ...t, running: !t.running } : t)),
                    )
                  }
                  aria-label={timer.running ? "Pause timer" : "Resume timer"}
                >
                  {timer.running ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 rounded-full px-2 font-mono text-xs tabular-nums"
                onClick={() =>
                  setTimers((prev) =>
                    prev.map((t) =>
                      t.id === timer.id
                        ? {
                            ...t,
                            remainingSeconds: t.remainingSeconds + 60,
                            running: true,
                            completedNotified: false,
                          }
                        : t,
                    ),
                  )
                }
                title="Add 1 minute"
              >
                <Plus className="size-3" />
                1m
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 rounded-full"
                onClick={() =>
                  setTimers((prev) =>
                    prev.map((t) =>
                      t.id === timer.id
                        ? {
                            ...t,
                            remainingSeconds: t.initialSeconds,
                            running: false,
                            completedNotified: false,
                          }
                        : t,
                    ),
                  )
                }
                aria-label="Reset timer"
              >
                <RotateCcw className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 rounded-full text-muted-foreground hover:text-destructive"
                onClick={() => setTimers((prev) => prev.filter((t) => t.id !== timer.id))}
                aria-label="Dismiss timer"
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
