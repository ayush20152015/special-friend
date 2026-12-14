import type { PrismaClient, User } from "@prisma/client";
import {
  DEFAULT_QUIET_HOURS,
  DEFAULT_TIMEZONE,
  NotificationPrefs,
  QuietHours,
  type Preferences,
  type UpdatePreferencesRequest,
} from "@sf/shared";
import { noCache, type Cache } from "../cache/cache.js";
import { HttpError } from "../lib/errors.js";
import { isValidTimezone } from "../lib/time.js";

/**
 * Reads the JSON columns users.notification_preferences / users.quiet_hours with defaults.
 * quiet_hours stores {start,end}, {off:true}, or {} (= default).
 */
export function readPreferences(
  user: Pick<User, "timezone" | "notificationPreferences" | "quietHours" | "personalizationEnabled"> & Partial<Pick<User, "personalizationNoticeAt">>,
): Preferences {
  const notifications = NotificationPrefs.parse(
    user.notificationPreferences && typeof user.notificationPreferences === "object" ? user.notificationPreferences : {},
  );
  const raw = (user.quietHours ?? {}) as Record<string, unknown>;
  const quietHours = raw.off ? null : QuietHours.safeParse(raw).data ?? { ...DEFAULT_QUIET_HOURS };
  const timezone = isValidTimezone(user.timezone) ? user.timezone : DEFAULT_TIMEZONE;
  return {
    timezone,
    notifications,
    quietHours,
    personalization: user.personalizationEnabled,
    personalizationNoticePending: user.personalizationEnabled && !user.personalizationNoticeAt,
  };
}

/** Bump when the cached shape changes so old entries are ignored. */
export const PREFERENCES_CACHE_VERSION = 3;

export function preferencesService(prisma: PrismaClient, cache: Cache = noCache()) {
  return {
    async get(userId: string): Promise<Preferences> {
      const key = cache.keys.profile(userId);
      const hit = await cache.getJson<{ v: number; userId: string; preferences: Preferences }>(key);
      if (hit && hit.v === PREFERENCES_CACHE_VERSION && hit.userId === userId) return hit.preferences;
      const preferences = readPreferences(await prisma.user.findUniqueOrThrow({ where: { id: userId } }));
      await cache.setJson(key, { v: PREFERENCES_CACHE_VERSION, userId, preferences }, cache.config.profileTtlS);
      return preferences;
    },

    async update(userId: string, patch: UpdatePreferencesRequest): Promise<Preferences> {
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      const current = readPreferences(user);
      if (patch.timezone !== undefined && !isValidTimezone(patch.timezone)) {
        throw new HttpError(400, "invalid_timezone", "Unknown timezone. Use a name like Asia/Kolkata or Europe/London.");
      }
      const notifications = NotificationPrefs.parse({ ...current.notifications, ...patch.notifications });
      const quietHours = patch.quietHours === undefined ? current.quietHours : patch.quietHours;
      const saved = await prisma.user.update({
        where: { id: userId },
        data: {
          timezone: patch.timezone ?? current.timezone,
          notificationPreferences: notifications,
          quietHours: quietHours ? quietHours : { off: true },
          // Choosing either way means they know about it: no notice needed.
          ...(patch.personalization !== undefined ? { personalizationEnabled: patch.personalization, personalizationNoticeAt: new Date() } : {}),
        },
      });
      // Invalidate after the durable write, so the next read can't see stale settings.
      await cache.del(cache.keys.profile(userId));
      return readPreferences(saved);
    },

    /** Records that the user has seen the "personalization is on" notice. */
    async ackPersonalizationNotice(userId: string): Promise<Preferences> {
      const saved = await prisma.user.update({ where: { id: userId }, data: { personalizationNoticeAt: new Date() } });
      await cache.del(cache.keys.profile(userId));
      return readPreferences(saved);
    },
  };
}

/** The one-time notice. Kept short; says what it does, what it never does, and how to turn it off. */
export const PERSONALIZATION_NOTICE =
  "Ek chhoti si baat 🙂 Main tumhari baaton se kuch cheezein yaad rakhne ke liye suggest kar sakti hoon " +
  "(jaise favourite food ya exam dates), taaki aur better baat kar sakun. Kuch bhi tab tak save nahi hota " +
  "jab tak tum khud /suggestions mein haan na bolo. Nahi chahiye? /personalization off bhej do.";

export type PreferencesService = ReturnType<typeof preferencesService>;
