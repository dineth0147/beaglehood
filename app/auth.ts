import { headers } from "next/headers";
import { env } from "cloudflare:workers";

export type AuthUser = {
  userId: string;
  displayName: string;
  email: string;
  fullName: string | null;
  photo?: string;
  provider?: string;
  isAdmin?: boolean;
};

const SESSION_COOKIE_NAME = "bh_session";

function parseCookie(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function getAdminEmails(): string[] {
  const raw =
    (env as Record<string, any>)?.ADMIN_EMAILS ||
    process.env.ADMIN_EMAILS ||
    "dinethsachinthagamayt2@gmail.com,dinethsachinthagamareal@gmail.com";
  return String(raw)
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function safeRedirectPath(raw: string | null | undefined, fallback = "/"): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "https://beaglehood.local");
    if (parsed.origin !== "https://beaglehood.local") return fallback;
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return fallback;
  }
}

export async function getAuthUser(req?: Request): Promise<AuthUser | null> {
  let cookieHeader: string | null = null;

  if (req) {
    cookieHeader = req.headers.get("cookie");
  } else {
    try {
      const requestHeaders = await headers();
      cookieHeader = requestHeaders.get("cookie");
    } catch {
      // Outside request context
    }
  }

  const sessionToken = parseCookie(cookieHeader, SESSION_COOKIE_NAME);
  if (sessionToken && /^[a-f0-9-]{36}$/i.test(sessionToken) && env.DB) {
    try {
      const row = await env.DB.prepare(
        "SELECT body, created FROM entries WHERE id = ? AND kind = 'session'"
      )
        .bind("session:" + sessionToken)
        .first<{ body: string; created: number }>();

      if (row && Date.now() - row.created < 30 * 86400 * 1000) {
        const data = JSON.parse(row.body);
        if (!data || typeof data.userId !== "string" || data.provider === "demo") {
          return null;
        }

        const adminList = getAdminEmails();
        const isEmailAdmin = !!(
          data.email && adminList.includes(String(data.email).toLowerCase())
        );

        const adminCheck =
          !isEmailAdmin && String(data.userId).startsWith("google:")
            ? await env.DB.prepare(
                "SELECT 1 FROM entries WHERE kind = 'admin' AND owner = ?"
              )
                .bind(data.userId)
                .first()
            : null;

        return {
          userId: data.userId,
          displayName: data.displayName || data.name || data.email,
          email: data.email,
          fullName: data.fullName || data.name || null,
          photo: data.photo || undefined,
          provider: data.provider || "google",
          isAdmin: isEmailAdmin || !!adminCheck,
        };
      }
    } catch (e) {
      console.error("Session lookup error:", e);
    }
  }

  return null;
}

export async function createSession(
  db: D1Database,
  user: {
    userId: string;
    email: string;
    name: string;
    photo?: string;
    provider?: string;
    makeAdmin?: boolean;
  }
): Promise<string> {
  const token = crypto.randomUUID();
  const sessionKey = "session:" + token;
  const userKey = "user:" + user.userId;
  const now = Date.now();

  const statements = [
    db
      .prepare(
        "INSERT INTO entries (id, kind, owner, subject, body, created) VALUES (?, 'session', ?, ?, ?, ?)"
      )
      .bind(
        sessionKey,
        user.userId,
        user.email,
        JSON.stringify({
          userId: user.userId,
          email: user.email,
          displayName: user.name,
          fullName: user.name,
          photo: user.photo,
          provider: user.provider || "google",
        }),
        now
      ),
    db
      .prepare(
        "INSERT INTO entries (id, kind, owner, subject, body, created) VALUES (?, 'user', ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body"
      )
      .bind(
        userKey,
        user.userId,
        user.email,
        JSON.stringify({
          userId: user.userId,
          email: user.email,
          name: user.name,
          photo: user.photo,
        }),
        now
      ),
  ];

  if (user.makeAdmin) {
    statements.push(
      db
        .prepare(
          "INSERT OR REPLACE INTO entries (id, kind, owner, subject, body, created) VALUES (?, 'admin', ?, '', '{}', ?)"
        )
        .bind("admin:" + user.userId, user.userId, now)
    );
  }

  await db.batch(statements);
  return token;
}

export async function deleteSession(db: D1Database, token: string): Promise<void> {
  await db
    .prepare("DELETE FROM entries WHERE id = ? AND kind = 'session'")
    .bind("session:" + token)
    .run();
}
