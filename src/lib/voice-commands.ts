export type CookingVoiceCommand = "next" | "back" | "read";

export function parseCookingVoiceCommand(rawTranscript: string): CookingVoiceCommand | null {
  const text = rawTranscript.toLowerCase().trim();
  if (!text) return null;

  if (
    text.includes("next step") ||
    text.includes("next") ||
    text.includes("forward") ||
    text.includes("continue")
  ) {
    return "next";
  }

  if (
    text.includes("previous step") ||
    text.includes("go back") ||
    text.includes("previous") ||
    text.includes("back")
  ) {
    return "back";
  }

  if (
    text.includes("read step") ||
    text.includes("read aloud") ||
    text.includes("repeat") ||
    text.includes("read")
  ) {
    return "read";
  }

  return null;
}
