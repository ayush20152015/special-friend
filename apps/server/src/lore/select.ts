import { tokenize } from "../lib/time.js";

/**
 * Hybrid lore disclosure (brief §5): stage eligibility + topic relevance + controlled randomness with a cooldown.
 * Pure function; the caller records the reveal.
 */
export interface LoreItem {
  id: string;
  text: string;
  tags: string[];
  minimumStage: number;
  sensitivity: "light" | "personal" | "heavy";
}

export interface LoreSelectionInput {
  lore: LoreItem[];
  revealedIds: Set<string>;
  stage: number;
  message: string;
  turnsSinceLore: number;
  hoursSinceLore: number | null;
  rng: () => number;
}

export interface LoreSelection {
  /** A not-yet-shared detail she may bring up now. */
  offer?: LoreItem;
  reason?: "relevant" | "random";
  /** Already-shared details relevant to this message, to stay consistent. */
  recall: LoreItem[];
}

export const RANDOM_REVEAL_CHANCE = 0.12;
export const RELEVANT_COOLDOWN_TURNS = 2;
export const RANDOM_COOLDOWN_TURNS = 6;
export const RANDOM_COOLDOWN_HOURS = 3;

function overlap(item: LoreItem, words: Set<string>) {
  return item.tags.reduce((n, tag) => n + (words.has(tag) ? 1 : 0), 0);
}

export function selectLore(input: LoreSelectionInput): LoreSelection {
  const words = tokenize(input.message);
  const recall = input.lore
    .filter((l) => input.revealedIds.has(l.id) && overlap(l, words) > 0)
    .sort((a, b) => overlap(b, words) - overlap(a, words))
    .slice(0, 3);

  const eligible = input.lore.filter((l) => l.minimumStage <= input.stage && !input.revealedIds.has(l.id));

  // 1) Context: a detail that matches what they're talking about. Heavy items only here, and only at stage 3+.
  if (input.turnsSinceLore >= RELEVANT_COOLDOWN_TURNS) {
    const relevant = eligible
      .filter((l) => overlap(l, words) > 0 && (l.sensitivity !== "heavy" || input.stage >= 3))
      .sort((a, b) => overlap(b, words) - overlap(a, words) || a.minimumStage - b.minimumStage);
    if (relevant[0]) return { offer: relevant[0], reason: "relevant", recall };
  }

  // 2) Controlled randomness: rare, cooled down, never heavy.
  const cooled =
    input.turnsSinceLore >= RANDOM_COOLDOWN_TURNS && (input.hoursSinceLore === null || input.hoursSinceLore >= RANDOM_COOLDOWN_HOURS);
  if (cooled && input.rng() < RANDOM_REVEAL_CHANCE) {
    const pool = eligible.filter((l) => l.sensitivity !== "heavy");
    if (pool.length) return { offer: pool[Math.floor(input.rng() * pool.length)]!, reason: "random", recall };
  }
  return { recall };
}
