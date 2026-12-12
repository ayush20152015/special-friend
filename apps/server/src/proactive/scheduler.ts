import { Prisma, type PrismaClient, type User } from "@prisma/client";
import type { ChatService } from "../chat/service.js";
import type { LlmProvider } from "../llm/types.js";
import { localTime } from "../lib/time.js";
import { composeProactive } from "./compose.js";
import { planDue, type ProactiveType } from "./planner.js";
import { readPreferences } from "./preferences.js";

/** Where app-initiated messages are delivered. Telegram today; push notifications later (FCM). */
export interface ProactiveChannel {
  deliver(user: User, text: string): Promise<void>;
  /** True if the error means the user can no longer be reached (e.g. blocked the bot). */
  isUnreachable(err: unknown): boolean;
}

export interface TickResult {
  checked: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Runs on a timer (and whenever the server wakes). Each due message gets a unique idempotency key
 * (user:type:local-date) in scheduled_messages *before* sending, so overlapping ticks, restarts or
 * multiple instances can never send it twice.
 */
export function proactiveScheduler(deps: {
  prisma: PrismaClient;
  chat: ChatService;
  llm: LlmProvider;
  channel: ProactiveChannel;
  clock?: () => Date;
}) {
  const { prisma, chat, llm, channel } = deps;
  const clock = deps.clock ?? (() => new Date());
  let running = false;

  async function inputsFor(user: User, now: Date) {
    const prefs = readPreferences(user);
    const today = localTime(now, prefs.timezone).date;
    const recentJobs = await prisma.scheduledMessage.findMany({
      where: { userId: user.id, scheduledAt: { gte: new Date(now.getTime() - 48 * 3_600_000) } },
    });
    // Any attempt today (even failed) uses up that type; only sent/in-flight ones count toward the cap.
    const todays = recentJobs.filter((j) => j.idempotencyKey.endsWith(`:${today}`));
    const delivered = todays.filter((j) => j.status === "sent" || j.status === "pending");
    const convo = await prisma.conversation.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    const lastUser = convo
      ? await prisma.message.findFirst({ where: { conversationId: convo.id, role: "user" }, orderBy: { createdAt: "desc" } })
      : null;
    const proactiveSince = convo
      ? await prisma.message.findMany({
          where: { conversationId: convo.id, source: "proactive", ...(lastUser ? { createdAt: { gt: lastUser.createdAt } } : {}) },
          orderBy: { createdAt: "desc" },
        })
      : [];
    const lastProactive = convo
      ? await prisma.message.findFirst({ where: { conversationId: convo.id, source: "proactive" }, orderBy: { createdAt: "desc" } })
      : null;
    return {
      prefs,
      plan: {
        userId: user.id,
        now,
        prefs,
        sentToday: new Set(todays.map((j) => j.type as ProactiveType)),
        sentCountToday: delivered.length,
        lastUserMessageAt: lastUser?.createdAt ?? null,
        lastProactiveAt: lastProactive?.createdAt ?? null,
        unanswered: proactiveSince.length,
      },
      convoId: convo?.id ?? null,
    };
  }

  async function processUser(user: User, now: Date, result: TickResult) {
    const { prefs, plan, convoId } = await inputsFor(user, now);
    const job = planDue(plan);
    if (!job) return;

    // Claim: the unique key makes this the only sender for this user/type/day.
    let claim;
    try {
      claim = await prisma.scheduledMessage.create({
        data: { userId: user.id, type: job.type, scheduledAt: now, timezone: prefs.timezone, status: "pending", idempotencyKey: job.key },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        result.skipped++;
        return;
      }
      throw err;
    }

    try {
      const recent = convoId
        ? (
            await prisma.message.findMany({
              where: { conversationId: convoId, role: { in: ["user", "assistant"] } },
              orderBy: { createdAt: "desc" },
              take: 8,
            })
          )
            .reverse()
            .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }))
        : [];
      const composed = await composeProactive(
        { ...chat.contextDeps, llm },
        { user, job, useContext: prefs.notifications.useContext, recent, now },
      );
      await channel.deliver(user, composed.text);
      await chat.addProactiveMessage(user.id, composed.text, composed.model, now);
      await prisma.scheduledMessage.update({ where: { id: claim.id }, data: { status: "sent", sentAt: now } });
      console.info(`[scheduler] sent ${job.type} (${composed.source}) reason="${job.reason}"`);
      result.sent++;
    } catch (err) {
      const unreachable = channel.isUnreachable(err);
      await prisma.scheduledMessage.update({
        where: { id: claim.id },
        data: { status: "failed", detail: unreachable ? "unreachable" : String((err as Error).message).slice(0, 200) },
      });
      if (unreachable) {
        // They blocked the bot: stop all app-initiated messages until they come back.
        await prisma.user.update({
          where: { id: user.id },
          data: { notificationPreferences: { ...prefs.notifications, enabled: false } },
        });
      }
      console.warn(`[scheduler] ${job.type} failed: ${unreachable ? "unreachable" : (err as Error).name}`);
      result.failed++;
    }
  }

  return {
    async tick(): Promise<TickResult> {
      const result: TickResult = { checked: 0, sent: 0, skipped: 0, failed: 0 };
      if (running) return result;
      running = true;
      try {
        const now = clock();
        let cursor: string | undefined;
        // Only users with a delivery channel (Telegram) for now.
        for (;;) {
          const users = await prisma.user.findMany({
            where: { telegramId: { not: null } },
            orderBy: { id: "asc" },
            take: 200,
            ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
          });
          if (!users.length) break;
          for (const u of users) {
            result.checked++;
            try {
              await processUser(u, now, result);
            } catch (err) {
              result.failed++;
              console.error("[scheduler] user failed:", (err as Error).name, (err as Error).message);
            }
          }
          cursor = users.at(-1)!.id;
        }
        return result;
      } finally {
        running = false;
      }
    },

    /** Starts the in-process timer. Returns a stop function. */
    start(intervalMs = 60_000) {
      const run = () => this.tick().catch((err) => console.error("[scheduler] tick failed:", err?.message));
      const first = setTimeout(run, 5_000);
      const timer = setInterval(run, intervalMs);
      return () => {
        clearTimeout(first);
        clearInterval(timer);
      };
    },
  };
}

export type ProactiveScheduler = ReturnType<typeof proactiveScheduler>;
