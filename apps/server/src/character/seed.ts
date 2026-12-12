import type { PrismaClient } from "@prisma/client";
import { characterProfile } from "./profile.js";
import { LORE } from "./lore.js";

/** Upserts the character and its canonical lore. Safe on every boot. Lore removed from the file is deactivated. */
export async function seedCharacter(prisma: PrismaClient) {
  const { id, name, description, interests, opinions, speakingStyle } = characterProfile;
  await prisma.character.upsert({
    where: { id },
    update: { name, description, interests, personalityConfig: { opinions, speakingStyle } },
    create: { id, name, description, interests, personalityConfig: { opinions, speakingStyle } },
  });
  for (const l of LORE) {
    const data = { loreText: l.text, topicTags: l.tags, minimumStage: l.minimumStage, sensitivity: l.sensitivity, active: true };
    const before = await prisma.characterLore.findUnique({ where: { id: l.id }, select: { loreText: true } });
    await prisma.characterLore.upsert({ where: { id: l.id }, update: data, create: { id: l.id, characterId: id, ...data } });
    // Text changed: drop the old vector so the backfill re-embeds the new wording.
    if (before && before.loreText !== l.text) {
      await prisma.$executeRaw`UPDATE character_lore SET embedding = NULL, embedding_model = NULL WHERE id = ${l.id}`;
    }
  }
  await prisma.characterLore.updateMany({
    where: { characterId: id, id: { notIn: LORE.map((l) => l.id) } },
    data: { active: false },
  });
}
