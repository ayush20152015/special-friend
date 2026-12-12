import type { PrismaClient } from "@prisma/client";

export const EXPORT_FORMAT = "special-friend-export-v1";

/**
 * Everything stored about one user, as JSON (brief Phase 6 "export my data"). The password hash is left out;
 * everything else linked to the account is included. Character lore is the app's fiction, so only the
 * reveal history (what she told this user, and when) is included, with the revealed text.
 */
export async function exportUserData(prisma: PrismaClient, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    include: {
      conversations: { include: { messages: { orderBy: { createdAt: "asc" } } } },
      memories: { orderBy: { createdAt: "asc" } },
      memoryRevisions: { orderBy: { createdAt: "asc" } },
      memoryCandidates: { orderBy: { createdAt: "asc" } },
      behaviorProfile: true,
      profileChanges: { orderBy: { createdAt: "asc" } },
      feedbackEvents: { orderBy: { createdAt: "asc" } },
      loreReveals: { include: { lore: { select: { loreText: true } } }, orderBy: { revealedAt: "asc" } },
      relationshipStates: true,
      relationshipEvents: { orderBy: { createdAt: "asc" } },
      scheduledMessages: { orderBy: { scheduledAt: "asc" } },
    },
  });
  // Never export the password hash; drop pgvector columns (not readable as JSON anyway).
  const { passwordHash: _hidden, ...account } = user;
  return { format: EXPORT_FORMAT, exportedAt: new Date().toISOString(), account };
}
