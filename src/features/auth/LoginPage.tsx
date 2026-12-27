import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarClock, KeyRound, Mail, ShieldCheck, UserPlus } from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { DemoBanner } from '@/components/layout/DemoBanner';
import { useAuth } from '@/features/auth/AuthContext';
import { getHomeRouteForRole, ROLE_LABELS } from '@/lib/rbac';
import { friendlyMessage } from '@/lib/errorMessages';
import { isValidEmail, isValidOtp } from '@/lib/validators';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { isLocalDevAdapter } from '@/services/apiClient';
import { DEMO_ACCOUNTS } from '@/services/adapters/localDevAdapter';
import { googleErrorMessage, useGoogleEnabled } from '@/features/auth/googleSignIn';
import { GoogleSignInButton } from '@/features/auth/GoogleSignInButton';
import { RequestAccessPanel } from '@/features/auth/RequestAccessPanel';

export function LoginPage() {
  const { requestOtp, verifyOtp } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const googleEnabled = useGoogleEnabled();
  const returnTo = (location.state as { from?: string } | null)?.from ?? null;

  const [step, setStep] = useState<'email' | 'otp'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [devPreviewCode, setDevPreviewCode] = useState<string | null>(null);
  // A failed Google sign-in comes back as /#/login?error=<code>.
  const [error, setError] = useState<string | null>(() => googleErrorMessage(searchParams.get('error')));
  const [submitting, setSubmitting] = useState(false);
  // Google sends a verified but unknown address back as ?error=not_registered&request=1.
  const [fromGoogleRequest] = useState(
    () => searchParams.get('error') === 'not_registered' && searchParams.get('request') === '1',
  );
  const [mode, setMode] = useState<'signin' | 'request'>(fromGoogleRequest ? 'request' : 'signin');
  const [requestKey, setRequestKey] = useState(0);

  function openRequest() {
    setError(null);
    setRequestKey((k) => k + 1);
    setMode('request');
  }

  const { label: zoneLabel, showIst } = useDisplayZone();

  // Drop ?error= from the address bar once shown, so a reload does not repeat it.
  useEffect(() => {
    if (searchParams.has('error')) setSearchParams({}, { replace: true, state: location.state });
  }, [searchParams, setSearchParams, location.state]);

  async function handleRequestOtp(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!isValidEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }

    setSubmitting(true);
    const result = await requestOtp(email);
    setSubmitting(false);

    if (!result.ok) {
      setError(friendlyMessage(result.error.code, result.error.message));
      return;
    }

    setDevPreviewCode(result.data.devPreviewCode ?? null);
    setCode('');
    setStep('otp');
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!isValidOtp(code)) {
      setError('Enter the 6-digit numeric code sent to your email.');
      return;
    }

    setSubmitting(true);
    const result = await verifyOtp(email, code);
    setSubmitting(false);

    if (!result.ok) {
      setError(friendlyMessage(result.error.code, result.error.message));
      return;
    }

    navigate(getHomeRouteForRole(result.data.user.role), { replace: true });
  }

  return (
    <div className="min-h-screen bg-surface">
      <DemoBanner />
      <main className="mx-auto flex min-h-[calc(100vh-44px)] max-w-md flex-col justify-center px-4 py-10">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-600 text-white shadow-card">
            <CalendarClock className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink md:text-3xl">Mentorship Interview Platform</h1>
          <p className="mt-1 text-sm text-ink-muted">
            Saturday interviews · 9 AM–8 PM IST
            {!showIst && <> · Times shown in {zoneLabel}</>}
          </p>
        </div>

        {mode === 'request' ? (
          <Card>
            {error && (
              <div className="mb-4">
                <Alert tone="info">{error}</Alert>
              </div>
            )}
            <RequestAccessPanel
              key={requestKey}
              initialEmail={email}
              fromGoogle={fromGoogleRequest && requestKey === 0}
              onBack={() => {
                setError(null);
                setStep('email');
                setMode('signin');
              }}
            />
          </Card>
        ) : (
          <Card>
            <div className="mb-4 flex items-center gap-2 text-sm font-medium text-ink">
              <ShieldCheck className="h-4 w-4 text-brand-600" aria-hidden="true" />
              <span>Passwordless email verification</span>
            </div>

            {error && (
              <div className="mb-4">
                <Alert tone="error">{error}</Alert>
              </div>
            )}

            {step === 'email' && googleEnabled && (
              <div className="mb-4">
                <GoogleSignInButton next={returnTo} />
                <div className="mt-4 flex items-center gap-3" role="separator" aria-label="or">
                  <span className="h-px flex-1 bg-border" />
                  <span className="text-xs uppercase tracking-wide text-ink-muted">or</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              </div>
            )}

            {step === 'email' ? (
              <form onSubmit={handleRequestOtp} className="space-y-4" noValidate>
                <Input
                  label="Email address"
                  type="email"
                  name="email"
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  hint="We will send a one-time 6-digit code. Only verified accounts can access portals."
                  required
                />
                <Button
                  type="submit"
                  className="w-full"
                  isLoading={submitting}
                  leftIcon={<Mail className="h-4 w-4" aria-hidden="true" />}
                >
                  Send verification code
                </Button>
                <div className="flex flex-col items-center gap-1 border-t border-border pt-4 text-center">
                  <p className="text-sm text-ink-muted">Not on the platform yet?</p>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={openRequest}
                    leftIcon={<UserPlus className="h-4 w-4" aria-hidden="true" />}
                  >
                    Request access
                  </Button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} className="space-y-4" noValidate>
                <Alert tone="info" title="Check your email">
                  A 6-digit verification code was issued for <strong>{email}</strong>.
                </Alert>

                {isLocalDevAdapter && devPreviewCode && (
                  <Alert tone="warning" title="Local dev OTP preview">
                    Use code <strong className="font-mono tracking-widest">{devPreviewCode}</strong> (never shown when
                    using the real API).
                  </Alert>
                )}

                <Input
                  label="6-digit verification code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />

                <div className="flex flex-col gap-2">
                  <Button
                    type="submit"
                    className="w-full"
                    isLoading={submitting}
                    leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
                  >
                    Verify &amp; sign in
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setStep('email');
                      setError(null);
                      setDevPreviewCode(null);
                    }}
                  >
                    Use a different email
                  </Button>
                </div>
                <p className="text-center text-xs text-ink-muted">
                  No code after a few minutes? If you&apos;re new here,{' '}
                  <button
                    type="button"
                    onClick={openRequest}
                    className="font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800 dark:text-brand-300"
                  >
                    request access
                  </button>{' '}
                  instead.
                </p>
              </form>
            )}
          </Card>
        )}

        {mode === 'signin' && (
          <p className="mt-4 text-center text-xs text-ink-muted">
            By continuing you agree to the{' '}
            <Link to="/legal/terms" className="font-medium underline underline-offset-2 hover:text-ink">
              Terms of Service
            </Link>{' '}
            and{' '}
            <Link to="/legal/privacy" className="font-medium underline underline-offset-2 hover:text-ink">
              Privacy Policy
            </Link>
            .
          </p>
        )}

        {isLocalDevAdapter && (
          <Card className="mt-4 bg-surface-muted/60">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">
              Local dev sample accounts
            </p>
            <div className="grid grid-cols-1 gap-2">
              {DEMO_ACCOUNTS.map((acct) => (
                <button
                  key={acct.email}
                  type="button"
                  onClick={() => {
                    setEmail(acct.email);
                    setStep('email');
                    setError(null);
                  }}
                  className="flex min-h-[44px] items-center justify-between rounded-lg border border-border bg-surface-elevated px-3 py-2 text-left text-xs transition-colors hover:border-brand-400"
                >
                  <span className="truncate font-medium text-ink">{acct.email}</span>
                  <Badge tone="brand">{ROLE_LABELS[acct.role]}</Badge>
                </button>
              ))}
            </div>
          </Card>
        )}
      </main>
    </div>
  );
}
