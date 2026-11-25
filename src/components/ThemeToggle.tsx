import { Moon, Sun } from "lucide-react";
import { useTheme } from "@/lib/theme";
import { Button } from "@/components/ui/button";

export function ThemeToggle() {
  const { isDark, toggleTheme } = useTheme();

  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      onClick={toggleTheme}
      aria-label={isDark ? "Switch to Light Mode" : "Switch to Warm Dark Mode"}
      title={isDark ? "Light Mode" : "Warm Dark Mode"}
      className="shrink-0 rounded-full bg-card"
    >
      {isDark ? (
        <Sun className="size-4 text-primary" />
      ) : (
        <Moon className="size-4 text-foreground" />
      )}
    </Button>
  );
}
