import { useState } from "react";
import { ClipboardList, Copy, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type { MasterPrepBlueprintResult } from "@/lib/extractor.server";
import type { Recipe } from "@/lib/recipes";
import { generateMasterPrepBlueprintFn } from "@/lib/sync-server-fns";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export function MasterPrepBlueprintDialog({
  recipes,
  sourceLabel,
  emptyHint = "Add at least one recipe first to build a prep blueprint.",
  variant = "outline",
  size = "sm",
  className,
}: {
  recipes: Recipe[];
  sourceLabel: string;
  emptyHint?: string | undefined;
  variant?: "default" | "outline" | undefined;
  size?: "sm" | "default" | undefined;
  className?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blueprint, setBlueprint] = useState<MasterPrepBlueprintResult | null>(null);
  const [doneSteps, setDoneSteps] = useState<Set<string>>(new Set());

  const prepTargets = recipes.slice(0, 14);

  async function buildBlueprint() {
    if (prepTargets.length === 0) {
      setError(emptyHint);
      return;
    }
    setLoading(true);
    setError(null);
    setDoneSteps(new Set());
    try {
      const res = await generateMasterPrepBlueprintFn({
        data: {
          recipes: prepTargets.map((r) => ({
            title: r.title,
            prepTimeMinutes: r.prep_time_minutes,
            ingredients: r.recipe_ingredients.map((i) => i.display_text),
            instructions: Array.isArray(r.instructions) ? r.instructions.map(String) : [],
          })),
        },
      });
      setBlueprint(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not generate Master Prep Blueprint.";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next && !blueprint && !loading && prepTargets.length > 0) {
      void buildBlueprint();
    }
  }

  function toggleTask(key: string) {
    setDoneSteps((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleCopyBlueprint() {
    if (!blueprint) return;
    const lines: string[] = [
      blueprint.blueprintTitle,
      blueprint.timeSavedSummary,
      "",
      ...(blueprint.choppingBatch.length
        ? ["Batch Chopping:", ...blueprint.choppingBatch.map((s) => `- ${s}`), ""]
        : []),
      ...(blueprint.marinatingAndSoaking.length
        ? ["Marinating & Soaking:", ...blueprint.marinatingAndSoaking.map((s) => `- ${s}`), ""]
        : []),
      ...(blueprint.saucesAndSpiceBases.length
        ? ["Sauces & Spice Blends:", ...blueprint.saucesAndSpiceBases.map((s) => `- ${s}`), ""]
        : []),
      ...(blueprint.unifiedSequence.length
        ? [
            "Unified Prep Order:",
            ...blueprint.unifiedSequence.map(
              (s) => `${s.stepNumber}. [${s.phase}] ${s.task} (${s.recipesCovered.join(", ")})`,
            ),
          ]
        : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("Prep blueprint copied to clipboard");
    } catch {
      toast.error("Could not copy prep blueprint.");
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={variant}
          size={size}
          disabled={prepTargets.length === 0}
          title={
            prepTargets.length === 0 ? emptyHint : `Build Smart Prep Blueprint from ${sourceLabel}`
          }
          className={cn("rounded-full whitespace-nowrap", className)}
        >
          <ClipboardList className="size-3.5 text-primary" />
          📋 Smart Prep Blueprint
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Master Prep Blueprint</DialogTitle>
          <DialogDescription>
            Unified prep plan across {prepTargets.length}{" "}
            {prepTargets.length === 1 ? "recipe" : "recipes"} from your {sourceLabel}.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <Loader2 className="size-6 animate-spin text-primary" />
            <p className="text-sm font-medium text-foreground">
              Grouping overlapping chopping, marinades, and sauces across {prepTargets.length}{" "}
              recipes…
            </p>
          </div>
        ) : error ? (
          <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm">
            <p className="text-destructive">{error}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void buildBlueprint()}
              className="rounded-full"
            >
              Try Again
            </Button>
          </div>
        ) : blueprint ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-sage-soft/55 p-4">
              <div className="space-y-1">
                <h3 className="font-display text-xl font-semibold text-foreground">
                  {blueprint.blueprintTitle}
                </h3>
                <p className="text-sm text-muted-foreground">{blueprint.timeSavedSummary}</p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleCopyBlueprint()}
                  className="rounded-full bg-card text-xs whitespace-nowrap"
                >
                  <Copy className="size-3.5" />
                  Copy
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void buildBlueprint()}
                  className="rounded-full text-xs whitespace-nowrap"
                >
                  <RefreshCw className="size-3.5" />
                  Rebuild
                </Button>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              {[
                { key: "chop", heading: "Batch Chopping", items: blueprint.choppingBatch },
                {
                  key: "marinate",
                  heading: "Marinating & Soaking",
                  items: blueprint.marinatingAndSoaking,
                },
                {
                  key: "sauces",
                  heading: "Sauces & Spice Blends",
                  items: blueprint.saucesAndSpiceBases,
                },
              ].map((bucket) => (
                <section key={bucket.key} className="rounded-xl border bg-card p-3.5">
                  <div className="mb-2 flex items-baseline justify-between border-b pb-1.5">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-accent">
                      {bucket.heading}
                    </h4>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {bucket.items.length}
                    </span>
                  </div>
                  {bucket.items.length === 0 ? (
                    <p className="text-xs text-muted-foreground">None needed for these dishes.</p>
                  ) : (
                    <ul className="space-y-2">
                      {bucket.items.map((item, idx) => {
                        const taskId = `${bucket.key}-${idx}`;
                        const isDone = doneSteps.has(taskId);
                        return (
                          <li key={taskId}>
                            <label className="flex cursor-pointer items-start gap-2 text-xs leading-relaxed">
                              <Checkbox
                                checked={isDone}
                                onCheckedChange={() => toggleTask(taskId)}
                                className="mt-0.5"
                              />
                              <span className={cn(isDone && "text-muted-foreground line-through")}>
                                {item}
                              </span>
                            </label>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              ))}
            </div>

            {blueprint.unifiedSequence.length > 0 && (
              <section className="space-y-2.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Fastest Unified Prep Sequence
                </h4>
                <ol className="divide-y rounded-xl border bg-card">
                  {blueprint.unifiedSequence.map((step, idx) => {
                    const stepKey = `seq-${idx}`;
                    const isDone = doneSteps.has(stepKey);
                    return (
                      <li key={stepKey} className="p-3">
                        <label className="flex cursor-pointer items-start gap-3">
                          <Checkbox
                            checked={isDone}
                            onCheckedChange={() => toggleTask(stepKey)}
                            className="mt-1"
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-x-2 text-xs">
                              <span className="font-semibold text-primary tabular-nums">
                                Step {step.stepNumber}
                              </span>
                              <span className="text-muted-foreground">·</span>
                              <span className="font-semibold uppercase tracking-wider text-accent">
                                {step.phase}
                              </span>
                            </div>
                            <p
                              className={cn(
                                "text-sm leading-snug text-foreground",
                                isDone && "text-muted-foreground line-through",
                              )}
                            >
                              {step.task}
                            </p>
                            {step.recipesCovered.length > 0 && (
                              <p className="text-xs text-muted-foreground">
                                For: {step.recipesCovered.join(" · ")}
                              </p>
                            )}
                          </div>
                        </label>
                      </li>
                    );
                  })}
                </ol>
              </section>
            )}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
