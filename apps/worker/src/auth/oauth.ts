import type { Env } from '../types';

export interface VerifiedOAuthProfile {
  email: string;
  name: string;
  avatarUrl: string | null;
  provider: 'google' | 'github';
}

/**
 * Exchanges an OAuth 2.0 authorization code with Google or GitHub for a verified email profile.
 * Zero passwords stored; email must still pass the D1 allowlist gate.
 */
export async function exchangeOAuthCode(params: {
  env: Env;
  provider: 'google' | 'github';
  code: string;
  redirectUri: string;
}): Promise<VerifiedOAuthProfile> {
  const { env, provider, code, redirectUri } = params;

  if (provider === 'google') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      throw new Error('Google OAuth client credentials are not configured');
    }
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`Google token exchange failed (${tokenRes.status})`);
    }
    const tokenData = (await tokenRes.json()) as { access_token: string };
    const userRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userRes.ok) {
      throw new Error(`Google userinfo fetch failed (${userRes.status})`);
    }
    const profile = (await userRes.json()) as {
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };
    if (!profile.email || !profile.email_verified) {
      throw new Error('Google account does not have a verified email address');
    }
    return {
      email: profile.email,
      name: profile.name ?? profile.email,
      avatarUrl: profile.picture ?? null,
      provider: 'google',
    };
  }

  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
    throw new Error('GitHub OAuth client credentials are not configured');
  }
  const ghTokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
    }),
  });
  if (!ghTokenRes.ok) {
    throw new Error(`GitHub token exchange failed (${ghTokenRes.status})`);
  }
  const ghToken = (await ghTokenRes.json()) as { access_token?: string };
  if (!ghToken.access_token) {
    throw new Error('GitHub token exchange did not return an access_token');
  }
  const ghHeaders = {
    Authorization: `Bearer ${ghToken.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'AirbornEventIntelligence/1.1',
  };
  const [userRes, emailsRes] = await Promise.all([
    fetch('https://api.github.com/user', { headers: ghHeaders }),
    fetch('https://api.github.com/user/emails', { headers: ghHeaders }),
  ]);
  if (!userRes.ok || !emailsRes.ok) {
    throw new Error('Failed to fetch GitHub user profile or verified emails');
  }
  const ghUser = (await userRes.json()) as { name?: string; login: string; avatar_url?: string };
  const ghEmails = (await emailsRes.json()) as Array<{
    email: string;
    primary: boolean;
    verified: boolean;
  }>;
  const primaryVerified = ghEmails.find((e) => e.primary && e.verified) ?? ghEmails.find((e) => e.verified);
  if (!primaryVerified) {
    throw new Error('GitHub account has no verified email address');
  }
  return {
    email: primaryVerified.email,
    name: ghUser.name ?? ghUser.login,
    avatarUrl: ghUser.avatar_url ?? null,
    provider: 'github',
  };
}
