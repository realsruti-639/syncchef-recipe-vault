import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useSuspenseQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { LogOut, Sparkles } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { matchesQuery, recipesQuery } from "@/lib/recipes";
import { Logo } from "@/components/Logo";
import { RecipeCard } from "@/components/RecipeCard";
import { ImportDialog } from "@/components/ImportDialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authenticated/vault")({
  head: () => ({
    meta: [
      { title: "Your Vault — SyncChef" },
      { name: "description", content: "All your saved recipe videos from Instagram, YouTube and Pinterest in one place." },
      { property: "og:title", content: "Your Vault — SyncChef" },
      { property: "og:description", content: "All your saved recipe videos in one place." },
    ],
  }),
  loader: ({ context }) => context.queryClient.ensureQueryData(recipesQuery),
  component: Vault,
});

const FILTERS = [
  { id: "all", label: "All" },
  { id: "instagram", label: "Instagram" },
  { id: "youtube", label: "YouTube" },
  { id: "pinterest", label: "Pinterest" },
];

function Vault() {
  const { data } = useSuspenseQuery(recipesQuery);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const list = useMemo(
    () => data.filter((r) => (filter === "all" || r.platform === filter) && matchesQuery(r, q)),
    [data, filter, q],
  );

  async function signOut() {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto max-w-7xl space-y-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <Logo />
            <label className="relative flex-1">
              <Sparkles className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-primary" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Ask your vault… “spicy noodles under 20 min” or “paneer”"
                className="h-11 w-full rounded-full border bg-card pl-11 pr-4 text-sm shadow-card outline-none transition focus:border-primary focus:ring-2 focus:ring-ring/30"
              />
            </label>
            <ImportDialog />
            <Button variant="ghost" size="icon" onClick={signOut} aria-label="Sign out"><LogOut /></Button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                onClick={() => setFilter(f.id)}
                className={cn(
                  "shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium transition",
                  filter === f.id ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <div className="mb-6 flex items-end justify-between">
          <h1 className="text-3xl font-semibold sm:text-4xl">{q ? "Results from your vault" : "Your recipe vault"}</h1>
          <span className="text-sm text-muted-foreground">{list.length} recipes</span>
        </div>
        {list.length ? (
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {list.map((r) => <RecipeCard key={r.id} recipe={r} />)}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed bg-card p-12 text-center text-muted-foreground">
            Nothing matches yet. Try another search or import a new video.
          </div>
        )}
      </main>
    </div>
  );
}
