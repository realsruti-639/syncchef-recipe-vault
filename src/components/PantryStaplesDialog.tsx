import { useMemo, useState } from "react";
import { Check, PackageCheck, Plus, RotateCcw, X } from "lucide-react";
import { toast } from "sonner";
import { PERMANENT_PANTRY_CATALOG, usePermanentPantry } from "@/lib/pantry-staples";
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
import { cn } from "@/lib/utils";

const GROUPS = ["Aromatics & Oils", "Spices & Seasonings", "Dry & Baking"] as const;

export function PantryStaplesDialog({
  compact = false,
  className,
}: {
  compact?: boolean | undefined;
  className?: string | undefined;
}) {
  const { staples, toggleStaple, addCustomStaple, setDefaults, clearAll } = usePermanentPantry();
  const [customDraft, setCustomDraft] = useState("");

  const customStaples = useMemo(() => {
    const catalogLower = new Set(PERMANENT_PANTRY_CATALOG.map((c) => c.name.toLowerCase()));
    return staples.filter((s) => !catalogLower.has(s.toLowerCase()));
  }, [staples]);

  function handleAddCustom(e: React.FormEvent) {
    e.preventDefault();
    const parts = customDraft
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    for (const part of parts) {
      addCustomStaple(part);
    }
    setCustomDraft("");
    toast.success(`Added ${parts.join(", ")} to My Pantry Staples`);
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn("shrink-0 gap-1.5 rounded-full bg-card whitespace-nowrap", className)}
          title="Manage permanent pantry staples treated as Owned across Fridge Match & Shopping List"
        >
          <PackageCheck className="size-4 text-accent" />
          <span className={compact ? "hidden lg:inline" : ""}>My Pantry Staples</span>
          <span className="text-xs font-semibold text-muted-foreground tabular-nums">
            ({staples.length})
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl">My Pantry Staples</DialogTitle>
          <DialogDescription>
            Toggle basics you always keep stocked. They are automatically treated as{" "}
            <strong className="text-foreground">Owned</strong> in Fridge Match and excluded from
            your Shopping List.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
            <span className="text-xs font-medium text-muted-foreground tabular-nums">
              {staples.length} staples marked as always stocked
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setDefaults();
                  toast.success("Restored standard pantry basics");
                }}
                className="h-8 rounded-full text-xs whitespace-nowrap"
              >
                <RotateCcw className="size-3.5" />
                Select Common Basics
              </Button>
              {staples.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    clearAll();
                    toast.info("Cleared all pantry staples");
                  }}
                  className="h-8 rounded-full text-xs text-muted-foreground whitespace-nowrap"
                >
                  Clear All
                </Button>
              )}
            </div>
          </div>

          <div className="space-y-4">
            {GROUPS.map((groupName) => {
              const options = PERMANENT_PANTRY_CATALOG.filter((item) => item.group === groupName);
              return (
                <section key={groupName} className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-accent">
                    {groupName}
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {options.map((opt) => {
                      const active = staples.some(
                        (s) => s.toLowerCase() === opt.name.toLowerCase(),
                      );
                      return (
                        <button
                          key={opt.name}
                          type="button"
                          onClick={() => toggleStaple(opt.name)}
                          aria-pressed={active}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition whitespace-nowrap",
                            active
                              ? "border-accent bg-sage-soft text-accent"
                              : "bg-secondary/45 text-muted-foreground hover:border-primary/40 hover:text-foreground",
                          )}
                        >
                          {active && <Check className="size-3" />}
                          <span>{opt.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>

          {customStaples.length > 0 && (
            <section className="space-y-2 border-t pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Your Custom Staples
              </h3>
              <div className="flex flex-wrap gap-2">
                {customStaples.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => toggleStaple(item)}
                    className="inline-flex items-center gap-1 rounded-full border border-accent bg-sage-soft px-3 py-1 text-xs font-medium text-accent transition hover:border-destructive hover:bg-destructive/10 hover:text-destructive whitespace-nowrap"
                    title={`Remove ${item}`}
                  >
                    <span>{item}</span>
                    <X className="size-3" />
                  </button>
                ))}
              </div>
            </section>
          )}

          <form onSubmit={handleAddCustom} className="flex gap-2 border-t pt-4">
            <Input
              value={customDraft}
              onChange={(e) => setCustomDraft(e.target.value)}
              placeholder="Add custom staple (e.g. sesame oil, paprika, oats)…"
              className="h-9 text-sm"
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              className="shrink-0 rounded-full whitespace-nowrap"
            >
              <Plus className="size-3.5" />
              Add Staple
            </Button>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}
