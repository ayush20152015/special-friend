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

  it("moves on after a timeout or provider error, with a short cool-down", async () => {
    for (const kind of ["timeout", "provider_error"] as const) {
      let calls = 0;
      let t = 0;
      const bad: LlmProvider = { name: "gemini", generate: async () => { calls++; throw new LlmError(kind, "x"); } };
      const p = new FallbackProvider([bad, ok("lite")], 10_000, () => t, 1000);
      expect((await p.generate(req)).model).toBe("lite");
      expect((await p.generate(req)).model).toBe("lite");
      expect(calls).toBe(1);
      t = 2000;
      await p.generate(req);
      expect(calls).toBe(2);
    }
  });

  it("does not retry a blocked prompt elsewhere, and rethrows when every model fails", async () => {
    const blocked: LlmProvider = { name: "gemini", generate: async () => { throw new LlmError("blocked", "x"); } };
    await expect(new FallbackProvider([blocked, ok("lite")]).generate(req)).rejects.toMatchObject({ kind: "blocked" });
    const calls: string[] = [];
    await expect(new FallbackProvider([limited(calls, "a"), limited(calls, "b")]).generate(req)).rejects.toMatchObject({ kind: "rate_limited" });
    expect(calls).toEqual(["a", "b"]);
  });
});
