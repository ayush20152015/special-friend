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
    await prisma.characterLore.upsert({ where: { id: l.id }, update: data, create: { id: l.id, characterId: id, ...data } });
  }
  await prisma.characterLore.updateMany({
    where: { characterId: id, id: { notIn: LORE.map((l) => l.id) } },
    data: { active: false },
  });
}
