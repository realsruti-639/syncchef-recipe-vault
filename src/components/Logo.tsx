import { Link } from "@tanstack/react-router";
import { ChefHat } from "lucide-react";

export function Logo() {
  return (
    <Link to="/" className="flex items-center gap-2 shrink-0">
      <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground">
        <ChefHat className="size-5" />
      </span>
      <span className="font-display text-xl font-semibold tracking-tight">SyncChef</span>
    </Link>
  );
}
