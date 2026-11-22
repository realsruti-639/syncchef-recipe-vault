import { Link } from "@tanstack/react-router";
import { Clock } from "lucide-react";
import type { Recipe } from "@/lib/recipes";
import { PlatformBadge } from "./PlatformBadge";

export function RecipeCard({ recipe }: { recipe: Recipe }) {
  const ings = recipe.recipe_ingredients.slice(0, 4);
  return (
    <Link
      to="/recipes/$id"
      params={{ id: recipe.id }}
      className="group flex flex-col overflow-hidden rounded-2xl border bg-card shadow-card transition-all duration-300 hover:-translate-y-1 hover:shadow-lift"
    >
      <div className="relative aspect-[4/3] overflow-hidden bg-muted">
        {recipe.thumbnail_url ? (
          <img src={recipe.thumbnail_url} alt={recipe.title} loading="lazy" className="size-full object-cover transition-transform duration-500 group-hover:scale-105" />
        ) : (
          <div className="grid size-full place-items-center font-display text-4xl text-muted-foreground">🍳</div>
        )}
        <PlatformBadge platform={recipe.platform} className="absolute left-3 top-3" />
        {recipe.sync_status !== "synced" && (
          <span className="absolute right-3 top-3 rounded-full bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground">Syncing…</span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium uppercase tracking-wider text-accent">{recipe.cuisine.join(" · ") || "Uncategorised"}</span>
          {recipe.prep_time_minutes != null && (
            <span className="flex items-center gap-1 text-muted-foreground"><Clock className="size-3.5" />{recipe.prep_time_minutes} min</span>
          )}
        </div>
        <h3 className="text-lg font-semibold leading-snug">{recipe.title}</h3>
        {ings.length > 0 && (
          <div className="mt-auto flex flex-wrap gap-1.5">
            {ings.map((i) => (
              <span key={i.id} className="rounded-full bg-sage-soft px-2.5 py-0.5 text-xs text-accent">{i.canonical_name}</span>
            ))}
          </div>
        )}
      </div>
    </Link>
  );
}
