import type { UserRole } from '@airborn/shared';

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface VectorizeBinding {
  query(
    vector: number[],
    options?: { topK?: number; returnMetadata?: boolean | 'all' | 'none' },
  ): Promise<{ matches?: Array<{ id: string; score: number }> }>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  AI?: WorkersAiBinding;
  VECTORIZE?: VectorizeBinding;
  APP_ENV?: string;
  DEV_AUTH_ENABLED?: string;
  SESSION_COOKIE_SECURE?: string;
  INGEST_HMAC_SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  AI_ENABLED?: string;
  VECTORIZE_ENABLED?: string;
  TELEGRAM_ENABLED?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TURNSTILE_ENABLED?: string;
  TURNSTILE_SECRET_KEY?: string;
  GITHUB_DISPATCH_ENABLED?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_REPO_SLUG?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  role: UserRole;
}

export interface AppVariables {
  requestId: string;
  user: AuthUser | null;
  sessionId: string | null;
  csrfToken: string | null;
}

export type AppContext = {
  Bindings: Env;
  Variables: AppVariables;
};
