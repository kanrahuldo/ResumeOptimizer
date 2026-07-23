import crypto from "node:crypto";

import { eq } from "drizzle-orm";
import bcrypt from "bcrypt";

import { db } from "@/db";
import { users } from "@/db/schema";

type V1TokenPayload = {
  sub: string;
  type: "v1";
  exp: number;
};

function getSigningSecret() {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not set.");
  }
  return secret;
}

function getTokenTtlSeconds() {
  const days = Number(process.env.V1_TOKEN_TTL_DAYS);
  const ttlDays = Number.isFinite(days) && days > 0 ? days : 30;
  return ttlDays * 86_400;
}

function base64UrlEncode(value: string | Buffer) {
  return Buffer.from(value).toString("base64url");
}

function base64UrlDecode(value: string) {
  return Buffer.from(value, "base64url");
}

function signToken(header: string, payload: string) {
  return crypto
    .createHmac("sha256", getSigningSecret())
    .update(`${header}.${payload}`)
    .digest("base64url");
}

export function issueV1Token(userId: string) {
  const exp = Math.floor(Date.now() / 1000) + getTokenTtlSeconds();
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({ sub: userId, type: "v1", exp } satisfies V1TokenPayload)
  );
  const signature = signToken(header, payload);

  return {
    token: `${header}.${payload}.${signature}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

function parseBearerToken(request: Request) {
  const header = request.headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token || null;
}

function verifyV1Token(token: string) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [header, payloadPart, signature] = parts;
  const expected = signToken(header, payloadPart);
  const actualBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);

  if (
    actualBuffer.length !== expectedBuffer.length ||
    !crypto.timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    return null;
  }

  let payload: V1TokenPayload;
  try {
    payload = JSON.parse(base64UrlDecode(payloadPart).toString("utf8")) as V1TokenPayload;
  } catch {
    return null;
  }

  if (payload.type !== "v1" || !payload.sub) return null;
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;

  return payload.sub;
}

export async function getUserIdFromBearer(request: Request) {
  const token = parseBearerToken(request);
  if (!token) return null;
  return verifyV1Token(token);
}

export async function verifyUserCredentials(email: string, password: string) {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) return null;

  const [user] = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!user) return null;

  const isValid = await bcrypt.compare(password, user.passwordHash);
  if (!isValid) return null;

  return user.id;
}

export function unauthorizedResponse() {
  return Response.json({ error: "Unauthorized." }, { status: 401 });
}
