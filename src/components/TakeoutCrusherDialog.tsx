import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { Clock, Loader2, Sparkles, TrendingDown } from "lucide-react";
import { toast } from "sonner";
import type { TakeoutCrusherResult } from "@/lib/extractor.server";
import type { Recipe } from "@/lib/recipes";
import { beatTakeoutCravingFn } from "@/lib/sync-server-fns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const TAKEOUT_EXAMPLES = ["Chili Paneer", "Loaded Fries", "Ramen", "Brownie", "Garlic Noodles"];

export interface ActiveTakeoutBannerState {
  takeoutDish: string;
  headlineBanner: string;
  savingsHighlight: string;
  matchingIds: Set<string>;
  orderedIds: string[];
  notesById: Map<string, { whyBetterHomemade: string; readyInLabel: string }>;
}

export function TakeoutCrusherDialog({
  recipes,
  onApplyToVault,
}: {
  recipes: Recipe[];
  onApplyToVault?: ((state: ActiveTakeoutBannerState) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [takeoutQuery, setTakeoutQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TakeoutCrusherResult | null>(null);

  const recipeById = new Map(recipes.map((r) => [r.id, r]));

  async function runTakeoutCrush(queryOverride?: string) {
    const query = (queryOverride ?? takeoutQuery).trim();
    if (!query) return;
    if (recipes.length === 0) {
      toast.info("Save a few recipes in your vault first!");
      return;
    }

    setBusy(true);
    try {
      const summaries = recipes.map((r) => ({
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
        ingredients: r.recipe_ingredients.map((i) => i.canonical_name),
      }));

      const res = await beatTakeoutCravingFn({
        data: {
          takeoutQuery: query,
          recipes: summaries,
        },
      });
      setResult(res);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Could not match takeout cravings right now.",
      );
    } finally {
      setBusy(false);
    }
  }

  function applyResultToVault() {
    if (!result || !onApplyToVault) return;
    const notesById = new Map<string, { whyBetterHomemade: string; readyInLabel: string }>();
    const orderedIds: string[] = [];
    for (const m of result.matches) {
      notesById.set(m.id, {
        whyBetterHomemade: m.whyBetterHomemade,
        readyInLabel: m.readyInLabel,
      });
      orderedIds.push(m.id);
    }
    onApplyToVault({
      takeoutDish: result.takeoutDish,
      headlineBanner: result.headlineBanner,
      savingsHighlight: result.savingsHighlight,
      matchingIds: new Set(orderedIds),
      orderedIds,
      notesById,
    });
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 shrink-0 rounded-full border-primary/35 bg-terracotta-soft/65 px-3.5 text-xs font-semibold text-primary hover:bg-terracotta-soft whitespace-nowrap"
          title="Find cleaner, faster homemade versions in your vault before ordering delivery"
        >
          <span aria-hidden="true">🥡</span>
          <span className="hidden md:inline">Craving Takeout?</span>
          <span className="md:hidden">Takeout?</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-display text-2xl">
            <span aria-hidden="true">🥡</span>
            Beat the Delivery App
          </DialogTitle>
          <DialogDescription>
            Type what you&apos;re tempted to order and SyncChef will find faster, cleaner homemade
            versions already saved in your vault.
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runTakeoutCrush();
          }}
          className="space-y-3"
        >
          <div className="flex gap-2">
            <Input
              value={takeoutQuery}
              onChange={(e) => setTakeoutQuery(e.target.value)}
              placeholder='e.g. "chili paneer", "loaded fries", "ramen", "brownie"'
              className="h-10"
              autoFocus
            />
            <Button
              type="submit"
              disabled={busy || !takeoutQuery.trim()}
              className="shrink-0 rounded-full px-4"
            >
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Matching…
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />
                  Crush It
                </>
              )}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <span className="text-muted-foreground">Try:</span>
            {TAKEOUT_EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                onClick={() => {
                  setTakeoutQuery(example);
                  void runTakeoutCrush(example);
                }}
                className="rounded-full border bg-secondary/50 px-2.5 py-0.5 text-xs font-medium text-foreground transition hover:border-primary/40 hover:bg-terracotta-soft/50"
              >
                {example}
              </button>
            ))}
          </div>
        </form>

        {result && (
          <div className="mt-2 space-y-4">
            <div className="rounded-2xl border border-accent/35 bg-sage-soft/65 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-accent">
                <TrendingDown className="size-4" />
                Homemade vs. Delivery App · {result.takeoutDish}
              </div>
              <p className="mt-1 font-display text-lg font-semibold text-foreground">
                {result.headlineBanner}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">{result.savingsHighlight}</p>
            </div>

            {result.matches.length === 0 ? (
              <div className="rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
                No close homemade version of &ldquo;{result.takeoutDish}&rdquo; found in your saved
                vault yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {result.matches.map((m) => {
                  const rec = recipeById.get(m.id);
                  if (!rec) return null;
                  return (
                    <Link
                      key={m.id}
                      to="/recipes/$id"
                      params={{ id: m.id }}
                      onClick={() => setOpen(false)}
                      className="flex items-start gap-3 rounded-xl border bg-card p-3 transition hover:border-primary/45 hover:bg-terracotta-soft/30"
                    >
                      {rec.thumbnail_url ? (
                        <img
                          src={rec.thumbnail_url}
                          alt={rec.title}
                          referrerPolicy="no-referrer"
                          className="size-16 shrink-0 rounded-lg object-cover bg-muted"
                        />
                      ) : (
                        <div className="grid size-16 shrink-0 place-items-center rounded-lg bg-secondary font-display text-lg text-muted-foreground">
                          {rec.title.slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">{rec.title}</span>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-accent tabular-nums">
                            <Clock className="size-3" />
                            {rec.prep_time_minutes != null
                              ? `${rec.prep_time_minutes} min`
                              : m.readyInLabel}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-muted-foreground">
                          {m.whyBetterHomemade}
                        </p>
                      </div>
                    </Link>
                  );
                })}

                {onApplyToVault && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={applyResultToVault}
                    className="w-full rounded-full"
                  >
                    Filter Vault to These {result.matches.length} Homemade Match
                    {result.matches.length === 1 ? "" : "es"}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
