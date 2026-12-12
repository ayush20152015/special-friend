import bcrypt from "bcryptjs";
import { Prisma, type PrismaClient, type User } from "@prisma/client";
import type { AuthResponse, LoginRequest, PublicUser, SignupRequest } from "@sf/shared";
import { HttpError } from "../lib/errors.js";
import { signToken, type JwtConfig } from "./jwt.js";

const BCRYPT_ROUNDS = 12;
// Used when the email doesn't exist, so a failed login takes the same time either way.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

const toPublic = (u: User): PublicUser => ({ id: u.id, email: u.email ?? "", displayName: u.displayName });

export function authService(
  prisma: PrismaClient,
  jwtCfg: JwtConfig,
  opts: { bcryptRounds?: number; onDelete?: (userId: string) => Promise<void> } = {},
) {
  const rounds = opts.bcryptRounds ?? BCRYPT_ROUNDS;
  const issue = (u: User): AuthResponse => ({ token: signToken(jwtCfg, u.id), user: toPublic(u) });

  return {
    async signup(input: SignupRequest): Promise<AuthResponse> {
      const passwordHash = await bcrypt.hash(input.password, rounds);
      try {
        const user = await prisma.user.create({
          data: { email: input.email, passwordHash, displayName: input.displayName },
        });
        return issue(user);
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new HttpError(409, "email_taken", "An account with this email already exists");
        }
        throw err;
      }
    },

    async login(input: LoginRequest): Promise<AuthResponse> {
      const user = await prisma.user.findUnique({ where: { email: input.email } });
      const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !user.passwordHash || !ok) {
        throw new HttpError(401, "invalid_credentials", "Invalid email or password");
      }
      return issue(user);
    },

    /** Deletes the account and, via cascades, all its conversations, messages and memories. */
    async deleteAccount(userId: string): Promise<void> {
      await prisma.user.delete({ where: { id: userId } });
      // Propagate deletion to derived stores (Redis cache).
      await opts.onDelete?.(userId);
    },

    async me(userId: string): Promise<PublicUser> {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw new HttpError(401, "unauthenticated", "Please log in again");
      return toPublic(user);
    },
  };
}

export type AuthService = ReturnType<typeof authService>;
