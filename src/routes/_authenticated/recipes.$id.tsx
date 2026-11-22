import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowLeft, ChefHat, Clock, ExternalLink, Gauge } from "lucide-react";
import { recipeQuery } from "@/lib/recipes";
import { PlatformBadge } from "@/components/PlatformBadge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/recipes/$id")({
  head: () => ({
    meta: [
      { title: "Recipe — SyncChef" },
      { name: "description", content: "Ingredients, steps and cooking mode for a saved recipe video." },
      { property: "og:title", content: "Recipe — SyncChef" },
      { property: "og:description", content: "Ingredients, steps and cooking mode." },
    ],
  }),
  loader: async ({ context, params }) => {
    const r = await context.queryClient.ensureQueryData(recipeQuery(params.id));
    if (!r) throw notFound();
  },
  component: RecipePage,
});

function RecipePage() {
  const { id } = Route.useParams();
  const { data } = useSuspenseQuery(recipeQuery(id));
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [cooking, setCooking] = useState(false);
  if (!data) return null;
  const steps = Array.isArray(data.instructions) ? (data.instructions as unknown[]).map(String) : [];

  const toggle = (k: string) =>
    setChecked((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  return (
    <div className="min-h-screen pb-20">
      <div className="relative h-72 overflow-hidden bg-muted sm:h-96">
        {data.thumbnail_url && <img src={data.thumbnail_url} alt={data.title} className="size-full object-cover" />}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/30 to-transparent" />
        <Link to="/vault" className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full bg-card/95 px-3 py-1.5 text-sm font-medium shadow-card">
          <ArrowLeft className="size-4" /> Vault
        </Link>
      </div>

      <main className="relative mx-auto -mt-24 max-w-4xl px-4 sm:px-6">
        <PlatformBadge platform={data.platform} />
        <h1 className="mt-3 text-4xl font-semibold sm:text-5xl">{data.title}</h1>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          {data.cuisine.map((c) => <span key={c} className="rounded-full bg-sage-soft px-3 py-1 text-accent">{c}</span>)}
          {data.dietary_tags.map((c) => <span key={c} className="rounded-full bg-terracotta-soft px-3 py-1 text-primary">{c}</span>)}
          {data.prep_time_minutes != null && <span className="flex items-center gap-1 text-muted-foreground"><Clock className="size-4" />{data.prep_time_minutes} min</span>}
          {data.difficulty && <span className="flex items-center gap-1 text-muted-foreground"><Gauge className="size-4" />{data.difficulty}</span>}
        </div>
        {data.flavor_profile && <p className="mt-3 font-display text-lg italic text-muted-foreground">{data.flavor_profile}</p>}

        <Button asChild size="lg" className="mt-6 rounded-full">
          <a href={data.source_url} target="_blank" rel="noopener noreferrer"><ExternalLink /> Watch Original Video</a>
        </Button>

        <div className="mt-10 grid gap-8 md:grid-cols-[1fr_1.5fr]">
          <section className="h-fit rounded-2xl border bg-card p-6 shadow-card">
            <div className="mb-4 flex items-baseline justify-between">
              <h2 className="text-2xl font-semibold">Ingredients</h2>
              <span className="text-xs text-muted-foreground">{checked.size}/{data.recipe_ingredients.length}</span>
            </div>
            {data.recipe_ingredients.length ? (
              <ul className="space-y-3">
                {data.recipe_ingredients.map((i) => (
                  <li key={i.id}>
                    <label className="flex cursor-pointer items-start gap-3">
                      <Checkbox checked={checked.has(i.id)} onCheckedChange={() => toggle(i.id)} className="mt-0.5" />
                      <span className={cn("text-sm transition", checked.has(i.id) && "text-muted-foreground line-through")}>{i.display_text}</span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">Ingredients will appear once this video is synced.</p>}
          </section>

          <section>
            <div className="mb-4 flex items-center justify-between gap-4">
              <h2 className="text-2xl font-semibold">Steps</h2>
              <label className="flex items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm font-medium">
                <ChefHat className="size-4 text-primary" /> Cooking Mode
                <Switch checked={cooking} onCheckedChange={setCooking} />
              </label>
            </div>
            {steps.length ? (
              <ol className={cn("space-y-4", cooking && "space-y-6")}>
                {steps.map((s, idx) => (
                  <li key={idx} className={cn("flex gap-4 rounded-2xl border bg-card p-4", cooking && "p-6")}>
                    <span className={cn("grid size-8 shrink-0 place-items-center rounded-full bg-primary font-display text-sm font-semibold text-primary-foreground", cooking && "size-12 text-xl")}>{idx + 1}</span>
                    <p className={cn("pt-1 leading-relaxed", cooking ? "text-2xl leading-snug" : "text-base")}>{s}</p>
                  </li>
                ))}
              </ol>
            ) : <p className="text-sm text-muted-foreground">Steps will appear once this video is synced.</p>}
          </section>
        </div>
      </main>
    </div>
  );
}
