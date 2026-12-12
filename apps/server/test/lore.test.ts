import { describe, expect, it } from "vitest";
import { LORE } from "../src/character/lore.js";
import { characterProfile } from "../src/character/profile.js";
import { selectLore, type LoreSelectionInput } from "../src/lore/select.js";

const lore = LORE.map((l) => ({ ...l }));
const base = (over: Partial<LoreSelectionInput> = {}): LoreSelectionInput => ({
  lore,
  revealedIds: new Set(),
  stage: 1,
  message: "",
  turnsSinceLore: 10,
  hoursSinceLore: null,
  rng: () => 0.99,
  ...over,
});

describe("lore canon", () => {
  it("has unique ids, valid stages and tags", () => {
    expect(new Set(LORE.map((l) => l.id)).size).toBe(LORE.length);
    for (const l of LORE) {
      expect(l.minimumStage).toBeGreaterThanOrEqual(1);
      expect(l.minimumStage).toBeLessThanOrEqual(4);
      expect(l.tags.length).toBeGreaterThan(0);
    }
  });

  it("has light content for every stage and keeps heavy content out of early stages", () => {
    for (const stage of [1, 2, 3, 4]) expect(LORE.some((l) => l.minimumStage === stage && l.sensitivity === "light")).toBe(true);
    expect(LORE.filter((l) => l.sensitivity === "heavy").every((l) => l.minimumStage >= 3)).toBe(true);
  });

  it("is consistent with the profile's interests", () => {
    expect(characterProfile.interests.some((i) => i.includes("sketch"))).toBe(true);
    expect(LORE.some((l) => l.id === "lore-sketch")).toBe(true);
  });
});

describe("lore selection", () => {
  it("offers a relevant, stage-eligible detail", () => {
    const r = selectLore(base({ message: "chai ya coffee?" }));
    expect(r.offer?.id).toBe("lore-chai");
    expect(r.reason).toBe("relevant");
  });

  it("never offers locked content, even when relevant", () => {
    const r = selectLore(base({ message: "what is your dream for the future?", stage: 1 }));
    expect(r.offer?.minimumStage ?? 1).toBeLessThanOrEqual(1);
    expect(r.offer?.id).not.toBe("lore-dream");
    expect(selectLore(base({ message: "what is your dream for the future?", stage: 3 })).offer?.id).toBe("lore-dream");
  });

  it("does not repeat a detail already revealed, but recalls it for consistency", () => {
    const r = selectLore(base({ message: "chai pi?", revealedIds: new Set(["lore-chai"]) }));
    expect(r.offer?.id).not.toBe("lore-chai");
    expect(r.recall.map((l) => l.id)).toContain("lore-chai");
  });

  it("respects the cooldown between reveals", () => {
    expect(selectLore(base({ message: "chai?", turnsSinceLore: 1 })).offer).toBeUndefined();
  });

  it("randomly reveals only occasionally, after a cooldown, and never heavy content", () => {
    const always = () => 0.01;
    expect(selectLore(base({ message: "hmm", rng: always })).reason).toBe("random");
    expect(selectLore(base({ message: "hmm", rng: () => 0.5 })).offer).toBeUndefined();
    expect(selectLore(base({ message: "hmm", rng: always, turnsSinceLore: 3 })).offer).toBeUndefined();
    expect(selectLore(base({ message: "hmm", rng: always, hoursSinceLore: 1 })).offer).toBeUndefined();
    for (let i = 0; i < 50; i++) {
      const seq = [0.01, i / 50];
      const r = selectLore(base({ stage: 4, message: "hmm", rng: () => seq.shift() ?? 0 }));
      expect(r.offer?.sensitivity).not.toBe("heavy");
    }
  });

  it("only brings up heavy memories when the user's topic is relevant and the stage is 3+", () => {
    expect(selectLore(base({ stage: 2, message: "my grandfather passed away" })).offer?.id).not.toBe("lore-ajoba");
    expect(selectLore(base({ stage: 3, message: "my grandfather passed away" })).offer?.id).toBe("lore-ajoba");
  });
});
