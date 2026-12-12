import { describe, expect, it } from "vitest";
import { FallbackProvider, LlmError, type LlmProvider } from "../src/llm/index.js";

const ok = (model: string): LlmProvider => ({ name: "gemini", generate: async () => ({ text: "hi", model }) });
const limited = (calls: string[], id: string): LlmProvider => ({
  name: "gemini",
  generate: async () => {
    calls.push(id);
    throw new LlmError("rate_limited", "quota", true, "429 RESOURCE_EXHAUSTED");
  },
});
const req = { system: "s", messages: [{ role: "user" as const, content: "x" }] };

describe("FallbackProvider", () => {
  it("moves to the next model on 429 and cools the limited one down", async () => {
    const calls: string[] = [];
    let t = 0;
    const p = new FallbackProvider([limited(calls, "main"), ok("lite")], 1000, () => t);
    expect((await p.generate(req)).model).toBe("lite");
    expect((await p.generate(req)).model).toBe("lite");
    expect(calls).toEqual(["main"]);
    t = 2000;
    await p.generate(req);
    expect(calls).toEqual(["main", "main"]);
  });

  it("does not fall back on other errors, and rethrows when all are limited", async () => {
    const bad: LlmProvider = { name: "gemini", generate: async () => { throw new LlmError("provider_error", "x", true); } };
    await expect(new FallbackProvider([bad, ok("lite")]).generate(req)).rejects.toMatchObject({ kind: "provider_error" });
    const calls: string[] = [];
    await expect(new FallbackProvider([limited(calls, "a"), limited(calls, "b")]).generate(req)).rejects.toMatchObject({ kind: "rate_limited" });
  });
});
