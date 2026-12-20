import type { UserRole } from '@airborn/shared';
import type { Context, MiddlewareHandler } from 'hono';
import { writeAuditLog } from '../lib/audit';
import { generateId, generateSecureToken, sha256Hex, timingSafeEqualStr } from '../lib/crypto';
import type { AppContext, AuthUser } from '../types';

export const SESSION_COOKIE_NAME = 'airborn_session';
const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

const ROLE_RANK: Record<UserRole, number> = {
  viewer: 1,
  planner: 2,
  admin: 3,
};

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function buildSessionCookie(rawToken: string, secure: boolean, maxAge = SESSION_TTL_SECONDS): string {
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

export async function createSessionForAllowlistedEmail(params: {
  c: Context<AppContext>;
  email: string;
  provider: string;
  displayName?: string;
  avatarUrl?: string | null;
}): Promise<
  | { ok: true; user: AuthUser; csrfToken: string; cookieHeader: string }
  | { ok: false; status: 403; error: string }
> {
  const { c, email, provider, displayName, avatarUrl } = params;
  const normalizedEmail = email.trim().toLowerCase();
  const db = c.env.DB;
  const nowIso = new Date().toISOString();

  const userRow = await db
    .prepare(
      `SELECT id, email, name, avatar_url, role, is_allowlisted, deleted_at
       FROM users
       WHERE email = ? LIMIT 1`,
    )
    .bind(normalizedEmail)
    .first<{
      id: string;
      email: string;
      name: string;
      avatar_url: string | null;
      role: UserRole;
      is_allowlisted: number;
      deleted_at: string | null;
    }>();

  if (!userRow || userRow.deleted_at !== null || userRow.is_allowlisted !== 1) {
    await writeAuditLog(db, {
      actorUserId: null,
      action: 'auth.login_denied_allowlist',
      targetType: 'user_email',
      targetId: normalizedEmail,
      metadata: { provider },
      requestId: c.get('requestId'),
    });
    return {
      ok: false,
      status: 403,
      error: 'Access restricted: your email address is not on the Airborn staff allowlist.',
    };
  }

  const rawSessionToken = generateSecureToken(32);
  const tokenHash = await sha256Hex(rawSessionToken);
  const csrfToken = generateSecureToken(24);
  const sessionId = generateId('ses');
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const clientIp = c.req.header('CF-Connecting-IP') ?? 'local';
  const ipHash = (await sha256Hex(clientIp)).slice(0, 16);
  const userAgent = (c.req.header('User-Agent') ?? 'unknown').slice(0, 200);

  const resolvedName = displayName?.trim() || userRow.name;
  const resolvedAvatar = avatarUrl ?? userRow.avatar_url;

  await db.batch([
    db
      .prepare(
        `UPDATE users
         SET name = ?, avatar_url = ?, oauth_provider = ?, last_login_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(resolvedName, resolvedAvatar, provider, nowIso, nowIso, userRow.id),
    db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at, ip_hash, user_agent, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(sessionId, userRow.id, tokenHash, csrfToken, expiresAt, ipHash, userAgent, nowIso),
  ]);

  await writeAuditLog(db, {
    actorUserId: userRow.id,
    action: 'auth.login_succeeded',
    targetType: 'session',
    targetId: sessionId,
    metadata: { provider, role: userRow.role },
    requestId: c.get('requestId'),
  });

  const secureCookie = c.env.SESSION_COOKIE_SECURE !== 'false';
  return {
    ok: true,
    user: {
      id: userRow.id,
      email: userRow.email,
      name: resolvedName,
      avatar_url: resolvedAvatar,
      role: userRow.role,
    },
    csrfToken,
    cookieHeader: buildSessionCookie(rawSessionToken, secureCookie),
  };
}

export const sessionAuthMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const cookies = parseCookies(c.req.header('Cookie'));
  const rawToken = cookies[SESSION_COOKIE_NAME];

  if (!rawToken) {
    c.set('user', null);
    c.set('sessionId', null);
    c.set('csrfToken', null);
    return next();
  }

  const tokenHash = await sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  const row = await c.env.DB.prepare(
    `SELECT
       s.id AS session_id,
       s.csrf_token,
       s.expires_at,
       s.revoked_at,
       u.id AS user_id,
       u.email,
       u.name,
       u.avatar_url,
       u.role,
       u.is_allowlisted,
       u.deleted_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?
     LIMIT 1`,
  )
    .bind(tokenHash)
    .first<{
      session_id: string;
      csrf_token: string;
      expires_at: string;
      revoked_at: string | null;
      user_id: string;
      email: string;
      name: string;
      avatar_url: string | null;
      role: UserRole;
      is_allowlisted: number;
      deleted_at: string | null;
    }>();

  if (
    !row ||
    row.revoked_at !== null ||
    row.expires_at <= nowIso ||
    row.deleted_at !== null ||
    row.is_allowlisted !== 1
  ) {
    c.set('user', null);
    c.set('sessionId', null);
    c.set('csrfToken', null);
    return next();
  }

  c.set('user', {
    id: row.user_id,
    email: row.email,
    name: row.name,
    avatar_url: row.avatar_url,
    role: row.role,
  });
  c.set('sessionId', row.session_id);
  c.set('csrfToken', row.csrf_token);
  return next();
};

const CSRF_EXEMPT_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/ingest',
  '/api/v1/telegram/webhook',
  '/api/v1/submissions',
]);

export const csrfProtectionMiddleware: MiddlewareHandler<AppContext> = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  const path = new URL(c.req.url).pathname;
  if (CSRF_EXEMPT_PATHS.has(path)) {
    return next();
  }
  const expectedCsrf = c.get('csrfToken');
  if (!expectedCsrf) {
    return next(); // Auth guard will reject unauthenticated users with 401
  }
  const providedCsrf = c.req.header('X-CSRF-Token') ?? '';
  if (!providedCsrf || !timingSafeEqualStr(providedCsrf, expectedCsrf)) {
    return c.json(
      {
        error: {
          code: 'CSRF_INVALID',
          message: 'Missing or invalid X-CSRF-Token header.',
          request_id: c.get('requestId'),
        },
      },
      403,
    );
  }
  return next();
};

export function requireRole(minRole: UserRole): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) {
      return c.json(
        {
          error: {
            code: 'UNAUTHENTICATED',
            message: 'Sign-in required.',
            request_id: c.get('requestId'),
          },
        },
        401,
      );
    }
    if (ROLE_RANK[user.role] < ROLE_RANK[minRole]) {
      return c.json(
        {
          error: {
            code: 'FORBIDDEN',
            message: `Requires '${minRole}' role or higher (current role: '${user.role}').`,
            request_id: c.get('requestId'),
          },
        },
        403,
      );
    }
    return next();
  };
}
