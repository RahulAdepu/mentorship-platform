/**
 * Emails that are not about one booking or access request: sign-in and access-request codes, the
 * "you already have an account" notice, and the short generic notifications (invite, waitlist seat,
 * switch rejected, swap requested/declined, feedback ready, backup failed). Every one goes through the shared layout
 * (email-layout.ts). Wording rules are in docs/EMAILS.md.
 */
import { appLink, oneLine, renderEmail, type RenderedEmail } from './email-layout';

const OTP_MINUTES = 10;
const SIGN_OFF = 'See you inside,\nThe Mentorship Platform team';
const PROTECT =
  "For your protection: didn't ask for this? No worries, ignore this email. Nothing changes and nobody gets access.";

/** "27 Dec 2026, 01:15 UTC": when the code was requested (context for "was this me?"). */
function requestedAt(now: Date): string {
  const f = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  });
  return `${f.format(now)} UTC`;
}

/** "Hi Asha," when the name is known, else the address itself. */
const hi = (name: string | null | undefined, email: string) => `Hi ${oneLine(name || email, 120)},`;

/** Sign-in one-time code. Security email: shortest, code first, expiry and the safety line stay. */
export function renderOtpEmail(
  code: string,
  who: { email: string; name?: string | null },
  appUrl: string | null,
  now = new Date(),
): RenderedEmail {
  return renderEmail({
    subject: 'Your Mentorship Platform verification code',
    preheader: `Use it within ${OTP_MINUTES} minutes. It works once.`,
    heading: 'Here is your sign-in code',
    greeting: hi(who.name, who.email),
    intro: ['Enter this code on the sign-in page. This code expires in 10 minutes and works once.'],
    code: { label: 'Your one-time verification code is', value: code },
    rows: [['Requested', requestedAt(now)]],
    outro: [PROTECT],
    appUrl,
    reason: 'You are getting this email because someone asked to sign in to the Mentorship Platform with this address.',
  });
}

/** Code that confirms an email address before an access request. It can never sign anyone in. */
export function renderAccessCodeEmail(
  code: string,
  email: string,
  appUrl: string | null,
  now = new Date(),
): RenderedEmail {
  return renderEmail({
    subject: 'Confirm your email to request access',
    preheader: `One quick step, then your request goes to the team.`,
    heading: 'One quick check, then you are done',
    greeting: hi(null, email),
    intro: ['Enter this code on the sign-in page to confirm this email address. This code expires in 10 minutes.'],
    code: { label: 'Your access request code is', value: code },
    rows: [['Requested', requestedAt(now)]],
    note: 'This code only confirms your email. It cannot be used to sign in.',
    outro: [PROTECT],
    appUrl,
    reason: 'You are getting this email because someone asked for access to the Mentorship Platform with this address.',
  });
}

/** Someone requested access with an address that already has an account. No code, no account details. */
export function renderAlreadyMemberEmail(email: string, appUrl: string | null): RenderedEmail {
  return renderEmail({
    subject: 'You already have an account 🙌',
    preheader: 'No request needed: just sign in with this email.',
    heading: "Good news: you're already in",
    greeting: hi(null, email),
    intro: [
      'Someone (hopefully you) asked to join the Mentorship Platform with this address, but it already has an account. No forms, no waiting.',
      'Use Continue with Google, or ask for a one-time sign-in code.',
    ],
    cta: { label: 'Sign in', url: appLink(appUrl) },
    outro: [PROTECT, SIGN_OFF],
    reason:
      'You are getting this email because someone used this address on the Mentorship Platform access request form.',
  });
}

/** Generic notification content, by template id. `appUrl` is the app link, when configured. */
interface Generic {
  subject: string;
  preheader: string;
  heading: string;
  intro: string[];
  cta: string;
}

function genericContent(template: string): Generic {
  switch (template) {
    case 'user.invited':
      return {
        subject: 'You have been invited to the Mentorship Platform',
        preheader: 'Your account is ready. Sign in with this email to get started.',
        heading: "You're invited 🎉",
        intro: [
          'An account has been created for you on the Mentorship Platform.',
          'Sign in with this email address (Continue with Google, or a one-time code sent to this address) and you are good to go.',
        ],
        cta: 'Sign in',
      };
    case 'waitlist.offered':
      return {
        subject: 'An interview seat may be available',
        preheader: 'A seat opened up. Book it before it expires.',
        heading: 'A seat just opened up',
        intro: ['Good news: a seat has opened. Seats go fast, so book it in the app before the offer expires.'],
        cta: 'Book the seat',
      };
    case 'switch.rejected':
      return {
        subject: 'Your slot switch request was not approved',
        preheader: 'Your original interview time still stands.',
        heading: 'Your original time still stands',
        intro: [
          'Your slot switch request was not approved this time, so your original interview time stays exactly as it was.',
          'You can still reschedule in the app if you need a different time.',
        ],
        cta: 'View your booking',
      };
    case 'swap.requested':
      return {
        subject: 'Another candidate asked to swap interview slots with you',
        preheader: 'Accept or decline in the app before the booking cut-off.',
        heading: 'Someone would like your interview time',
        intro: [
          'Another candidate asked to swap interview slots with you. Nothing changes unless you accept.',
          'Open the app to see both times, then accept or decline before the booking cut-off.',
        ],
        cta: 'Answer the request',
      };
    case 'swap.declined':
      return {
        subject: 'Your slot swap request was declined',
        preheader: 'Your interview time stays as it was.',
        heading: 'Your original time still stands',
        intro: [
          'The other candidate declined your swap request, so your interview time stays exactly as it was.',
          'You can ask an administrator for a different slot in the app.',
        ],
        cta: 'View your booking',
      };
    case 'evaluation.published':
      return {
        subject: 'Your interview feedback is ready',
        preheader: 'Your feedback is waiting in the app.',
        heading: 'Your feedback is in 🎯',
        intro: [
          'Feedback from your mentorship interview is now available. Read it, take notes and bring the questions to your next session.',
        ],
        cta: 'Read your feedback',
      };
    case 'ops.backup_failed':
      return {
        subject: 'Database backup failed',
        preheader: 'The backup did not finish. Open Tech Ops to see why and run it again.',
        heading: 'A backup did not finish',
        intro: ['The database backup did not finish. Open Tech Ops > Backups to see the error and run it again.'],
        cta: 'Open the app',
      };
    default:
      return {
        subject: `Notification: ${template}`,
        preheader: 'You have a new notification.',
        heading: 'You have a new notification',
        intro: ['You have a new notification. Please sign in to the app to see it.'],
        cta: 'Open the app',
      };
  }
}

/** Render a generic notification by template id (unknown ids get a plain "new notification" email). */
export function renderGenericEmail(template: string, appUrl: string | null): RenderedEmail {
  const g = genericContent(template);
  return renderEmail({
    subject: g.subject,
    preheader: g.preheader,
    heading: g.heading,
    intro: g.intro,
    cta: { label: g.cta, url: appLink(appUrl) },
    outro: [SIGN_OFF],
    reason: 'You are getting this email because of activity on your Mentorship Platform account.',
  });
}
