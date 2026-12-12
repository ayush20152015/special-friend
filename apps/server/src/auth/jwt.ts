import jwt from "jsonwebtoken";

export interface JwtConfig {
  secret: string;
  expiresIn: string;
}

const ISSUER = "special-friend";

/** Signs a short-lived access token whose subject is the user id. HS256 only. */
export function signToken(cfg: JwtConfig, userId: string): string {
  return jwt.sign({}, cfg.secret, {
    algorithm: "HS256",
    subject: userId,
    issuer: ISSUER,
    expiresIn: cfg.expiresIn as jwt.SignOptions["expiresIn"],
  });
}

/** Returns the user id, or null for any invalid, expired or tampered token. */
export function verifyToken(cfg: JwtConfig, token: string): string | null {
  try {
    const payload = jwt.verify(token, cfg.secret, { algorithms: ["HS256"], issuer: ISSUER });
    return typeof payload === "object" && typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}
