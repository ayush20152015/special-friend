import type { User } from "@prisma/client";
import { assembleContext, type ContextDeps } from "../chat/context.js";
import { cleanReply, recentTurns } from "../chat/prompt.js";
import { characterProfile } from "../character/profile.js";
import type { LlmMessage, LlmProvider } from "../llm/types.js";
import type { Tone } from "../relationship/mood.js";
import type { PlannedJob, ProactiveType } from "./planner.js";

/** Safe generic messages, used when context is off or the LLM fails. Never guilt or pressure. */
export const TEMPLATES: Record<ProactiveType, string[]> = {
  good_morning: [
    "Good morning sleepyhead! ☀️ Uth gaye ya abhi bhi sapne dekh rahe ho?",
    "Good morning! Chai ready hai? Aaj ka din achha jaaye ✨",
    "Rise and shine! ☕ Aaj ka plan kya hai?",
  ],
  good_night: [
    "Good night! 🌙 Aaj ka din kaisa raha? Rest well.",
    "Sone ka time ho gaya 😴 Good night, sweet dreams!",
    "Good night! Kal phir baatein karenge. Take care 🌙",
  ],
  check_in: [
    "Lunch kiya? Aaj ka din kaisa ja raha hai?",
    "Hey! Bas yaad aaya, din kaisa chal raha hai? 🙂",
    "Chai break time! ☕ Sab theek?",
  ],
};

const INSTRUCTIONS: Record<ProactiveType, string> = {
  good_morning: "Write a short good-morning message (1-2 sentences) to start their day.",
  good_night: "Write a short good-night message (1-2 sentences) to end their day.",
  check_in: "Write a short, light check-in (1-2 sentences), like asking if they've eaten or how the day is going.",
};

const TONES: Record<ProactiveType, Tone> = { good_morning: "warm", good_night: "warm", check_in: "curious" };

export function templateFor(job: PlannedJob, userId: string, rng: () => number): string {
  const list = TEMPLATES[job.type];
  return list[Math.floor(rng() * list.length)] ?? list[0]!;
}

/**
 * Generates the message text. Uses recent conversation only when the user allows it (useContext);
 * otherwise, or on any LLM failure, falls back to a safe template.
 */
export async function composeProactive(
  deps: ContextDeps & { llm: LlmProvider },
  args: { user: User; job: PlannedJob; useContext: boolean; recent: LlmMessage[]; now: Date },
): Promise<{ text: string; model: string | null; source: "llm" | "template" }> {
  const { user, job, now } = args;
  const fallback = { text: templateFor(job, user.id, deps.rng), model: null, source: "template" as const };
  try {
    const ctx = await assembleContext(deps, {
      user,
      message: "",
      gapHours: null,
      now,
      tone: { tone: TONES[job.type], reason: job.type },
      allowLoreOffer: false,
      // Memories relevant to what they talked about recently (e.g. wish luck for Friday's exam).
      retrievalQuery: args.useContext
        ? args.recent.filter((m) => m.role === "user").map((m) => m.content).join(" ").slice(-1000)
        : "",
      notes: [
        `You are starting the conversation; the user has not just written to you. ${INSTRUCTIONS[job.type]}`,
        "Do not ask them to reply, do not mention how long it has been, no guilt or pressure. At most one question.",
        args.useContext
          ? "You may refer to something from the recent conversation if it fits naturally (e.g. wish them luck for something they mentioned)."
          : "Do not refer to earlier conversations; keep it general.",
      ],
    });
    const turns = args.useContext ? recentTurns(args.recent, 8) : [];
    const messages: LlmMessage[] = [
      ...turns,
      { role: "user", content: `[App note, not a message from the user: send your ${job.type.replace("_", " ")} message to ${user.displayName} now.]` },
    ];
    const res = await deps.llm.generate({ system: ctx.system, messages: recentTurns(messages, 20), maxOutputTokens: 2048 });
    const text = cleanReply(res.text);
    if (!text || text.length > 400) return fallback;
    return { text, model: res.model, source: "llm" };
  } catch {
    return fallback;
  }
}

export const proactiveName = characterProfile.name;
