import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { StatusPill } from '../components/Badges';
import { apiFetch, setCsrfToken, type ApiUser } from '../lib/api';
import { ThemeToggleButton } from '../lib/theme';

interface ProvidersResponse {
  providers: {
    google: boolean;
    github: boolean;
    dev_local: boolean;
  };
  dev_allowlist_preview: Array<{ email: string; name: string; role: string }>;
}

export function LoginPage({ onAuthenticated }: { onAuthenticated: (user: ApiUser) => void }) {
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [customEmail, setCustomEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loadingEmail, setLoadingEmail] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<ProvidersResponse>('/api/v1/auth/providers')
      .then(setProviders)
      .catch((err: Error) => setError(err.message));
  }, []);

  async function signInDev(email: string) {
    setError(null);
    setLoadingEmail(email);
    try {
      const res = await apiFetch<{ user: ApiUser; csrf_token: string }>('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setCsrfToken(res.csrf_token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoadingEmail(null);
    }
  }

  return (
    <div className="min-h-screen bg-[var(--ab-canvas)] text-[var(--ab-ink)] flex flex-col justify-center items-center px-4 py-10">
      <div className="w-full max-w-[920px] bg-[var(--ab-surface)] border border-[var(--ab-border)] rounded-[10px] overflow-hidden shadow-sm grid grid-cols-1 lg:grid-cols-12">
        {/* Left Editorial Brand Column */}
        <div className="lg:col-span-5 bg-[#252923] dark:bg-[#1e231c] text-[#F3F1EA] flex flex-col justify-between">
          <div className="p-7 space-y-4">
            <img
              src="/assets/airborn-logo.png"
              alt="AIRBORN"
              className="w-[71px] h-[40px] object-contain"
            />
            <p className="text-[10px] font-semibold tracking-[2px] text-[#C8CCB9] uppercase">
              MAHARASHTRA / EVENT INTELLIGENCE
            </p>
            <h1 className="font-display text-[32px] leading-[40px] font-bold tracking-[-0.64px] text-[#F3F1EA]">
              Run. Roam. Rise.
            </h1>
            <p className="text-[13px] leading-[19px] text-[#D8DCD2]">
              Discover outdoor sporting events, verify sponsorship availability, and manage partnership outreach across
              Nashik, Mumbai and Pune.
            </p>
          </div>
          <div className="h-[190px] w-full relative overflow-hidden">
            <img
              src="/assets/hero-trail-runner.png"
              alt="AIRBORN trail running"
              className="w-full h-full object-cover object-[center_18%]"
            />
          </div>
        </div>

        {/* Right Sign-In Column */}
        <div className="lg:col-span-7 p-7 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <p className="text-[10px] font-semibold tracking-[1.7px] text-[var(--ab-ink-muted)] uppercase">
                WORKSPACE ACCESS
              </p>
              <div className="flex items-center gap-2">
                <StatusPill label="Allowlist protected" tone="positive" />
                <ThemeToggleButton />
              </div>
            </div>
            <h2 className="font-display text-[26px] font-bold tracking-[-0.5px] text-[var(--ab-ink)] mb-1">
              Sign in to workspace
            </h2>
            <p className="text-[13px] text-[var(--ab-ink-muted)] mb-5">
              Zero passwords stored. Only verified staff emails on the AIRBORN allowlist can open a session.
            </p>

            {error && (
              <div className="mb-4 rounded-[6px] border border-[var(--ab-alert-err-border)] bg-[var(--ab-badge-crit-bg)] px-3.5 py-2.5 text-[12px] font-medium text-[var(--ab-badge-crit-text)]">
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mb-6">
              <button
                type="button"
                disabled={!providers?.providers.google}
                className="flex items-center justify-center gap-2 rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-3.5 py-2.5 text-[12px] font-semibold text-[var(--ab-ink)] disabled:bg-[var(--ab-surface-subtle)] disabled:text-[var(--ab-ink-faint)] disabled:cursor-not-allowed hover:bg-[var(--ab-surface-subtle)] transition"
              >
                Google OAuth {!providers?.providers.google && '(set Client ID)'}
              </button>
              <button
                type="button"
                disabled={!providers?.providers.github}
                className="flex items-center justify-center gap-2 rounded-[6px] border border-[var(--ab-border-control)] bg-[var(--ab-surface)] px-3.5 py-2.5 text-[12px] font-semibold text-[var(--ab-ink)] disabled:bg-[var(--ab-surface-subtle)] disabled:text-[var(--ab-ink-faint)] disabled:cursor-not-allowed hover:bg-[var(--ab-surface-subtle)] transition"
              >
                GitHub OAuth {!providers?.providers.github && '(set Client ID)'}
              </button>
            </div>

            {providers?.providers.dev_local && (
              <div className="border-t border-[var(--ab-border)] pt-5">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-[10px] font-semibold uppercase tracking-[1.6px] text-[var(--ab-ink-muted)]">
                    LOCAL WORKSPACE ACCOUNTS
                  </span>
                  <span className="text-[11px] text-[var(--ab-ink-faint)]">Maharashtra · IST</span>
                </div>

                <div className="space-y-2 mb-4">
                  {providers.dev_allowlist_preview.map((u) => (
                    <button
                      key={u.email}
                      type="button"
                      onClick={() => signInDev(u.email)}
                      disabled={loadingEmail !== null}
                      className="w-full flex items-center justify-between rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] hover:bg-[var(--ab-canvas)] hover:border-[var(--ab-accent)] px-3.5 py-2.5 text-left transition cursor-pointer"
                    >
                      <div>
                        <div className="text-[13px] font-semibold text-[var(--ab-ink)]">{u.name}</div>
                        <div className="text-[11px] text-[var(--ab-ink-muted)]">{u.email}</div>
                      </div>
                      <StatusPill
                        label={loadingEmail === u.email ? 'Signing in…' : u.role}
                        tone={u.role === 'admin' ? 'positive' : u.role === 'planner' ? 'review' : 'neutral'}
                      />
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (customEmail.trim()) signInDev(customEmail.trim());
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="email"
                    value={customEmail}
                    onChange={(e) => setCustomEmail(e.target.value)}
                    placeholder="Test allowlist check (e.g. outsider@example.com)"
                    className="flex-1 rounded-[6px] border border-[var(--ab-border)] bg-[var(--ab-surface-subtle)] px-3 py-2 text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-faint)] focus:outline-none focus:border-[var(--ab-accent)]"
                  />
                  <button
                    type="submit"
                    disabled={!customEmail.trim() || loadingEmail !== null}
                    className="rounded-[6px] bg-[var(--ab-btn-primary-bg)] px-4 py-2 text-[12px] font-semibold text-[var(--ab-btn-primary-text)] hover:bg-[var(--ab-btn-primary-hover)] disabled:opacity-50 transition cursor-pointer"
                  >
                    Verify
                  </button>
                </form>
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-[var(--ab-border)] flex items-center justify-between text-[11px] text-[var(--ab-ink-muted)]">
            <Link to="/submit" className="font-semibold text-[var(--ab-ink)] hover:underline">
              Organizer Event Submit Form ↗
            </Link>
            <Link to="/legal" className="hover:text-[var(--ab-ink)]">
              Privacy & DPDP Act 2023
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
