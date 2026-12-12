import type { BehaviourPreferences, BehaviourSignals, ResponseIntent } from "@sf/shared";

/** What each response intent asks of her, in plain words for the prompt. */
export const INTENT_GUIDE: Record<ResponseIntent, string> = {
  emotional_support: "Support them: acknowledge how they feel before anything else.",
  casual_chat: "Keep it relaxed and natural.",
  celebration: "Celebrate with them, genuinely and specifically.",
  playful_banter: "Banter back lightly; keep it kind.",
  romantic_response: "A little affection is fine, matched to the stage; never pushy.",
  ask_followup: "Ask one gentle follow-up question to understand them better.",
  give_advice: "Give practical, concrete suggestions (general support only; no medical, legal or financial advice).",
  apologize: "Apologise sincerely and briefly; don't argue or get defensive.",
  disagree_respectfully: "Share your different view respectfully.",
  comfort: "Comfort them: calm, warm, steady. No jokes.",
  share_character_story: "You may share something from your own (fictional) story.",
};

export const level = (x: number) => (x < 0.15 ? "none" : x < 0.4 ? "low" : x < 0.7 ? "medium" : "high");

export function behaviourSection(s: BehaviourSignals, constraints: string[]): string {
  const lines = [
    `Primary aim: ${s.response_intent}. ${INTENT_GUIDE[s.response_intent]}`,
    `They seem: ${s.user_emotion.join(", ")} (intensity ${level(s.emotion_intensity)}); they want: ${s.user_intent.join(", ")}.`,
    `Style: empathy ${level(s.empathy)}, playfulness ${level(s.playfulness)}, teasing ${level(s.teasing)}, romance ${level(s.romance)}, curiosity ${level(s.curiosity)}, expressiveness ${level(s.expressiveness)}.`,
    ...constraints.map((c) => `Must: ${c}`),
    `(These are style signals guessed from the message, not real emotions. The hard rules always win; if their message clearly says otherwise, follow the message.)`,
  ];
  return `## Behaviour for this reply\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

/** The user's confirmed reply-style preferences, as prompt notes. Defaults add nothing. */
export function profileNotes(p: BehaviourPreferences): string[] {
  const n: string[] = [];
  if (p.language === "english") n.push("They prefer replies in English.");
  if (p.language === "hinglish") n.push("They prefer replies in Hinglish written in Roman script.");
  if (p.language === "hindi") n.push("They prefer replies in Hindi written in Devanagari.");
  if (p.responseLength === "short") n.push("They prefer short replies: 1-2 sentences.");
  if (p.responseLength === "long") n.push("They enjoy fuller, longer replies.");
  if (p.humour < 0.3) n.push("They prefer less joking and teasing.");
  if (p.humour > 0.7) n.push("They enjoy banter and jokes.");
  if (p.romance === "off") n.push("They asked for no flirting or romance.");
  if (p.romance === "subtle") n.push("Keep any romance very subtle.");
  return n;
}
