import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, Download, Printer } from "lucide-react";
import { toast } from "sonner";
import type { Recipe } from "@/lib/recipes";
import { getRecipeCreatorName, getResolvedRecipeMeta } from "@/lib/companion-meta";
import { buildPrintableCookbookHtml } from "@/lib/cookbooks";
import { extractVisualDonenessCues } from "@/lib/power-features";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function PrintableCookbookPages({
  title,
  subtitle,
  recipes,
  includePhotos,
  includeNotes,
  includeMacros,
}: {
  title: string;
  subtitle?: string | undefined;
  recipes: Recipe[];
  includePhotos: boolean;
  includeNotes: boolean;
  includeMacros: boolean;
}) {
  const dateStr = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return (
    <div className="space-y-6 text-[#2a211b]">
      {recipes.length > 1 && (
        <section className="rounded-2xl border border-[#eadfd3] bg-[#fffdf9] p-8 text-center shadow-sm [break-after:page]">
          <div className="mx-auto inline-block border-b border-[#e6c6b8] pb-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-[#b9532b]">
            SyncChef Kitchen Edition
          </div>
          <h2 className="mt-4 font-display text-3xl font-bold text-[#221914] sm:text-4xl">
            {title}
          </h2>
          {subtitle && <p className="mx-auto mt-2.5 max-w-md text-sm text-[#6a5a4e]">{subtitle}</p>}
          <div className="mt-3 text-xs text-[#7e6d61] tabular-nums">
            {recipes.length} Curated Recipes · {dateStr}
          </div>

          <div className="mt-7 border-t border-dashed border-[#e2d5c7] pt-5 text-left">
            <div className="mb-3 font-display text-base font-semibold text-[#221914]">
              Table of Contents
            </div>
            <ol className="space-y-2">
              {recipes.map((r, i) => {
                const creator = getRecipeCreatorName(r);
                return (
                  <li key={r.id} className="flex items-baseline gap-2 text-xs sm:text-sm">
                    <span className="w-6 shrink-0 font-bold text-[#b9532b] tabular-nums">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <span className="font-semibold text-[#221914]">{r.title}</span>
                    <span className="flex-1 border-b border-dotted border-[#d7c7b8]" />
                    <span className="shrink-0 text-xs text-[#7e6d61] tabular-nums">
                      {creator ||
                        (r.prep_time_minutes != null ? `${r.prep_time_minutes} min` : r.platform)}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>
      )}

      {recipes.map((r, idx) => {
        const meta = getResolvedRecipeMeta(r);
        const creator = getRecipeCreatorName(r);
        const steps = Array.isArray(r.instructions) ? r.instructions.map(String) : [];
        const metaLine = [
          r.cuisine.join(" · "),
          r.prep_time_minutes != null ? `${r.prep_time_minutes} min` : null,
          r.difficulty,
          creator ? `By ${creator}` : null,
        ]
          .filter(Boolean)
          .join("  •  ");

        return (
          <article
            key={r.id}
            className="rounded-2xl border border-[#eadfd3] bg-[#fffdf9] p-6 shadow-sm sm:p-8 [break-after:page] last:[break-after:auto]"
          >
            <header>
              <div className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#4b7054]">
                Recipe {String(idx + 1).padStart(2, "0")} · {r.platform.toUpperCase()}
              </div>
              <h3 className="mt-1 font-display text-2xl font-bold leading-tight text-[#221914] sm:text-3xl">
                {r.title}
              </h3>
              {metaLine && <div className="mt-1.5 text-xs text-[#6a5a4e]">{metaLine}</div>}
              {r.flavor_profile && (
                <p className="mt-2 font-display text-sm italic text-[#5b4c42]">
                  &ldquo;{r.flavor_profile}&rdquo;
                </p>
              )}
            </header>

            {includePhotos && r.thumbnail_url && (
              <div className="mt-4 overflow-hidden rounded-xl border border-[#eadfd3]">
                <img
                  src={r.thumbnail_url}
                  alt={r.title}
                  referrerPolicy="no-referrer"
                  className="h-48 w-full object-cover sm:h-56"
                />
              </div>
            )}

            {includeMacros && meta.nutrition && (
              <div className="mt-4 flex flex-wrap items-center gap-4 rounded-xl bg-[#f6efe6] px-4 py-2.5 text-xs text-[#2a211b] tabular-nums">
                <span>
                  <strong>{meta.nutrition.calories}</strong> kcal
                </span>
                <span>
                  <strong>{meta.nutrition.protein_g}g</strong> Protein
                </span>
                <span>
                  <strong>{meta.nutrition.carbs_g}g</strong> Carbs
                </span>
                <span>
                  <strong>{meta.nutrition.fat_g}g</strong> Fat
                </span>
                <span className="ml-auto text-[#6a5a4e]">({meta.nutrition.servings} servings)</span>
              </div>
            )}

            <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_1.45fr]">
              <div>
                <h4 className="border-b border-[#eadfd3] pb-1.5 font-display text-base font-semibold text-[#221914]">
                  Ingredients
                </h4>
                <ul className="mt-2.5 space-y-1.5 text-xs sm:text-sm">
                  {r.recipe_ingredients.map((ing) => (
                    <li
                      key={ing.id}
                      className="flex items-start gap-2 border-b border-dashed border-[#f0e6da] pb-1"
                    >
                      <span className="text-[#b9532b]" aria-hidden="true">
                        ☐
                      </span>
                      <span>{ing.display_text}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div>
                <h4 className="border-b border-[#eadfd3] pb-1.5 font-display text-base font-semibold text-[#221914]">
                  Method
                </h4>
                <ol className="mt-2.5 list-decimal space-y-3 pl-5 text-xs leading-relaxed sm:text-sm">
                  {steps.map((step, sIdx) => {
                    const cues = extractVisualDonenessCues(step);
                    return (
                      <li key={sIdx} className="[break-inside:avoid]">
                        <div>{step}</div>
                        {cues.length > 0 && (
                          <div className="mt-1 inline-block rounded-full border border-[#ecd29a] bg-[#fdf3dc] px-2.5 py-0.5 text-[11px] font-semibold text-[#7b4e12]">
                            Chef&apos;s Visual Cue: {cues.join(" · ")}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </div>
            </div>

            {includeNotes && meta.journal?.notes && (
              <div className="mt-5 rounded-xl border border-[#d5e2d2] bg-[#f4f7f2] px-4 py-3 text-xs text-[#2a211b]">
                <strong>My Kitchen Notes:</strong> {meta.journal.notes}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function PrintableCookbookModal({
  open,
  onOpenChange,
  title,
  subtitle,
  recipes,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  title: string;
  subtitle?: string | undefined;
  recipes: Recipe[];
}) {
  const [includePhotos, setIncludePhotos] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeMacros, setIncludeMacros] = useState(true);

  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    document.body.classList.add("syncchef-printing");
    return () => {
      document.body.classList.remove("syncchef-printing");
    };
  }, [open]);

  function handlePrintPdf() {
    if (typeof window === "undefined") return;
    try {
      window.print();
    } catch {
      toast.info("Use Download Printable HTML if your preview frame blocks direct printing.");
    }
  }

  function handleDownloadHtml() {
    const html = buildPrintableCookbookHtml({
      title,
      subtitle,
      recipes,
      includePhotos,
      includeNotes,
      includeMacros,
    });
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    const filename = `${slug || "syncchef-cookbook"}.html`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(`Downloaded ${filename} — open it in any browser to Print / Save as PDF!`);
  }

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-display text-2xl">
              <BookOpen className="size-5 text-primary" />
              Print / Save as PDF Cookbook
            </DialogTitle>
            <DialogDescription>
              Clean editorial kitchen layout for {recipes.length}{" "}
              {recipes.length === 1 ? "recipe" : "recipes"}. Choose what to include, then print or
              save as PDF.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-secondary/40 p-3.5">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-medium">
                <Checkbox
                  checked={includePhotos}
                  onCheckedChange={(v) => setIncludePhotos(Boolean(v))}
                />
                <span>Include Photos</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 font-medium">
                <Checkbox
                  checked={includeMacros}
                  onCheckedChange={(v) => setIncludeMacros(Boolean(v))}
                />
                <span>Include Macros</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2 font-medium">
                <Checkbox
                  checked={includeNotes}
                  onCheckedChange={(v) => setIncludeNotes(Boolean(v))}
                />
                <span>Include Kitchen Notes</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleDownloadHtml}
                disabled={recipes.length === 0}
                className="rounded-full bg-card"
              >
                <Download className="size-3.5" />
                Download Printable HTML
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handlePrintPdf}
                disabled={recipes.length === 0}
                className="rounded-full"
              >
                <Printer className="size-3.5" />
                Print / Save as PDF
              </Button>
            </div>
          </div>

          <div className="rounded-2xl border bg-[#faf6f0] p-4 sm:p-6">
            {recipes.length === 0 ? (
              <p className="py-8 text-center text-sm text-[#6a5a4e]">
                Add at least one recipe to this cookbook before printing.
              </p>
            ) : (
              <PrintableCookbookPages
                title={title}
                subtitle={subtitle}
                recipes={recipes}
                includePhotos={includePhotos}
                includeNotes={includeNotes}
                includeMacros={includeMacros}
              />
            )}
          </div>
        </DialogContent>
      </Dialog>

      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div id="printable-cookbook-print-host" className="hidden">
            <PrintableCookbookPages
              title={title}
              subtitle={subtitle}
              recipes={recipes}
              includePhotos={includePhotos}
              includeNotes={includeNotes}
              includeMacros={includeMacros}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
