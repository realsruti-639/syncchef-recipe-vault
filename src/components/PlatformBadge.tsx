import { cn } from "@/lib/utils";
import { PLATFORM_LABEL } from "@/lib/recipes";

const tone: Record<string, string> = {
  instagram: "bg-instagram",
  youtube: "bg-youtube",
  pinterest: "bg-pinterest",
};

export function PlatformBadge({ platform, className }: { platform: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full bg-card/95 px-2.5 py-1 text-xs font-medium text-foreground shadow-card backdrop-blur",
        className,
      )}
    >
      <span className={cn("size-2 rounded-full", tone[platform] ?? "bg-muted-foreground")} />
      {PLATFORM_LABEL[platform] ?? platform}
    </span>
  );
}
