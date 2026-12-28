import { metrics } from "../lib/metrics.js";
import { BehaviourSignals } from "@sf/shared";
import { rulesController } from "./rules.js";

/**
 * Behaviour Controller behind one interface. The rules implementation always works; the ML model
 * (ml/scripts/serve.py) can be plugged in with BEHAVIOUR_SERVICE_URL. Any failure, timeout or output that
 * doesn't match the contract falls back to the rules, so chat never depends on the ML service.
 */
export interface BehaviourInput {
  message: string;
  /** Recent turns, oldest first, ending with the user's message. */
  context: Array<{ role: "user" | "assistant"; content: string }>;
  stage: number;
}

export interface BehaviourController {
  name: string;
  predict(input: BehaviourInput): Promise<BehaviourSignals>;
}

export const rulesBehaviour = (): BehaviourController => ({
  name: "rules",
  predict: async ({ message, stage }) => rulesController({ message, stage }),
});

/**
 * Runs a controller for the chat. If it throws or returns something off-contract (null, missing or NaN
 * fields), the rules answer instead, so a broken model never blocks a reply.
 */
export async function predictSafely(controller: BehaviourController, input: BehaviourInput): Promise<{ controller: string; signals: BehaviourSignals }> {
  let why: string;
  try {
    const parsed = BehaviourSignals.safeParse(await controller.predict(input));
    if (parsed.success) return { controller: controller.name, signals: parsed.data };
    why = `contract violation at ${parsed.error.issues[0]?.path.join(".") || "root"}`;
  } catch (err) {
    why = (err as Error)?.name ?? "Error"; // never the message: it could quote content
  }
  metrics.inc("behaviour.controller_failed");
  console.warn(`[behaviour] ${controller.name} failed (${why}); using rules`);
  const rules = rulesBehaviour();
  return { controller: rules.name, signals: await rules.predict(input) };
}

/** Limits of the ML service (ml/sf_behaviour/serve.py): non-empty text turns, the last one from the user. */
const REMOTE_MAX_TURNS = 7;
const REMOTE_MAX_CHARS = 2000;

function remoteContext(input: BehaviourInput): BehaviourInput["context"] {
  const turns = (input.context ?? [])
    .filter((t) => typeof t?.content === "string" && t.content.trim())
    .map((t) => ({ role: t.role, content: t.content.slice(-REMOTE_MAX_CHARS) })) // merged turns can be longer; the end is newest
    .slice(-REMOTE_MAX_TURNS);
  return turns.at(-1)?.role === "user" ? turns : [{ role: "user", content: input.message.slice(-REMOTE_MAX_CHARS) }];
}

const STAGE_NAMES = ["getting_to_know", "getting_to_know", "friends", "close_friends", "growing_closer"];

export function remoteBehaviour(url: string, opts: { timeoutMs?: number; fetchImpl?: typeof fetch; token?: string } = {}): BehaviourController {
  const doFetch = opts.fetchImpl ?? fetch;
  const fallback = rulesBehaviour();
  return {
    name: "remote",
    async predict(input) {
      const started = Date.now();
      try {
        const res = await doFetch(new URL("/predict", url), {
          method: "POST",
          headers: { "content-type": "application/json", ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
          body: JSON.stringify({ context: remoteContext(input), stage: STAGE_NAMES[input.stage] ?? "getting_to_know" }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 1500),
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const parsed = BehaviourSignals.safeParse(await res.json());
        if (!parsed.success) throw new Error(`contract violation at ${parsed.error.issues[0]?.path.join(".")}`);
        return parsed.data;
      } catch (err) {
        // Metadata only: never the message.
        metrics.inc("behaviour.remote_failed");
        console.warn(`[behaviour] remote failed after ${Date.now() - started}ms (${(err as Error).message}); using rules`);
        return fallback.predict(input);
      }
    },
  };
}

export function createBehaviourController(env: { BEHAVIOUR_SERVICE_URL?: string; BEHAVIOUR_TIMEOUT_MS?: number; BEHAVIOUR_SERVICE_TOKEN?: string }): BehaviourController {
  return env.BEHAVIOUR_SERVICE_URL
    ? remoteBehaviour(env.BEHAVIOUR_SERVICE_URL, { timeoutMs: env.BEHAVIOUR_TIMEOUT_MS, token: env.BEHAVIOUR_SERVICE_TOKEN })
    : rulesBehaviour();
}
