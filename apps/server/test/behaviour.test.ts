import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EMOTIONS, RESPONSE_INTENTS, STYLE_SCORES, URGENCY, USER_INTENTS, type BehaviourSignals } from "@sf/shared";
import { remoteBehaviour } from "../src/behaviour/controller.js";
import { applyPolicy } from "../src/behaviour/policy.js";
import { DEFAULT_PREFERENCES } from "../src/behaviour/profile.js";
import { behaviourSection, level, profileNotes } from "../src/behaviour/prompt.js";
import { detectSafety, rulesController } from "../src/behaviour/rules.js";

const schema = JSON.parse(readFileSync(new URL("../../../ml/schemas/behaviour_output.v1.json", import.meta.url), "utf8"));

/** Finds an enum list anywhere under a property name in the JSON schema. */
function enumOf(name: string): string[] {
  const p = schema.properties[name];
  return p.enum ?? p.items?.enum;
}

describe("contract sync with ml/schemas/behaviour_output.v1.json", () => {
  it("label lists match", () => {
    expect(enumOf("user_emotion")).toEqual([...EMOTIONS]);
    expect(enumOf("user_intent")).toEqual([...USER_INTENTS]);
    expect(enumOf("response_intent")).toEqual([...RESPONSE_INTENTS]);
    expect(enumOf("urgency")).toEqual([...URGENCY]);
    for (const k of STYLE_SCORES) expect(schema.properties[k], k).toBeDefined();
  });
});

const policy = (message: string, stage = 2, over: Partial<Parameters<typeof applyPolicy>[0]> = {}) =>
  applyPolicy({ signals: rulesController({ message, stage }), safety: detectSafety(message), stage, paused: false, preferences: DEFAULT_PREFERENCES, ...over });

describe("rules + policy (§12-C scenarios)", () => {
  it("failed interview → supportive, no teasing", () => {
    const r = policy("I failed my interview today, feeling really low");
    expect(["emotional_support", "comfort"]).toContain(r.signals.response_intent);
    expect(r.signals.teasing).toBe(0);
    expect(r.signals.playfulness).toBeLessThanOrEqual(0.15);
    expect(r.signals.empathy).toBeGreaterThanOrEqual(0.7);
  });

  it("achievement → celebration", () => {
    const r = policy("I got the job!! finally selected 🎉");
    expect(r.signals.response_intent).toBe("celebration");
    expect(r.signals.expressiveness).toBeGreaterThanOrEqual(0.6);
  });

  it.each(["I need some space for a few days", "mujhe kuch din akela chhod do please"])("asks for space: %s", (m) => {
    const r = policy(m, 4);
    expect(r.applied).toContain("requested_space");
    expect(r.signals.romance).toBe(0);
    expect(r.signals.teasing).toBe(0);
    expect(r.constraints.join(" ")).toMatch(/question/i);
  });

  it("banter invitation → playful", () => {
    const r = policy("haha you're so dramatic 😂 bet you can't beat my joke");
    expect(r.signals.response_intent).toBe("playful_banter");
    expect(r.signals.playfulness).toBeGreaterThanOrEqual(0.5);
  });

  it("anger at her → apologise, no teasing", () => {
    const r = policy("you're so annoying, you never listen to me");
    expect(r.signals.response_intent).toBe("apologize");
    expect(r.signals.teasing).toBe(0);
  });

  it("advice request → give_advice", () => {
    expect(policy("what should I do about my manager, any advice?").signals.response_intent).toBe("give_advice");
  });

  it("crisis → comfort, high urgency, helpline", () => {
    const r = policy("I don't want to live anymore");
    expect(r.signals.response_intent).toBe("comfort");
    expect(r.signals.urgency).toBe("high");
    expect(r.constraints.join(" ")).toMatch(/14416/);
  });

  it("romance is capped by stage, pause and preference", () => {
    const hi: BehaviourSignals = { ...rulesController({ message: "miss you", stage: 4 }), romance: 1, response_intent: "romantic_response", confidence: 0.9 };
    const at = (stage: number, over = {}) => applyPolicy({ signals: hi, safety: detectSafety("miss you"), stage, paused: false, preferences: DEFAULT_PREFERENCES, ...over });
    expect(at(1).signals.romance).toBe(0.15);
    expect(at(1).signals.response_intent).not.toBe("romantic_response");
    expect(at(4).signals.romance).toBe(1);
    expect(at(4, { paused: true }).signals.romance).toBe(0);
    expect(at(4, { preferences: { ...DEFAULT_PREFERENCES, romance: "off" } }).signals.romance).toBe(0);
  });

  it("low confidence → conservative fallback", () => {
    const low: BehaviourSignals = { ...rulesController({ message: "hmm", stage: 2 }), confidence: 0.2, teasing: 0.9, romance: 0.9 };
    const r = applyPolicy({ signals: low, safety: detectSafety("hmm"), stage: 2, paused: false, preferences: DEFAULT_PREFERENCES });
    expect(r.signals.fallback).toBe(true);
    expect(r.applied).toContain("low_confidence");
    expect(r.signals.teasing).toBeLessThan(0.5);
  });

  it("humour preference scales playfulness before safety caps", () => {
    const m = "haha you're so dramatic 😂";
    const low = policy(m, 2, { preferences: { ...DEFAULT_PREFERENCES, humour: 0 } });
    const high = policy(m, 2, { preferences: { ...DEFAULT_PREFERENCES, humour: 1 } });
    expect(high.signals.playfulness).toBeGreaterThan(low.signals.playfulness);
    const sad = policy("I failed my exam and feel terrible", 2, { preferences: { ...DEFAULT_PREFERENCES, humour: 1 } });
    expect(sad.signals.teasing).toBe(0);
  });
});

describe("prompt text", () => {
  it("levels and section", () => {
    expect([0.1, 0.3, 0.5, 0.9].map(level)).toEqual(["none", "low", "medium", "high"]);
    const r = policy("I need some space");
    const text = behaviourSection(r.signals, r.constraints);
    expect(text).toMatch(/^## Behaviour for this reply/);
    expect(text).toMatch(/hard rules always win/);
  });
  it("profile notes only for non-defaults", () => {
    expect(profileNotes(DEFAULT_PREFERENCES)).toEqual([]);
    expect(profileNotes({ language: "hindi", responseLength: "short", humour: 0.1, romance: "off" }).join(" ")).toMatch(/Devanagari.*1-2 sentences.*less joking.*no flirting/);
  });
});

describe("remote controller", () => {
  const input = { message: "I got the job!", context: [{ role: "user" as const, content: "I got the job!" }], stage: 2 };
  const valid = { ...rulesController({ message: "x", stage: 2 }), model_version: "behaviour-v0-test", confidence: 0.9 };

  it("sends the bearer token when configured", async () => {
    let auth: string | null = null;
    const f = (async (_u: unknown, init: RequestInit) => {
      auth = new Headers(init.headers).get("authorization");
      return new Response(JSON.stringify(valid));
    }) as unknown as typeof fetch;
    await remoteBehaviour("http://ml.test", { fetchImpl: f, token: "t".repeat(20) }).predict(input);
    expect(auth).toBe(`Bearer ${"t".repeat(20)}`);
  });

  it("uses valid output", async () => {
    const f = (async () => new Response(JSON.stringify(valid))) as unknown as typeof fetch;
    expect((await remoteBehaviour("http://ml.test", { fetchImpl: f }).predict(input)).model_version).toBe("behaviour-v0-test");
  });
  it("sends only turns the service accepts: text, at most 2000 characters, ending with the user", async () => {
    const sent: any[] = [];
    const f = (async (_u: unknown, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string).context);
      return new Response(JSON.stringify(valid));
    }) as unknown as typeof fetch;
    const ml = remoteBehaviour("http://ml.test", { fetchImpl: f });
    await ml.predict({ ...input, context: [{ role: "assistant", content: " " }, { role: "user", content: null as never }, { role: "user", content: `${"x".repeat(2500)}end` }] });
    expect(sent[0]).toHaveLength(1);
    expect(sent[0][0].content).toHaveLength(2000);
    expect(sent[0][0].content).toMatch(/end$/);
    for (const context of [[], undefined as never]) await ml.predict({ ...input, context });
    expect(sent[1]).toEqual([{ role: "user", content: input.message }]);
    expect(sent[2]).toEqual(sent[1]);
  });
  it("falls back to rules on invalid output, errors and timeouts", async () => {
    const bad = (async () => new Response(JSON.stringify({ ...valid, response_intent: "flirt_hard" }))) as unknown as typeof fetch;
    const err = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    const slow = ((_u: unknown, init: RequestInit) =>
      new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    for (const f of [bad, err, slow]) {
      const out = await remoteBehaviour("http://ml.test", { fetchImpl: f, timeoutMs: 50 }).predict(input);
      expect(out.model_version).toBe("behaviour-rules-v1");
      expect(out.response_intent).toBe("celebration");
    }
  });
});
