import { useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { CalendarClock, LogOut, Menu, Moon, Sun, X } from 'lucide-react';
import { getNavItemsForRole } from '@/app/navigation';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DemoBanner } from '@/components/layout/DemoBanner';
import { SiteFooter } from '@/components/layout/SiteFooter';
import { ZoneBar } from '@/components/layout/ZoneBar';
import { useAuth } from '@/features/auth/AuthContext';
import { useAccessRequestSummary } from '@/hooks/useAccessRequests';
import { useSettings } from '@/hooks/useSettings';
import { ROLE_LABELS } from '@/lib/rbac';
import { applyDarkMode, isDarkModeActive } from '@/lib/theme';
import { cn } from '@/lib/utils';

/** Pending access requests next to the nav label (admins only); nothing when there are none. */
function NavCountBadge({ kind }: { kind: 'accessRequests' }) {
  const { token, user } = useAuth();
  const isAdmin = user?.role === 'FOUNDER' || user?.role === 'CO_FOUNDER';
  const { data } = useAccessRequestSummary(token, kind === 'accessRequests' && isAdmin);
  const n = data?.pending ?? 0;
  if (!n) return null;
  return (
    <span
      className="ml-auto inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold leading-5 text-white"
      aria-label={`${n} pending`}
    >
      {n > 99 ? '99+' : n}
    </span>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, token, logout } = useAuth();
  const { data: settings } = useSettings(token);
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(isDarkModeActive);

  if (!user) return null;

  const navItems = getNavItemsForRole(user.role, { foundersCanInterview: settings?.foundersCanInterview });
  const mobileBottomItems = navItems.slice(0, 4);

  function toggleTheme() {
    const next = !darkMode;
    setDarkMode(next);
    applyDarkMode(next);
  }

  async function handleLogout() {
    await logout();
    navigate('/login', { replace: true });
  }

  return (
    <div className="min-h-screen bg-surface text-ink">
      <DemoBanner />

      <div className="flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside
          aria-label="Primary sidebar navigation"
          className="hidden w-64 shrink-0 flex-col border-r border-border bg-surface-elevated md:flex"
        >
          <div className="flex items-center gap-2.5 border-b border-border px-5 py-4">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white">
              <CalendarClock className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-ink">Mentorship Ops</p>
              <p className="truncate text-xs text-ink-muted">Saturday Interviews</p>
            </div>
          </div>

          <nav className="flex-1 space-y-1 p-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/admin' || item.to === '/interviewer' || item.to === '/candidate'}
                  className={({ isActive }) =>
                    cn(
                      'flex min-h-[44px] items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                        : 'text-ink-muted hover:bg-surface-muted hover:text-ink',
                    )
                  }
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </span>
                  {item.badge && <NavCountBadge kind={item.badge} />}
                </NavLink>
              );
            })}
          </nav>

          <div className="border-t border-border p-4">
            <div className="mb-3">
              <p className="truncate text-sm font-semibold text-ink">{user.fullName}</p>
              <p className="truncate text-xs text-ink-muted">{user.email}</p>
              <div className="mt-1.5">
                <Badge tone="brand">{ROLE_LABELS[user.role]}</Badge>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                className="flex-1"
                onClick={handleLogout}
                leftIcon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                Sign out
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                onClick={toggleTheme}
              >
                {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
            </div>
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Mobile Top Bar */}
          <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border bg-surface-elevated/95 px-4 py-3 backdrop-blur md:hidden">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-white">
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
              </div>
              <span className="text-sm font-bold text-ink">Mentorship Ops</span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
                onClick={toggleTheme}
              >
                {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen((v) => !v)}
              >
                {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
              </Button>
            </div>
          </header>

          {/* Mobile Drawer Menu */}
          {mobileMenuOpen && (
            <div className="border-b border-border bg-surface-elevated p-4 md:hidden">
              <div className="mb-3 flex items-center justify-between border-b border-border pb-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink">{user.fullName}</p>
                  <p className="truncate text-xs text-ink-muted">{user.email}</p>
                </div>
                <Badge tone="brand">{ROLE_LABELS[user.role]}</Badge>
              </div>
              <nav aria-label="Mobile menu" className="space-y-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.to === '/admin' || item.to === '/interviewer' || item.to === '/candidate'}
                      onClick={() => setMobileMenuOpen(false)}
                      className={({ isActive }) =>
                        cn(
                          'flex min-h-[44px] items-center justify-between rounded-lg px-3 py-2 text-sm font-medium',
                          isActive
                            ? 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200'
                            : 'text-ink-muted hover:bg-surface-muted hover:text-ink',
                        )
                      }
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4" aria-hidden="true" />
                        <span>{item.label}</span>
                      </span>
                      {item.badge && <NavCountBadge kind={item.badge} />}
                    </NavLink>
                  );
                })}
              </nav>
              <Button
                variant="secondary"
                className="mt-3 w-full"
                onClick={handleLogout}
                leftIcon={<LogOut className="h-4 w-4" aria-hidden="true" />}
              >
                Sign out
              </Button>
            </div>
          )}

          {/* Which zone the times are in, with the IST switch */}
          <div className="border-b border-border bg-surface-elevated/60 px-4 py-2 md:px-8">
            <ZoneBar className="mx-auto w-full max-w-6xl" />
          </div>

          {/* Page Content */}
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 pb-24 md:px-8 md:pb-8">{children}</main>
          <SiteFooter className="pb-24 md:pb-5" />
        </div>
      </div>

      {/* Mobile Bottom Tab Bar */}
      <nav
        aria-label="Mobile bottom navigation"
        className="pb-safe fixed inset-x-0 bottom-0 z-20 flex border-t border-border bg-surface-elevated md:hidden"
      >
        {mobileBottomItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/admin' || item.to === '/interviewer' || item.to === '/candidate'}
              className={({ isActive }) =>
                cn(
                  'flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[11px] font-medium',
                  isActive ? 'text-brand-600 dark:text-brand-300' : 'text-ink-muted',
                )
              }
            >
              <Icon className="h-5 w-5" aria-hidden="true" />
              <span className="truncate max-w-full">{item.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
