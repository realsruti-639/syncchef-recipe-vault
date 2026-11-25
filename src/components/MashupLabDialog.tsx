import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Clock, FlaskConical, Loader2, Shuffle, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { parseRecipeMeta } from "@/lib/companion-meta";
import type { FusionMashupResult } from "@/lib/extractor.server";
import { saveExtractedRecipe, type Platform, type Recipe } from "@/lib/recipes";
import { fuseRecipesFn } from "@/lib/sync-server-fns";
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

function toFusionSummary(r: Recipe) {
  const platform: Platform =
    r.platform === "instagram" || r.platform === "pinterest" ? r.platform : "youtube";
  const steps = Array.isArray(r.instructions) ? r.instructions.map(String) : [];
  return {
    id: r.id,
    title: r.title,
    platform,
    source_url: r.source_url,
    thumbnail_url: r.thumbnail_url,
    cuisine: r.cuisine,
    meal_type: r.meal_type,
    prep_time_minutes: r.prep_time_minutes,
    difficulty: r.difficulty,
    equipment: r.equipment,
    dietary_tags: r.dietary_tags,
    flavor_profile: r.flavor_profile,
    ingredients: r.recipe_ingredients.map((i) => i.display_text),
    instructions: steps,
  };
}

export function MashupLabDialog({ recipes }: { recipes: Recipe[] }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [recipeAId, setRecipeAId] = useState<string>("");
  const [recipeBId, setRecipeBId] = useState<string>("");
  const [fusing, setFusing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [result, setResult] = useState<FusionMashupResult | null>(null);

  const qc = useQueryClient();
  const navigate = useNavigate();

  const cookableRecipes = useMemo(
    () => recipes.filter((r) => r.recipe_ingredients.length > 0),
    [recipes],
  );

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return cookableRecipes;
    return cookableRecipes.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.cuisine.some((c) => c.toLowerCase().includes(q)) ||
        r.recipe_ingredients.some((i) => i.canonical_name.toLowerCase().includes(q)),
    );
  }, [cookableRecipes, search]);

  const recipeA = useMemo(
    () => cookableRecipes.find((r) => r.id === recipeAId) ?? cookableRecipes[0] ?? null,
    [cookableRecipes, recipeAId],
  );

  const recipeB = useMemo(() => {
    const explicit = cookableRecipes.find((r) => r.id === recipeBId);
    if (explicit && explicit.id !== recipeA?.id) return explicit;
    return cookableRecipes.find((r) => r.id !== recipeA?.id) ?? null;
  }, [cookableRecipes, recipeA?.id, recipeBId]);

  function handleSurprisePair() {
    if (cookableRecipes.length < 2) return;
    const pool = [...cookableRecipes];
    const idxA = Math.floor(Math.random() * pool.length);
    const first = pool.splice(idxA, 1)[0];
    const idxB = Math.floor(Math.random() * pool.length);
    const second = pool[idxB];
    if (first && second) {
      setRecipeAId(first.id);
      setRecipeBId(second.id);
      setResult(null);
      setSavedId(null);
    }
  }

  async function handleFuse() {
    if (!recipeA || !recipeB || recipeA.id === recipeB.id) {
      toast.info("Pick two different recipes to fuse together.");
      return;
    }
    setFusing(true);
    setResult(null);
    setSavedId(null);
    try {
      const fused = await fuseRecipesFn({
        data: {
          recipeA: toFusionSummary(recipeA),
          recipeB: toFusionSummary(recipeB),
        },
      });
      setResult(fused);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not fuse recipes.");
    } finally {
      setFusing(false);
    }
  }

  async function handleSaveToVault() {
    if (!result || saving || savedId) return;
    setSaving(true);
    try {
      const created = await saveExtractedRecipe(result.recipe);
      qc.setQueryData<Recipe[]>(["recipes"], (prev = []) => [created, ...prev]);
      void qc.invalidateQueries({ queryKey: ["recipes"] });
      setSavedId(created.id);
      toast.success(`Saved "${created.title}" to your vault!`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save fusion recipe.");
    } finally {
      setSaving(false);
    }
  }

  const parsedNut = result ? parseRecipeMeta(result.recipe.raw_text).nutrition : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setSearch("");
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0 rounded-full border-primary/35 bg-card text-foreground hover:border-primary hover:bg-terracotta-soft/60 whitespace-nowrap"
        >
          <FlaskConical className="size-3.5 text-primary" />
          🧪 Mashup Lab
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">Fusion Mashup Lab</DialogTitle>
          <DialogDescription>
            Combine any 2 saved dishes from your vault into a brand-new, kitchen-tested fusion
            recipe.
          </DialogDescription>
        </DialogHeader>

        {cookableRecipes.length < 2 ? (
          <div className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            Save at least 2 recipes with ingredients in your vault to unlock Fusion Mashup Lab.
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter recipe choices by name, cuisine, or ingredient…"
                className="h-9 flex-1 text-sm"
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleSurprisePair}
                className="shrink-0 rounded-full text-xs whitespace-nowrap"
              >
                <Shuffle className="size-3.5" />
                Surprise Pair
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="mashup-recipe-a"
                  className="text-xs font-semibold uppercase tracking-wider text-accent"
                >
                  Base Dish A
                </label>
                <select
                  id="mashup-recipe-a"
                  value={recipeA?.id ?? ""}
                  onChange={(e) => {
                    setRecipeAId(e.target.value);
                    setResult(null);
                    setSavedId(null);
                  }}
                  className="h-10 w-full rounded-lg border bg-card px-3 text-sm outline-none focus:border-primary"
                >
                  {(filteredOptions.length > 0 ? filteredOptions : cookableRecipes).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                      {r.cuisine[0] ? ` (${r.cuisine[0]})` : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="mashup-recipe-b"
                  className="text-xs font-semibold uppercase tracking-wider text-primary"
                >
                  Inspiration Dish B
                </label>
                <select
                  id="mashup-recipe-b"
                  value={recipeB?.id ?? ""}
                  onChange={(e) => {
                    setRecipeBId(e.target.value);
                    setResult(null);
                    setSavedId(null);
                  }}
                  className="h-10 w-full rounded-lg border bg-card px-3 text-sm outline-none focus:border-primary"
                >
                  {(filteredOptions.length > 0 ? filteredOptions : cookableRecipes).map((r) => (
                    <option key={r.id} value={r.id} disabled={r.id === recipeA?.id}>
                      {r.title}
                      {r.cuisine[0] ? ` (${r.cuisine[0]})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex items-center justify-end">
              <Button
                type="button"
                disabled={fusing || !recipeA || !recipeB || recipeA.id === recipeB.id}
                onClick={() => void handleFuse()}
                className="rounded-full whitespace-nowrap"
              >
                {fusing ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    Fusing Recipes…
                  </>
                ) : (
                  <>
                    <Sparkles className="size-4" />
                    Fuse Recipes
                  </>
                )}
              </Button>
            </div>

            {result && (
              <div className="space-y-4 rounded-2xl border bg-secondary/25 p-5">
                <div className="space-y-1.5 border-b pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold uppercase tracking-wider text-accent">
                      {result.recipe.cuisine.join(" · ") || "Fusion"}
                    </span>
                    <span className="inline-flex items-center gap-1 text-muted-foreground tabular-nums">
                      <Clock className="size-3.5" />
                      {result.recipe.prep_time_minutes} min · {result.recipe.difficulty}
                    </span>
                  </div>
                  <h3 className="font-display text-2xl font-semibold text-foreground">
                    {result.recipe.title}
                  </h3>
                  <p className="text-sm text-muted-foreground">{result.fusionConcept}</p>
                  {parsedNut && (
                    <div className="pt-1 text-xs font-medium text-foreground tabular-nums">
                      Est. Per Serving ({parsedNut.servings} servings): {parsedNut.calories} kcal ·{" "}
                      {parsedNut.protein_g}g Protein · {parsedNut.carbs_g}g Carbs ·{" "}
                      {parsedNut.fat_g}g Fat
                    </div>
                  )}
                </div>

                <div className="grid gap-5 sm:grid-cols-[1fr_1.3fr]">
                  <div>
                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Ingredients ({result.recipe.ingredients.length})
                    </h4>
                    <ul className="space-y-1.5 text-sm">
                      {result.recipe.ingredients.map((ing, idx) => (
                        <li key={idx} className="leading-snug text-foreground">
                          • {ing.display_text}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div>
                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Method ({result.recipe.instructions.length} steps)
                    </h4>
                    <ol className="space-y-2 text-sm">
                      {result.recipe.instructions.map((step, idx) => (
                        <li key={idx} className="flex gap-2 leading-relaxed">
                          <span className="font-semibold text-primary tabular-nums">
                            {idx + 1}.
                          </span>
                          <span>{step}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
                  {savedId ? (
                    <Button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        void navigate({ to: "/recipes/$id", params: { id: savedId } });
                      }}
                      className="rounded-full bg-accent text-accent-foreground hover:bg-accent/90 whitespace-nowrap"
                    >
                      <Check className="size-4" />
                      Saved! Open Fusion Recipe →
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveToVault()}
                      className="rounded-full whitespace-nowrap"
                    >
                      {saving ? (
                        <>
                          <Loader2 className="size-4 animate-spin" />
                          Saving to Vault…
                        </>
                      ) : (
                        <>
                          <Check className="size-4" />
                          Save to Vault
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
