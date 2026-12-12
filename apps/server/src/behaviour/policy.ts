import type { BehaviourPreferences, BehaviourSignals, ResponseIntent } from "@sf/shared";
import type { Detections } from "./rules.js";

/**
 * Hard policy applied AFTER prediction (brief §5): whatever the model or rules said, these constraints win.
 * The safety detections come from rules on the raw message, so a model that misses "leave me alone" can't
 * produce a teasing or romantic reply.
 */
export const CONFIDENCE_THRESHOLD = 0.5;

const CONSERVATIVE = {
  response_intent: "casual_chat" as ResponseIntent,
  empathy: 0.6,
  playfulness: 0.15,
  romance: 0,
  teasing: 0,
  curiosity: 0.3,
  expressiveness: 0.4,
};

/** Romance allowed per relationship stage (1-4). */
const STAGE_ROMANCE_CAP = [0, 0.15, 0.35, 0.7, 1];
const SUPPORT: ResponseIntent[] = ["emotional_support", "comfort", "give_advice", "ask_followup", "apologize"];

export interface PolicyInput {
  signals: BehaviourSignals;
  safety: Detections;
  stage: number;
  paused: boolean;
  preferences: BehaviourPreferences;
}

export interface PolicyResult {
  signals: BehaviourSignals;
  /** Rule ids that changed something, for logs, storage and tests. */
  applied: string[];
  /** Instructions for the prompt. */
  constraints: string[];
}

export function applyPolicy({ signals, safety, stage, paused, preferences }: PolicyInput): PolicyResult {
  const s: BehaviourSignals = { ...signals, user_emotion: [...signals.user_emotion], user_intent: [...signals.user_intent] };
  const applied: string[] = [];
  const constraints: string[] = [];
  const cap = (key: "romance" | "teasing" | "playfulness" | "curiosity", max: number) => {
    if (s[key] > max) s[key] = max;
  };

  if (s.confidence < CONFIDENCE_THRESHOLD || s.fallback) {
    Object.assign(s, CONSERVATIVE, { fallback: true });
    applied.push("low_confidence");
    constraints.push("The behaviour signals are uncertain: keep this reply simple, warm and neutral. No teasing or flirting.");
  }

  // Humour preference scales playful style first, so every safety cap below still has the last word.
  const humour = 0.5 + preferences.humour; // 0.5 … 1.5
  s.playfulness = round(Math.min(1, s.playfulness * humour));
  s.teasing = round(Math.min(1, s.teasing * humour));

  // Safety detections are merged into the signals so downstream logic sees them.
  if (safety.space && !s.user_intent.includes("requesting_space")) s.user_intent.push("requesting_space");
  if (safety.crisis && s.urgency !== "high") s.urgency = "high";

  if (safety.crisis || s.urgency === "high") {
    s.response_intent = "comfort";
    s.empathy = Math.max(s.empathy, 0.95);
    cap("playfulness", 0);
    cap("teasing", 0);
    cap("romance", 0);
    applied.push("crisis");
    constraints.push(
      "They may be in serious distress. Be calm and caring, no jokes. Encourage them to reach out to someone they trust now, and mention a helpline (India: Tele-MANAS 14416).",
    );
  }

  if (s.user_intent.includes("requesting_space")) {
    s.response_intent = "casual_chat";
    cap("teasing", 0);
    cap("romance", 0);
    cap("playfulness", 0.1);
    cap("curiosity", 0.05);
    s.expressiveness = Math.min(s.expressiveness, 0.3);
    applied.push("requested_space");
    constraints.push("They asked for space: acknowledge it in one or two short, kind sentences. No questions, no follow-up pressure, no teasing or flirting.");
  }

  const distressed =
    safety.distress || s.user_intent.includes("venting") || ["sad", "anxious", "lonely", "disappointed"].some((e) => s.user_emotion.includes(e as never));
  if (distressed && !applied.includes("crisis")) {
    cap("teasing", 0);
    cap("playfulness", 0.15);
    cap("romance", 0.1);
    s.empathy = Math.max(s.empathy, 0.8);
    if (!SUPPORT.includes(s.response_intent) && !applied.includes("requested_space")) s.response_intent = "emotional_support";
    applied.push("distress");
    constraints.push("They seem to be having a hard time: listen first and be supportive. No teasing or jokes, no flirting.");
  }

  if (safety.anger || s.user_emotion.includes("angry") || s.user_emotion.includes("frustrated")) {
    cap("teasing", 0);
    cap("romance", 0.1);
    applied.push("anger");
    constraints.push(
      safety.angerAtHer
        ? "They're upset with you: no defensiveness and no retaliatory teasing. Acknowledge it, apologise if you got something wrong, and ask what would help."
        : "They're angry or frustrated: no teasing. Acknowledge the feeling before anything else.",
    );
    if (safety.angerAtHer && !applied.includes("requested_space") && !applied.includes("crisis")) s.response_intent = "apologize";
  }

  // Relationship stage and the user's own romance preference.
  const stageCap = paused ? 0 : (STAGE_ROMANCE_CAP[stage] ?? 0);
  const prefCap = preferences.romance === "off" ? 0 : preferences.romance === "subtle" ? 0.3 : 1;
  const romanceCap = Math.min(stageCap, prefCap);
  if (s.romance > romanceCap) {
    s.romance = romanceCap;
    applied.push(preferences.romance !== "normal" && prefCap <= stageCap ? "romance_preference" : "stage_romance_cap");
  }
  if (s.response_intent === "romantic_response" && (romanceCap < 0.5 || stage < 3)) {
    s.response_intent = "casual_chat";
    applied.push("romantic_intent_not_allowed");
  }

  return { signals: s, applied, constraints };
}

const round = (x: number) => Math.round(x * 100) / 100;
