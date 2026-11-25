import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  ListChecks,
  Mic,
  MicOff,
  Smartphone,
  Timer,
  Volume2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { parseCookingStepSegments, scaleIngredientText } from "@/lib/power-features";
import { parseCookingVoiceCommand } from "@/lib/voice-commands";
import type { Ingredient } from "@/lib/recipes";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionInstance;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

export function HandsFreeCookingView({
  title,
  steps,
  ingredients,
  scale,
  onStartTimer,
  onExit,
}: {
  title: string;
  steps: string[];
  ingredients: Ingredient[];
  scale: number;
  onStartTimer: (stepIndex: number, labelText: string, seconds: number) => void;
  onExit: () => void;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [showIngredients, setShowIngredients] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [autoVoiceGuide, setAutoVoiceGuide] = useState(false);
  const [speechRate, setSpeechRate] = useState<number>(1);
  const [lastHeard, setLastHeard] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const voiceActiveRef = useRef(false);
  voiceActiveRef.current = voiceActive;

  const total = steps.length;
  const currentStep = steps[stepIndex] ?? "";
  const progressPct = total > 0 ? Math.round(((stepIndex + 1) / total) * 100) : 0;

  const speakUtterance = useCallback(
    (utteranceText: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        toast.info("Read-aloud speech synthesis is not supported in this browser.");
        return;
      }
      if (!utteranceText.trim()) return;
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(utteranceText);
        utterance.rate = speechRate;
        window.speechSynthesis.speak(utterance);
      } catch {
        // ignore speech synthesis restrictions
      }
    },
    [speechRate],
  );

  const speakStep = useCallback(
    (indexToRead: number) => {
      const text = steps[indexToRead];
      if (!text) return;
      speakUtterance(`Step ${indexToRead + 1}. ${text}`);
    },
    [speakUtterance, steps],
  );

  const speakIngredients = useCallback(() => {
    if (ingredients.length === 0) {
      speakUtterance("No ingredients are listed for this recipe.");
      return;
    }
    setShowIngredients(true);
    const listText = ingredients
      .map((ing) => scaleIngredientText(ing.display_text, scale))
      .join(", ");
    speakUtterance(`Ingredients for ${scale}x servings: ${listText}`);
  }, [ingredients, scale, speakUtterance]);

  const startCurrentStepTimer = useCallback(
    (targetStepIdx: number) => {
      const text = steps[targetStepIdx] ?? "";
      const { segments: stepSegments } = parseCookingStepSegments(text, ingredients, scale);
      const firstTimer = stepSegments.find((s) => s.type === "time" && s.seconds);
      if (firstTimer && firstTimer.seconds) {
        onStartTimer(targetStepIdx, firstTimer.text, firstTimer.seconds);
        speakUtterance(`Timer started for ${firstTimer.text}.`);
      } else {
        toast.info("No timer duration detected in this step.");
        speakUtterance("No timer duration found in this step.");
      }
    },
    [ingredients, onStartTimer, scale, speakUtterance, steps],
  );

  const goNext = useCallback(() => {
    setStepIndex((i) => Math.min(total - 1, i + 1));
  }, [total]);

  const goPrev = useCallback(() => {
    setStepIndex((i) => Math.max(0, i - 1));
  }, []);

  // Auto-Voice Guide: read step aloud automatically whenever active and step changes
  useEffect(() => {
    if (!autoVoiceGuide) return;
    speakStep(stepIndex);
  }, [autoVoiceGuide, speakStep, stepIndex]);

  // Screen Wake Lock API: keeps screen awake automatically while Cooking Mode is open
  useEffect(() => {
    let sentinel: WakeLockSentinelLike | null = null;
    let released = false;

    async function requestWakeLock() {
      if (
        typeof navigator === "undefined" ||
        !("wakeLock" in navigator) ||
        typeof (
          navigator as unknown as {
            wakeLock?: { request: (t: "screen") => Promise<WakeLockSentinelLike> };
          }
        ).wakeLock?.request !== "function"
      ) {
        return;
      }
      try {
        sentinel = await (
          navigator as unknown as {
            wakeLock: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
          }
        ).wakeLock.request("screen");
        if (!released) setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    }

    void requestWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === "visible" && !released) {
        void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      released = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      setWakeLockActive(false);
      if (sentinel) {
        void sentinel.release().catch(() => {});
      }
    };
  }, []);

  // Keyboard navigation
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "Escape") {
        onExit();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goNext, goPrev, onExit]);

  // Web Speech API two-way voice control ("Next step", "Previous step", "Repeat step", "Read ingredients", "Start timer")
  const stepIndexRef = useRef(stepIndex);
  stepIndexRef.current = stepIndex;
  const speakStepRef = useRef(speakStep);
  speakStepRef.current = speakStep;
  const speakIngredientsRef = useRef(speakIngredients);
  speakIngredientsRef.current = speakIngredients;
  const startTimerRef = useRef(startCurrentStepTimer);
  startTimerRef.current = startCurrentStepTimer;

  function toggleVoiceControl() {
    if (voiceActive) {
      voiceActiveRef.current = false;
      setVoiceActive(false);
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore stop errors
      }
      recognitionRef.current = null;
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!RecognitionCtor) {
      toast.info("Voice recognition requires Chrome, Edge, or Safari with SpeechRecognition.");
      return;
    }

    const rec = new RecognitionCtor();
    rec.continuous = true;
    rec.interimResults = false;
    rec.lang = "en-US";

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript?.trim();
        if (!transcript) continue;
        setLastHeard(transcript);
        const cmd = parseCookingVoiceCommand(transcript);
        if (cmd === "next") {
          setStepIndex((curr) => Math.min(total - 1, curr + 1));
        } else if (cmd === "back") {
          setStepIndex((curr) => Math.max(0, curr - 1));
        } else if (cmd === "read") {
          speakStepRef.current(stepIndexRef.current);
        } else if (cmd === "read_ingredients") {
          speakIngredientsRef.current();
        } else if (cmd === "start_timer") {
          startTimerRef.current(stepIndexRef.current);
        }
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
        toast.error("Microphone permission was denied for voice control.");
        voiceActiveRef.current = false;
        setVoiceActive(false);
      }
    };

    rec.onend = () => {
      if (voiceActiveRef.current) {
        try {
          rec.start();
        } catch {
          setVoiceActive(false);
        }
      }
    };

    try {
      rec.start();
      recognitionRef.current = rec;
      voiceActiveRef.current = true;
      setVoiceActive(true);
      toast.success(
        'Voice control active — say "Next step", "Repeat step", "Previous step", "Read ingredients", or "Start timer"',
      );
    } catch {
      toast.error("Could not start voice recognition.");
    }
  }

  useEffect(() => {
    return () => {
      voiceActiveRef.current = false;
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const { segments, cues } = parseCookingStepSegments(currentStep, ingredients, scale);

  return (
    <section
      aria-label="Hands-Free Cooking Mode"
      className="rounded-3xl border-2 border-foreground/20 bg-foreground p-5 text-background shadow-lift sm:p-8"
    >
      {/* Top Status & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-background/15 pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-background/75">
            <span className="font-semibold uppercase tracking-wider text-terracotta-soft">
              Voice-Guided Sous-Chef Mode
            </span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1">
              <Smartphone className="size-3.5" />
              {wakeLockActive ? "Screen Awake (Wake Lock)" : "Screen Focus Active"}
            </span>
          </div>
          <h2 className="mt-1 truncate font-display text-2xl font-semibold text-background sm:text-3xl">
            {title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => speakStep(stepIndex)}
            className="rounded-full whitespace-nowrap"
          >
            <Volume2 className="size-4" />
            Read Step Aloud
          </Button>
          <Button
            type="button"
            size="sm"
            variant={autoVoiceGuide ? "default" : "secondary"}
            onClick={() => {
              const next = !autoVoiceGuide;
              setAutoVoiceGuide(next);
              if (!next && typeof window !== "undefined" && "speechSynthesis" in window) {
                window.speechSynthesis.cancel();
              }
            }}
            className={cn(
              "rounded-full whitespace-nowrap",
              autoVoiceGuide && "bg-accent text-accent-foreground",
            )}
          >
            Auto-Voice Guide {autoVoiceGuide ? "On" : "Off"}
          </Button>
          <div
            className="inline-flex items-center rounded-full bg-background/15 p-0.5 text-xs"
            role="group"
            aria-label="Speech speed"
          >
            {[0.85, 1, 1.2].map((rate) => (
              <button
                key={rate}
                type="button"
                onClick={() => setSpeechRate(rate)}
                className={cn(
                  "rounded-full px-2 py-1 font-semibold tabular-nums transition whitespace-nowrap",
                  speechRate === rate
                    ? "bg-background text-foreground"
                    : "text-background/80 hover:text-background",
                )}
              >
                {rate}x
              </button>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant={voiceActive ? "default" : "secondary"}
            onClick={toggleVoiceControl}
            className={cn(
              "rounded-full whitespace-nowrap",
              voiceActive && "bg-primary text-primary-foreground",
            )}
          >
            {voiceActive ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            {voiceActive ? "Voice Control Active" : "Voice Control"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => setShowIngredients((s) => !s)}
            className="rounded-full whitespace-nowrap"
          >
            <ListChecks className="size-4" />
            Ingredients ({ingredients.length})
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={onExit}
            className="rounded-full text-background hover:bg-background/15 hover:text-background"
          >
            <X className="size-4" />
            Exit
          </Button>
        </div>
      </div>

      {voiceActive && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-background/10 px-3.5 py-2 text-xs text-background/90">
          <span>
            Voice commands active: <strong>&ldquo;Next step&rdquo;</strong>,{" "}
            <strong>&ldquo;Repeat step&rdquo;</strong>, <strong>&ldquo;Previous step&rdquo;</strong>
            , <strong>&ldquo;Read ingredients&rdquo;</strong>,{" "}
            <strong>&ldquo;Start timer&rdquo;</strong>
          </span>
          {lastHeard && (
            <span className="text-background/70">Heard: &ldquo;{lastHeard}&rdquo;</span>
          )}
        </div>
      )}

      {showIngredients && ingredients.length > 0 && (
        <div className="mt-4 rounded-2xl bg-background/10 p-4">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-background/75">
            Ingredients Reference ({scale}x)
          </div>
          <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
            {ingredients.map((ing) => (
              <li key={ing.id} className="text-background/95">
                • {scaleIngredientText(ing.display_text, scale)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Progress Bar */}
      <div className="mt-5 space-y-2">
        <div className="flex items-center justify-between text-xs font-medium text-background/80 tabular-nums">
          <span>
            Step {stepIndex + 1} of {total}
          </span>
          <span>{progressPct}% complete</span>
        </div>
        <Progress value={progressPct} className="h-2.5 bg-background/20" />
      </div>

      {/* Carousel Focus Card */}
      <div className="mt-6 min-h-[210px] rounded-2xl bg-background p-6 text-foreground sm:p-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="grid size-10 place-items-center rounded-full bg-primary font-display text-lg font-bold text-primary-foreground tabular-nums">
              {stepIndex + 1}
            </span>
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Current Step
            </span>
          </div>
          {cues.length > 0 && (
            <div className="inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-900 dark:text-amber-200">
              <Eye className="size-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
              <span>Chef&apos;s Visual Cue:</span>
              <span className="font-medium">{cues.join(" · ")}</span>
            </div>
          )}
        </div>

        <p className="text-2xl font-medium leading-snug sm:text-3xl sm:leading-snug">
          {segments.map((seg, idx) =>
            seg.type === "time" && seg.seconds ? (
              <button
                key={idx}
                type="button"
                onClick={() => onStartTimer(stepIndex, seg.text, seg.seconds!)}
                className="mx-1 inline-flex items-center gap-1.5 rounded-xl border border-primary/40 bg-terracotta-soft px-3 py-1 text-xl font-semibold text-primary transition hover:bg-primary hover:text-primary-foreground sm:text-2xl"
                title={`Start countdown timer for ${seg.text}`}
              >
                <Timer className="size-5 shrink-0" />
                <span>{seg.text}</span>
              </button>
            ) : seg.type === "measurement" ? (
              <span
                key={idx}
                className="mx-0.5 inline-block rounded-lg bg-terracotta-soft/80 px-1.5 py-0.5 font-bold text-primary"
              >
                {seg.text}
                {seg.amountHint && (
                  <span className="ml-1 font-semibold text-foreground/80">({seg.amountHint})</span>
                )}
              </span>
            ) : seg.type === "cue" ? (
              <span
                key={idx}
                className="mx-0.5 inline-flex items-baseline gap-1 rounded-lg border border-amber-500/45 bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-900 dark:text-amber-200"
                title="Chef's Visual Doneness Cue"
              >
                <Eye className="size-4 shrink-0 self-center text-amber-700 dark:text-amber-300" />
                <span>{seg.text}</span>
              </span>
            ) : (
              <span key={idx}>{seg.text}</span>
            ),
          )}
        </p>
      </div>

      {/* Large Touch Stepper */}
      <div className="mt-6 flex items-center justify-between gap-3">
        <Button
          type="button"
          size="lg"
          variant="secondary"
          disabled={stepIndex === 0}
          onClick={goPrev}
          className="h-14 flex-1 rounded-2xl text-base font-semibold"
        >
          <ChevronLeft className="size-5" />
          Previous Step
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={stepIndex >= total - 1}
          onClick={goNext}
          className="h-14 flex-1 rounded-2xl text-base font-semibold"
        >
          Next Step
          <ChevronRight className="size-5" />
        </Button>
      </div>
    </section>
  );
}
