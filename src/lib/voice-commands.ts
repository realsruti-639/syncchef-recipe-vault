export type CookingVoiceCommand = "next" | "back" | "read" | "read_ingredients" | "start_timer";

export function parseCookingVoiceCommand(rawTranscript: string): CookingVoiceCommand | null {
  const text = rawTranscript.toLowerCase().trim();
  if (!text) return null;

  if (
    text.includes("read ingredients") ||
    text.includes("list ingredients") ||
    text.includes("what ingredients") ||
    /\bingredients\b/.test(text)
  ) {
    return "read_ingredients";
  }

  if (
    text.includes("start timer") ||
    text.includes("start the timer") ||
    text.includes("start a timer") ||
    text.includes("set timer") ||
    text.includes("set the timer") ||
    text.includes("set a timer") ||
    text.includes("run timer") ||
    text.includes("begin timer")
  ) {
    return "start_timer";
  }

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
    text.includes("repeat step") ||
    text.includes("repeat") ||
    text.includes("read")
  ) {
    return "read";
  }

  return null;
}
