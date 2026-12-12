/**
 * Redis key builders (docs/implementation-plan.md §4). Every key is scoped by the authenticated user id
 * and prefixed, so environments sharing one Redis can't collide.
 */
export function cacheKeys(prefix: string) {
  return {
    recent: (userId: string) => `${prefix}chat:${userId}:recent`,
    recentVersion: (userId: string) => `${prefix}chat:${userId}:recent:v`,
    session: (userId: string) => `${prefix}chat:${userId}:session`,
    profile: (userId: string) => `${prefix}user:${userId}:profile_cache`,
    behaviour: (userId: string) => `${prefix}user:${userId}:behaviour`,
    response: (cacheKey: string) => `${prefix}response:${cacheKey}`,
    /** Every per-user key, for deletion. */
    allForUser(userId: string) {
      return [this.recent(userId), this.recentVersion(userId), this.session(userId), this.profile(userId), this.behaviour(userId)];
    },
  };
}

export type CacheKeys = ReturnType<typeof cacheKeys>;
