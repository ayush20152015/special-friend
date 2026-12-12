import type { LlmProvider, LlmRequest, LlmResult } from "./types.js";

/** Free, offline provider for local dev and tests. Replies with simple canned Hinglish. */
export class MockProvider implements LlmProvider {
  readonly name = "mock";
  async generate(req: LlmRequest): Promise<LlmResult> {
    const last = req.messages.at(-1)?.content ?? "";
    const replies = [
      "Achha ji! Aur batao, aaj ka din kaisa raha?",
      "Haha, sach mein? Mujhe toh lagta hai tum mazaak kar rahe ho 😄",
      "Hmm, interesting. Thoda aur detail mein batao na?",
    ];
    const text = replies[last.length % replies.length]!;
    return { text, model: "mock-1" };
  }
}
