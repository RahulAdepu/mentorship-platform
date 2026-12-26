import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  KeyRound,
  Mail,
  MailCheck,
  PauseCircle,
  Send,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { LoadingState } from '@/components/feedback/States';
import { useDisplayZone } from '@/hooks/useDisplayZone';
import { formatDate, formatDateTime } from '@/lib/datetime';
import { friendlyMessage } from '@/lib/errorMessages';
import { isValidEmail, isValidOtp } from '@/lib/validators';
import { apiClient, isLocalDevAdapter } from '@/services/apiClient';
import type { AccessRequestStatusDTO } from '@/services/contract';
import { validatePersonName } from '../../../shared/identity';
import { ACCESS_MESSAGE_MAX, charCount, sanitizePlainText } from '../../../shared/access-requests';

type Step = 'loading' | 'email' | 'code' | 'status' | 'edit' | 'sent';

const SOURCE_LABEL = { GOOGLE: 'Verified with Google', EMAIL_CODE: 'Verified by email code' } as const;

/**
 * "Request access" on the login page (docs/ACCESS_REQUESTS.md). Only a verified email can ask: the
 * Google callback (verified but unknown address) or a one-time code proves it, and the Worker keeps
 * that proof in an HttpOnly cookie. Every state the requester can be in has its own screen.
 */
export function RequestAccessPanel({
  initialEmail = '',
  fromGoogle = false,
  onBack,
}: {
  initialEmail?: string;
  /** Came back from Google with a verified, unknown address: start from the server's status. */
  fromGoogle?: boolean;
  onBack: () => void;
}) {
  const [step, setStep] = useState<Step>(fromGoogle ? 'loading' : 'email');
  const [status, setStatus] = useState<AccessRequestStatusDTO | null>(null);
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!fromGoogle) return;
    let active = true;
    apiClient.getAccessRequestStatus().then((res) => {
      if (!active) return;
      if (!res.ok) {
        setError(friendlyMessage(res.error.code, res.error.message));
        setStep('email');
        return;
      }
      showStatus(res.data);
    });
    return () => {
      active = false;
    };
  }, [fromGoogle]);

  function showStatus(next: AccessRequestStatusDTO) {
    setStatus(next);
    // The proof expired or was never set (e.g. reload after 15 minutes): verify by email instead.
    setStep(next.state === 'NEEDS_VERIFICATION' ? 'email' : 'status');
  }

  async function sendCode(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isValidEmail(email)) {
      setError('Please enter a valid email address.');
      return;
    }
    setBusy(true);
    const res = await apiClient.requestAccessCode({ email });
    setBusy(false);
    if (!res.ok) {
      setError(friendlyMessage(res.error.code, res.error.message));
      return;
    }
    setDevCode(res.data.devPreviewCode ?? null);
    setCode('');
    setStep('code');
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!isValidOtp(code)) {
      setError('Enter the 6-digit code from the email.');
      return;
    }
    setBusy(true);
    const res = await apiClient.verifyAccessCode({ email, code });
    setBusy(false);
    if (!res.ok) {
      setError(friendlyMessage(res.error.code, res.error.message));
      return;
    }
    showStatus(res.data);
  }

  const header = (
    <div className="mb-4 flex items-start gap-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200">
        <UserPlus className="h-5 w-5" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <h2 id="request-access-title" className="text-base font-semibold text-ink">
          Request access
        </h2>
        <p className="text-sm text-ink-muted">An administrator reviews every request.</p>
      </div>
    </div>
  );

  const back = (
    <Button
      type="button"
      variant="ghost"
      className="w-full"
      onClick={onBack}
      leftIcon={<ArrowLeft className="h-4 w-4" aria-hidden="true" />}
    >
      Back to sign in
    </Button>
  );

  return (
    <section aria-labelledby="request-access-title" className="space-y-4">
      {header}
      {error && <Alert tone="error">{error}</Alert>}

      {step === 'loading' && <LoadingState label="Checking your request..." />}

      {step === 'email' && (
        <form onSubmit={sendCode} className="space-y-4" noValidate>
          <p className="text-sm text-ink-muted">
            First, confirm that this email is yours. We&apos;ll send a one-time code to it.
          </p>
          <Input
            label="Your email address"
            type="email"
            name="request-email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <Button
            type="submit"
            className="w-full"
            isLoading={busy}
            leftIcon={<Mail className="h-4 w-4" aria-hidden="true" />}
          >
            Email me a code
          </Button>
          {back}
        </form>
      )}

      {step === 'code' && (
        <form onSubmit={verify} className="space-y-4" noValidate>
          <Alert tone="info" title="Check your email">
            If <strong>{email}</strong> can request access, a 6-digit code is on its way. Already have an account?
            We&apos;ve emailed you instead: just sign in.
          </Alert>
          {isLocalDevAdapter && devCode && (
            <Alert tone="warning" title="Local Dev Code Preview">
              Use code <strong className="font-mono tracking-widest">{devCode}</strong> (never shown when using the real
              API).
            </Alert>
          )}
          <Input
            label="6-digit code from the email"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="123456"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
          />
          <Button
            type="submit"
            className="w-full"
            isLoading={busy}
            leftIcon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
          >
            Confirm email
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => {
              setStep('email');
              setError(null);
            }}
          >
            Use a different email
          </Button>
        </form>
      )}

      {(step === 'status' || step === 'edit') && status && (
        <StatusView
          status={status}
          editing={step === 'edit'}
          onEdit={() => setStep('edit')}
          onCancelEdit={() => setStep('status')}
          onSubmitted={(next, wasNew) => {
            setStatus(next);
            setStep(next.state === 'PENDING' && wasNew ? 'sent' : 'status');
          }}
          back={back}
        />
      )}

      {step === 'sent' && (
        <Outcome
          tone="success"
          icon={<CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
          title="Request sent"
          text="You'll get an email when an administrator reviews it."
        >
          {back}
        </Outcome>
      )}
    </section>
  );
}

function Outcome({
  tone,
  icon,
  title,
  text,
  children,
}: {
  tone: 'success' | 'info' | 'warning' | 'danger';
  icon: ReactNode;
  title: string;
  text: ReactNode;
  children?: ReactNode;
}) {
  const ring = {
    success: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300',
    info: 'bg-brand-50 text-brand-700 dark:bg-brand-900/40 dark:text-brand-200',
    warning: 'bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300',
    danger: 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300',
  }[tone];
  return (
    <div className="space-y-4" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3 rounded-xl border border-border bg-surface-muted/40 px-4 py-6 text-center">
        <div className={`flex h-12 w-12 items-center justify-center rounded-full ${ring}`}>{icon}</div>
        <h3 className="text-lg font-semibold text-ink">{title}</h3>
        <div className="max-w-sm text-sm text-ink-muted">{text}</div>
      </div>
      {children}
    </div>
  );
}

function StatusView({
  status,
  editing,
  onEdit,
  onCancelEdit,
  onSubmitted,
  back,
}: {
  status: AccessRequestStatusDTO;
  editing: boolean;
  onEdit: () => void;
  onCancelEdit: () => void;
  onSubmitted: (next: AccessRequestStatusDTO, wasNew: boolean) => void;
  back: ReactNode;
}) {
  const { zone } = useDisplayZone();

  if (status.state === 'FORM' || editing) {
    return (
      <RequestForm
        status={status}
        onSubmitted={onSubmitted}
        onCancel={editing ? onCancelEdit : undefined}
        back={editing ? null : back}
      />
    );
  }
  switch (status.state) {
    case 'PENDING':
      return (
        <Outcome
          tone="info"
          icon={<Clock className="h-6 w-6" aria-hidden="true" />}
          title="Your request is waiting for review"
          text={
            <>
              {status.submittedAt && <>Sent {formatDateTime(status.submittedAt, zone)}. </>}
              We&apos;ll email <strong className="text-ink">{status.email}</strong> as soon as an administrator decides.
            </>
          }
        >
          <Button variant="secondary" className="w-full" onClick={onEdit}>
            Update my message
          </Button>
          {back}
        </Outcome>
      );
    case 'DENIED':
      return (
        <Outcome
          tone="danger"
          icon={<XCircle className="h-6 w-6" aria-hidden="true" />}
          title={
            status.decidedAt
              ? `Your request was declined on ${formatDate(status.decidedAt, zone)}`
              : 'Your request was declined'
          }
          text={
            <>
              {status.decisionNote && (
                <span className="mb-2 block whitespace-pre-line rounded-lg border border-border bg-surface-elevated px-3 py-2 text-left text-ink">
                  {status.decisionNote}
                </span>
              )}
              {status.retryAfter ? (
                <>You can send a new request after {formatDate(status.retryAfter, zone)}.</>
              ) : (
                <>You can send a new request later.</>
              )}
            </>
          }
        >
          {back}
        </Outcome>
      );
    case 'CLOSED':
      return (
        <Outcome
          tone="warning"
          icon={<PauseCircle className="h-6 w-6" aria-hidden="true" />}
          title="Not accepting requests right now"
          text="We have more requests than we can review at the moment. Please try again in a few days."
        >
          {back}
        </Outcome>
      );
    case 'REGISTERED':
      return (
        <Outcome
          tone="success"
          icon={<MailCheck className="h-6 w-6" aria-hidden="true" />}
          title="You already have an account"
          text={
            <>
              <strong className="text-ink">{status.email}</strong> is on the platform. Sign in with it. If you
              can&apos;t, contact an administrator.
            </>
          }
        >
          {back}
        </Outcome>
      );
    case 'OPEN':
      return (
        <Outcome
          tone="success"
          icon={<CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
          title="No request needed"
          text="Anyone can join right now: sign in with your email to create your account."
        >
          {back}
        </Outcome>
      );
    default:
      return null;
  }
}

function RequestForm({
  status,
  onSubmitted,
  onCancel,
  back,
}: {
  status: AccessRequestStatusDTO;
  onSubmitted: (next: AccessRequestStatusDTO, wasNew: boolean) => void;
  onCancel?: () => void;
  back: ReactNode;
}) {
  const [fullName, setFullName] = useState(status.fullName);
  const [message, setMessage] = useState(status.message);
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const shownAt = useRef(Date.now());
  const wasPending = status.state === 'PENDING';
  const length = charCount(sanitizePlainText(message, Number.POSITIVE_INFINITY));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const name = validatePersonName(fullName, 'Full name');
    setNameError(name.ok ? undefined : name.message);
    if (!name.ok) return;
    if (length > ACCESS_MESSAGE_MAX) {
      setError(`Keep the message under ${ACCESS_MESSAGE_MAX} characters.`);
      return;
    }
    if (!consent) {
      setError('Please confirm the consent checkbox.');
      return;
    }
    if (status.turnstileSiteKey && !turnstileToken) {
      setError('Please complete the check above the button.');
      return;
    }
    setBusy(true);
    // The server ignores requests sent faster than a person could fill the form; wait out the rest.
    const wait = status.minFillSeconds * 1000 + 250 - (Date.now() - shownAt.current);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const res = await apiClient.submitAccessRequest({
      fullName: name.value,
      message,
      consent,
      website,
      ...(turnstileToken ? { turnstileToken } : {}),
    });
    setBusy(false);
    if (!res.ok) {
      setError(friendlyMessage(res.error.code, res.error.message));
      return;
    }
    onSubmitted(res.data, !wasPending);
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="rounded-lg border border-border bg-surface-muted/40 px-3 py-2">
        <p className="text-xs text-ink-muted">Requesting access for</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 break-all text-sm font-medium text-ink">{status.email}</span>
          {status.source && <Badge tone="success">{SOURCE_LABEL[status.source]}</Badge>}
        </div>
      </div>
      <Input
        label="Full name"
        name="fullName"
        autoComplete="name"
        value={fullName}
        onChange={(e) => setFullName(e.target.value)}
        error={nameError}
        required
      />
      <div className="space-y-1">
        <Textarea
          label="Message for the team (optional)"
          name="message"
          rows={4}
          placeholder="A line about you and why you'd like to join"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          hint="Plain text, up to 500 characters."
        />
        <p
          className={`text-right text-xs tabular-nums ${length > ACCESS_MESSAGE_MAX ? 'text-red-600' : 'text-ink-muted'}`}
        >
          {length}/{ACCESS_MESSAGE_MAX}
        </p>
      </div>
      <p className="text-xs text-ink-muted">
        You&apos;re requesting candidate access. Administrators assign staff roles.
      </p>
      {/* Honeypot: hidden from people and screen readers; bots that fill every field give themselves away. */}
      <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
        <label>
          Website
          <input
            type="text"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </label>
      </div>
      <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-ink">
        <input
          type="checkbox"
          className="mt-0.5 h-5 w-5 shrink-0 rounded border-border accent-brand-600"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
        />
        <span>
          I agree that administrators may see my name, email and message to review this request, and to the{' '}
          {/* New tab, so the half-filled request is not lost. */}
          <a
            href="#/legal/terms"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
          >
            Terms of Service
          </a>{' '}
          and{' '}
          <a
            href="#/legal/privacy"
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
          >
            Privacy Policy
          </a>
          .
        </span>
      </label>
      {status.turnstileSiteKey && <Turnstile siteKey={status.turnstileSiteKey} onToken={setTurnstileToken} />}
      <Button
        type="submit"
        className="w-full"
        isLoading={busy}
        leftIcon={<Send className="h-4 w-4" aria-hidden="true" />}
      >
        {wasPending ? 'Update request' : 'Send request'}
      </Button>
      {onCancel && (
        <Button type="button" variant="ghost" className="w-full" onClick={onCancel}>
          Cancel
        </Button>
      )}
      {back}
    </form>
  );
}

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: { sitekey: string; callback: (token: string) => void; 'expired-callback': () => void },
      ) => string;
      remove: (id: string) => void;
    };
  }
}

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

/** Cloudflare Turnstile, only when the Worker reports a site key (see docs/ACCESS_REQUESTS.md for the CSP). */
function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (token: string | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let widget: string | null = null;
    let cancelled = false;
    const mount = () => {
      if (cancelled || !box.current || !window.turnstile) return;
      widget = window.turnstile.render(box.current, {
        sitekey: siteKey,
        callback: (token) => onToken(token),
        'expired-callback': () => onToken(null),
      });
    };
    if (window.turnstile) mount();
    else {
      let script = document.querySelector<HTMLScriptElement>(`script[src="${TURNSTILE_SRC}"]`);
      if (!script) {
        script = document.createElement('script');
        script.src = TURNSTILE_SRC;
        script.async = true;
        document.head.appendChild(script);
      }
      script.addEventListener('load', mount);
    }
    return () => {
      cancelled = true;
      if (widget && window.turnstile) window.turnstile.remove(widget);
    };
  }, [siteKey, onToken]);
  return <div ref={box} className="flex justify-center" />;
}
