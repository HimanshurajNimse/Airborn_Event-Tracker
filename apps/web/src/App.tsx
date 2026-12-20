import { Menu, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { getInitials } from './components/Badges';
import { apiFetch, setCsrfToken, type ApiUser } from './lib/api';
import { ThemeToggleButton } from './lib/theme';
import { AdminPage } from './pages/AdminPage';
import { DashboardPage } from './pages/DashboardPage';
import { EventDetailPage } from './pages/EventDetailPage';
import { EventsPage } from './pages/EventsPage';
import { LoginPage } from './pages/LoginPage';
import { LegalDpdpPage, PhaseModulePreviewPage } from './pages/PreferencesPage';
import { SourcesPage } from './pages/SourcesPage';
import { SponsorshipPage } from './pages/SponsorshipPage';

interface NavEntry {
  to: string;
  label: string;
  icon: string;
  activeIcon?: string;
}

const WORKSPACE_LINKS: NavEntry[] = [
  {
    to: '/',
    label: 'Overview',
    icon: '/assets/icon-overview.svg',
    activeIcon: '/assets/icon-overview-active.svg',
  },
  {
    to: '/events',
    label: 'Discover events',
    icon: '/assets/icon-discover.svg',
    activeIcon: '/assets/icon-discover-active.svg',
  },
  {
    to: '/sponsorship',
    label: 'Sponsorship intel',
    icon: '/assets/icon-sponsor.svg',
  },
  {
    to: '/pipeline',
    label: 'Pipeline',
    icon: '/assets/icon-pipeline.svg',
  },
  {
    to: '/assistant',
    label: 'Research assistant',
    icon: '/assets/icon-research.svg',
  },
];

const ADMIN_LINKS: NavEntry[] = [
  {
    to: '/sources',
    label: 'Data sources',
    icon: '/assets/icon-data.svg',
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: '/assets/icon-settings.svg',
  },
];

function resolveBreadcrumb(pathname: string): string {
  if (pathname === '/') return 'Overview';
  if (pathname === '/events') return 'Discover events';
  if (pathname.startsWith('/events/')) return 'Event profile';
  if (pathname.startsWith('/sponsorship')) return 'Sponsorship intel';
  if (pathname.startsWith('/pipeline')) return 'Pipeline';
  if (pathname.startsWith('/assistant')) return 'Research assistant';
  if (pathname.startsWith('/sources')) return 'Data sources';
  if (pathname.startsWith('/settings') || pathname.startsWith('/admin') || pathname.startsWith('/preferences')) {
    return 'Settings';
  }
  if (pathname.startsWith('/submissions')) return 'Submissions';
  return 'Overview';
}

function SidebarNavLink({
  item,
  onClick,
}: {
  item: NavEntry;
  onClick: () => void;
}) {
  return (
    <NavLink
      to={item.to}
      end={item.to === '/'}
      onClick={onClick}
      className={({ isActive }) =>
        `flex items-center gap-[10px] px-[9px] py-[11px] rounded-[5px] text-[13px] leading-[18px] transition w-full ${
          isActive
            ? 'bg-[var(--ab-sidebar-active)] text-white font-semibold'
            : 'text-[#DBDDD4] font-normal hover:bg-[var(--ab-sidebar-card)] hover:text-white'
        }`
      }
    >
      {({ isActive }) => (
        <>
          <img
            src={isActive && item.activeIcon ? item.activeIcon : item.icon}
            alt=""
            width={17}
            height={17}
            className="w-[17px] h-[17px] shrink-0"
          />
          <span className="flex-1 truncate">{item.label}</span>
          {isActive && <span className="text-[#CCD6B7] text-[14px] font-semibold leading-none">•</span>}
        </>
      )}
    </NavLink>
  );
}

function AuthenticatedShell({ user, onLogout }: { user: ApiUser; onLogout: () => void }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toolbarQuery, setToolbarQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function handleToolbarSearch(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = toolbarQuery.trim();
    navigate(trimmed ? `/events?q=${encodeURIComponent(trimmed)}` : '/events');
  }

  const breadcrumbTitle = resolveBreadcrumb(location.pathname);

  return (
    <div className="min-h-screen bg-[var(--ab-canvas)] text-[var(--ab-ink)] flex">
      {/* Left Workspace Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-[232px] bg-[var(--ab-sidebar)] border-r border-transparent dark:border-[var(--ab-border)] flex flex-col justify-between px-[16px] pt-[26px] pb-[18px] transition-transform lg:static lg:translate-x-0 shrink-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="space-y-[28px]">
          {/* Brand Lockup */}
          <div className="px-[9px] flex items-start justify-between">
            <Link to="/" onClick={() => setMobileOpen(false)} className="space-y-[9px] block">
              <img
                src="/assets/airborn-logo.png"
                alt="AIRBORN"
                width={71}
                height={40}
                className="w-[71px] h-[40px] object-contain"
              />
              <p className="text-[10px] font-semibold leading-[14px] tracking-[2px] text-[#C8CCB9]">
                EVENT INTELLIGENCE
              </p>
            </Link>
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="lg:hidden text-[#DBDDD4] p-1"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Workspace & Administration Groups */}
          <nav className="flex flex-col gap-[4px]">
            <div className="px-[10px] pb-[8px]">
              <p className="text-[10px] font-semibold leading-[14px] tracking-[1.6px] text-[#B9BEAF]">
                WORKSPACE
              </p>
            </div>
            {WORKSPACE_LINKS.map((item) => (
              <SidebarNavLink key={item.to} item={item} onClick={() => setMobileOpen(false)} />
            ))}

            <div className="px-[10px] pt-[21px] pb-[8px]">
              <p className="text-[10px] font-semibold leading-[14px] tracking-[1.6px] text-[#B9BEAF]">
                ADMINISTRATION
              </p>
            </div>
            {ADMIN_LINKS.map((item) => (
              <SidebarNavLink key={item.to} item={item} onClick={() => setMobileOpen(false)} />
            ))}
          </nav>
        </div>

        {/* Bottom Workspace Account Card */}
        <div className="bg-[var(--ab-sidebar-card)] rounded-[5px] px-[10px] py-[12px] space-y-2 text-[11px] leading-[15px] mt-6">
          <div className="font-semibold text-[#D8DCCB] truncate">● &nbsp;{user.name}</div>
          <div className="text-[#BDC3B5]">Maharashtra · IST · {user.role}</div>
          <div className="pt-1 border-t border-[var(--ab-sidebar-active)] flex items-center justify-between text-[11px]">
            <Link to="/legal" className="text-[#BDC3B5] hover:text-white transition">
              DPDP & Legal
            </Link>
            <button
              type="button"
              onClick={onLogout}
              className="text-[#D8CBB3] hover:text-white font-semibold transition cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Workspace Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Workspace Toolbar */}
        <header className="bg-[var(--ab-toolbar)] border-b border-[var(--ab-border-control)] px-[20px] sm:px-[34px] py-[13px] flex items-center justify-between gap-4">
          <div className="flex items-center gap-[8px] min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden text-[var(--ab-ink)] mr-1"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <Link to="/" className="text-[12px] text-[var(--ab-ink-muted)] hover:text-[var(--ab-ink)]">
              Workspace
            </Link>
            <img
              src="/assets/icon-breadcrumb-arrow.svg"
              alt=""
              width={13}
              height={13}
              className="w-[13px] h-[13px] shrink-0 dark:invert dark:opacity-75"
            />
            <span className="text-[12px] font-semibold text-[var(--ab-ink)] truncate">{breadcrumbTitle}</span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <form
              onSubmit={handleToolbarSearch}
              className="hidden sm:flex items-center gap-[8px] bg-[var(--ab-surface)] border border-[var(--ab-border-control)] rounded-[5px] px-[10px] py-[6px] focus-within:border-[var(--ab-accent)]"
            >
              <img
                src="/assets/icon-search.svg"
                alt=""
                width={15}
                height={15}
                className="w-[15px] h-[15px] shrink-0 dark:invert dark:opacity-75"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={toolbarQuery}
                onChange={(e) => setToolbarQuery(e.target.value)}
                placeholder="Search events"
                className="w-[110px] md:w-[150px] bg-transparent text-[12px] text-[var(--ab-ink)] placeholder:text-[var(--ab-ink-muted)] focus:outline-none"
              />
              <span className="text-[10px] font-semibold text-[var(--ab-ink-muted)]">⌘ K</span>
            </form>

            <ThemeToggleButton />

            <Link
              to="/settings"
              title={`${user.name} (${user.role})`}
              className="bg-[var(--ab-avatar-bg)] rounded-[5px] px-[8px] py-[6px] text-[11px] font-semibold text-[var(--ab-avatar-text)] hover:opacity-85 transition"
            >
              {getInitials(user.name)}
            </Link>
          </div>
        </header>

        {/* Page Content Container */}
        <main className="flex-1 px-[20px] sm:px-[34px] pt-[24px] pb-[32px] max-w-[1220px] w-full mx-auto">
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/events" element={<EventsPage />} />
            <Route path="/events/:id" element={<EventDetailPage user={user} />} />
            <Route path="/sources" element={<SourcesPage user={user} />} />
            <Route path="/settings" element={<AdminPage user={user} />} />
            <Route path="/admin" element={<Navigate to="/settings?tab=team" replace />} />
            <Route path="/preferences" element={<Navigate to="/settings?tab=workspace" replace />} />
            <Route path="/sponsorship" element={<SponsorshipPage user={user} />} />
            <Route
              path="/pipeline"
              element={
                <PhaseModulePreviewPage
                  eyebrow="PARTNERSHIPS  /  PIPELINE"
                  title="Sponsorship pipeline"
                  subtitle="Track outreach, decisions and next steps across the active partnership slate."
                  phase="Phase 4 Module — Paused Awaiting Approval"
                  summary="Kanban board across Shortlisted / Identified → Researching → Contacted → In talks → Proposal sent → Confirmed / Won, with pitch drafts and overdue Telegram alerts."
                />
              }
            />
            <Route
              path="/assistant"
              element={
                <PhaseModulePreviewPage
                  eyebrow="RESEARCH  /  ASSISTANT"
                  title="Research assistant"
                  subtitle="Ask about events, audiences and opportunities. Check the evidence behind each answer."
                  phase="Phase 5 Module — Paused Awaiting Approval"
                  summary="Three-tier cited research assistant: Tier 1 Deterministic D1 FTS5 citations (default at ₹0 with AI off), plus optional Vectorize semantic recall and Workers AI summaries."
                />
              }
            />
            <Route
              path="/submissions"
              element={
                <PhaseModulePreviewPage
                  eyebrow="INBOUND  /  MODERATION"
                  title="Organizer submissions"
                  subtitle="Moderate inbound events and sponsorship packages submitted by race directors."
                  phase="Phase 4 Module — Paused Awaiting Approval"
                  summary="Protected by Cloudflare Turnstile, honeypot trap, and rate limiting. Submissions never auto-publish without planner review."
                />
              }
            />
          </Routes>
        </main>
      </div>
    </div>
  );
}

export function App() {
  const [user, setUser] = useState<ApiUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    apiFetch<{ user: ApiUser; csrf_token: string }>('/api/v1/auth/me')
      .then((res) => {
        setCsrfToken(res.csrf_token);
        setUser(res.user);
      })
      .catch(() => {
        setUser(null);
      })
      .finally(() => setCheckingSession(false));
  }, []);

  async function handleLogout() {
    await apiFetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => {});
    setCsrfToken(null);
    setUser(null);
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/legal" element={<LegalDpdpPage />} />
        <Route
          path="/submit"
          element={
            <div className="min-h-screen bg-[var(--ab-canvas)] flex items-center justify-center p-6">
              <div className="max-w-2xl w-full">
                <PhaseModulePreviewPage
                  eyebrow="PUBLIC INBOUND  /  ORGANIZERS"
                  title="Submit an outdoor event"
                  subtitle="Share your event details and sponsorship prospectus with the AIRBORN partnerships team."
                  phase="Phase 4 Public Route"
                  summary="Protected by Cloudflare Turnstile anti-abuse, honeypot validation, rate limits, and DPDP Act 2023 business-contact consent."
                />
              </div>
            </div>
          }
        />
        <Route
          path="*"
          element={
            checkingSession ? (
              <div className="min-h-screen bg-[var(--ab-canvas)] flex items-center justify-center text-[13px] text-[var(--ab-ink-muted)]">
                Verifying workspace session…
              </div>
            ) : user ? (
              <AuthenticatedShell user={user} onLogout={handleLogout} />
            ) : (
              <LoginPage onAuthenticated={setUser} />
            )
          }
        />
      </Routes>
    </BrowserRouter>
  );
}
