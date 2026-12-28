import type { ReactNode } from 'react';
import { DocLink, ExternalLink, GitHubContact, H3, Note, P, Strong, Table, UL } from './LegalProse';
import { LEGAL_INFO, type LegalSlug } from './legalInfo';

export interface LegalSection {
  id: string;
  heading: string;
  body: ReactNode;
}

const { owner, serviceName, minimumAge, governingLaw } = LEGAL_INFO;

const contactSection = (id = 'contact'): LegalSection => ({
  id,
  heading: 'Contact',
  body: (
    <P>
      Questions, requests and complaints go to <GitHubContact />. Open an issue or use the contact options on that
      profile, and say which page or request it is about. Please do not post personal information in a public issue: ask
      for a private channel and it will be arranged.
    </P>
  ),
});

/* ------------------------------------------------------------------------------------------------ */

const terms: LegalSection[] = [
  {
    id: 'about',
    heading: 'About these terms',
    body: (
      <>
        <P>
          These Terms of Service (the &quot;Terms&quot;) govern your use of the {serviceName} (the
          &quot;Platform&quot;), a web application for scheduling and running Saturday mentorship interviews. The
          Platform is a personal, non-commercial project built and operated by {owner} (&quot;the operator&quot;,
          &quot;we&quot;, &quot;us&quot;). It is not sold and no fee is charged for using it.
        </P>
        <P>
          By signing in or by requesting access, you agree to these Terms, the{' '}
          <DocLink slug="privacy">Privacy Policy</DocLink> and the{' '}
          <DocLink slug="acceptable-use">Acceptable Use Policy</DocLink>. If you do not agree, do not use the Platform.
        </P>
      </>
    ),
  },
  {
    id: 'eligibility',
    heading: 'Eligibility and accounts',
    body: (
      <>
        <P>
          The Platform is invitation-only. You may use it only if a Founder or Co-Founder has invited you, or has
          approved your access request, and only if you are at least {minimumAge} years old.
        </P>
        <UL>
          <li>
            You sign in with a one-time code sent to your email address, or with the Google account that uses that same
            address. There are no passwords.
          </li>
          <li>
            Keep access to your email account secure: anyone who can read your email can sign in as you. Sign out on
            shared devices.
          </li>
          <li>Give accurate information about yourself and keep it up to date in My profile.</li>
          <li>
            One person, one account. If you accidentally end up with two accounts, ask an administrator to merge them.
          </li>
        </UL>
      </>
    ),
  },
  {
    id: 'roles',
    heading: 'Roles on the Platform',
    body: (
      <>
        <P>Each account has one role, which decides what it can see and do:</P>
        <UL>
          <li>
            <Strong>Founder</Strong> and <Strong>Co-Founder</Strong>: administrators who manage the schedule, users,
            bookings and settings. They are not interviewers unless they also take interviews.
          </li>
          <li>
            <Strong>Interviewer</Strong>: runs interviews, records attendance and writes evaluations.
          </li>
          <li>
            <Strong>Candidate</Strong>: books an interview slot and sees feedback once it is published.
          </li>
        </UL>
        <P>
          Administrators can change roles, suspend accounts and see the records needed to run the programme, as
          described in the Privacy Policy.
        </P>
      </>
    ),
  },
  {
    id: 'bookings',
    heading: 'Bookings, waitlists and evaluations',
    body: (
      <UL>
        <li>
          Slots are offered at the operator&apos;s discretion. A booking is a reservation for a mentorship interview,
          not a job offer, contract of employment or guarantee of any outcome.
        </li>
        <li>
          Booking limits, cut-off times, waitlist offers and switch requests work as shown in the Platform at the time.
          Administrators may move, cancel or reassign a booking when needed (for example if an interviewer becomes
          unavailable), and will try to tell you by email.
        </li>
        <li>
          Evaluations are the honest opinion of the interviewer, given to help you improve. They are shared with you
          only when an administrator publishes them, and they are not professional, legal or career advice.
        </li>
        <li>Please attend the interviews you book, or cancel in good time so the slot can go to someone else.</li>
      </UL>
    ),
  },
  {
    id: 'your-content',
    heading: 'Your content',
    body: (
      <P>
        You keep ownership of what you add to the Platform (your profile, your messages and, for interviewers, your
        evaluations). You give the operator a limited, non-exclusive, royalty-free permission to store, display and
        process that content only to run the Platform for you and the other participants, as described in the Privacy
        Policy. You confirm that you have the right to share what you add and that it does not break the law or the{' '}
        <DocLink slug="acceptable-use">Acceptable Use Policy</DocLink>.
      </P>
    ),
  },
  {
    id: 'acceptable-use',
    heading: 'Acceptable use',
    body: (
      <P>
        You must follow the <DocLink slug="acceptable-use">Acceptable Use Policy</DocLink>. In short: be respectful, use
        only your own account, keep other people&apos;s information confidential, and do not attack, overload, probe or
        scrape the Platform.
      </P>
    ),
  },
  {
    id: 'ip',
    heading: 'Intellectual property',
    body: (
      <P>
        The Platform&apos;s software, design and text are owned by {owner} and are protected by copyright. All rights
        are reserved. Using the Platform does not give you any right to copy, modify, distribute or reuse its code or
        design. See the <DocLink slug="copyright">Copyright &amp; Legal Notice</DocLink>.
      </P>
    ),
  },
  {
    id: 'suspension',
    heading: 'Suspension and ending your use',
    body: (
      <>
        <P>
          You can stop using the Platform at any time and ask for your account to be closed and your data deleted (see
          the Privacy Policy). Administrators may suspend or remove an account that breaks these Terms or the Acceptable
          Use Policy, that puts other users or the Platform at risk, or when the programme no longer needs it.
        </P>
        <P>
          The operator may change, pause or stop the Platform at any time. If the Platform is to be shut down, we will
          try to give reasonable notice so you can ask for a copy of your data.
        </P>
      </>
    ),
  },
  {
    id: 'availability',
    heading: 'Availability and no warranty',
    body: (
      <P>
        The Platform is provided free of charge, &quot;as is&quot; and &quot;as available&quot;. It is run on a best
        effort basis by one developer and may be unavailable, slow or contain errors. To the extent the law allows, the
        operator gives no warranties of any kind, express or implied, including fitness for a particular purpose,
        merchantability and non-infringement.
      </P>
    ),
  },
  {
    id: 'liability',
    heading: 'Limitation of liability',
    body: (
      <>
        <P>
          To the extent the law allows, the operator is not liable for any indirect, incidental, special, consequential
          or punitive damages, or for any loss of opportunity, data, profit or reputation, arising from your use of, or
          inability to use, the Platform. Because the Platform is free, the operator&apos;s total liability for any
          claim relating to it is limited to CAD $0, or the lowest amount the law permits if that is higher.
        </P>
        <P>
          Nothing in these Terms limits any right you have, or any liability, that cannot be limited under the
          consumer-protection or other laws that apply to you.
        </P>
      </>
    ),
  },
  {
    id: 'law',
    heading: 'Governing law and disputes',
    body: (
      <P>
        These Terms are governed by the laws of {governingLaw}, without regard to conflict-of-law rules. Before starting
        any formal claim, please contact the operator so we can try to resolve the matter informally. Courts in Ontario
        have non-exclusive jurisdiction; if you live in India or elsewhere, you keep any right your local law gives you
        to bring a claim where you live.
      </P>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes to these terms',
    body: (
      <P>
        We may update these Terms as the Platform changes. The date at the top of this page shows when they last
        changed. For significant changes we will tell signed-in users in the Platform or by email before the change
        takes effect. Continuing to use the Platform after that date means you accept the updated Terms.
      </P>
    ),
  },
  {
    id: 'general',
    heading: 'General',
    body: (
      <P>
        If any part of these Terms cannot be enforced, the rest stays in effect. Not enforcing a right is not a waiver
        of it. You may not transfer your rights under these Terms. These Terms, together with the policies they refer
        to, are the whole agreement between you and the operator about the Platform.
      </P>
    ),
  },
  contactSection(),
];

/* ------------------------------------------------------------------------------------------------ */

const privacy: LegalSection[] = [
  {
    id: 'overview',
    heading: 'Overview',
    body: (
      <>
        <P>
          This policy explains how the {serviceName} (the &quot;Platform&quot;) handles personal information. The
          Platform is operated by {owner} (&quot;we&quot;, &quot;us&quot;), who decides why and how the information is
          used and is responsible for it (the &quot;controller&quot; or &quot;data fiduciary&quot;). Users are mainly in
          Canada and India, so this policy is written to meet Canada&apos;s Personal Information Protection and
          Electronic Documents Act (PIPEDA) and India&apos;s Digital Personal Data Protection Act, 2023 (DPDP Act), and
          it follows the EU and UK General Data Protection Regulation (GDPR) where it may apply.
        </P>
        <Note>
          <Strong>In short:</Strong> we collect only what is needed to run invitation-only mentorship interviews. We do
          not sell or rent personal information, show ads, or use analytics or tracking tools. Data is stored with
          Cloudflare and Vercel, and email is sent through Resend.
        </Note>
      </>
    ),
  },
  {
    id: 'what-we-collect',
    heading: 'Information we collect',
    body: (
      <>
        <Table
          head={['Category', 'What', 'Where it comes from']}
          rows={[
            [
              'Account',
              'Name, email address, candidates’ chosen username, role, account status, time zone, optional phone number',
              'You or the administrator who invited you',
            ],
            [
              'Profile',
              'Headline, bio, location, links, skills, work experience, education',
              'You (all optional except your name)',
            ],
            [
              'Sign-in',
              'One-time codes (stored only as a one-way hash), session records, Google account email and name when you use Google sign-in',
              'Created when you sign in; Google',
            ],
            [
              'Scheduling',
              'Bookings, cancellations, reschedules, waitlist entries, switch requests, attendance',
              'You, administrators and interviewers',
            ],
            [
              'Evaluations',
              'Interviewer scores, notes and recommendations about an interview, and whether they are published to the candidate',
              'Interviewers and administrators',
            ],
            [
              'Access requests',
              'Name, email address and the message you send when asking for access, and the decision on it',
              'You',
            ],
            [
              'Email records',
              'Which notification was sent to which address, when, and whether it was delivered',
              'The Platform',
            ],
            [
              'Audit and security',
              'A record of important actions (who did what and when), and short-lived abuse-prevention counters derived from IP addresses and email addresses in a one-way, keyed form',
              'The Platform',
            ],
          ]}
        />
        <P>
          We do not ask for, and you should not add, sensitive information such as government identifiers, financial
          details, health information, or information about religion, caste, ethnicity or sexual orientation.
        </P>
      </>
    ),
  },
  {
    id: 'why',
    heading: 'Why we use it and our legal basis',
    body: (
      <>
        <UL>
          <li>
            <Strong>To provide the Platform</Strong> (accounts, sign-in, bookings, reminders, evaluations): needed to
            provide the service you asked for, with your consent given when you sign in or request access.
          </li>
          <li>
            <Strong>To keep it secure</Strong> (rate limits, audit trail, preventing abuse and account takeover):
            legitimate interest in protecting users and the service, and legal obligations.
          </li>
          <li>
            <Strong>To send service emails</Strong> (sign-in codes, booking confirmations, reminders, changes): needed
            for the service. We do not send marketing email.
          </li>
          <li>
            <Strong>To run and improve the programme</Strong> (aggregate reports for administrators, such as how many
            interviews took place): legitimate interest. Reports are not sold or published.
          </li>
        </UL>
        <P>
          Under the DPDP Act we rely on your consent, which you give for these specific purposes when you sign in or
          submit an access request, and on the legitimate uses the Act allows. Under PIPEDA we rely on your knowledge
          and consent. Under the GDPR we rely on contract, consent and legitimate interests as listed above. You may
          withdraw consent at any time (see <Strong>Your rights</Strong>); withdrawing it means we can no longer provide
          the Platform to you, but it does not affect what was done before.
        </P>
      </>
    ),
  },
  {
    id: 'who-sees-it',
    heading: 'Who can see your information',
    body: (
      <UL>
        <li>
          <Strong>Founders and Co-Founders</Strong> (administrators) can see all accounts, profiles, bookings,
          evaluations, access requests and the audit trail, to run the programme.
        </li>
        <li>
          <Strong>Interviewers</Strong> see the profile and booking details of candidates assigned to them, and the
          evaluations they write.
        </li>
        <li>
          <Strong>Candidates</Strong> see their own records, and their evaluations only after an administrator publishes
          them. Candidates do not see other candidates&apos; information, except the username each of them chose (not
          their real name), shown on a slot they hold so others can ask to swap, and in swap requests. A candidate who
          is asked to swap also sees the asker&apos;s interview time and the note they wrote.
        </li>
        <li>
          <Strong>Service providers</Strong> listed below process data on our behalf only to run the Platform.
        </li>
        <li>
          <Strong>Authorities</Strong>, only when the law requires it or to protect someone&apos;s safety.
        </li>
      </UL>
    ),
  },
  {
    id: 'processors',
    heading: 'Service providers (sub-processors)',
    body: (
      <>
        <Table
          head={['Provider', 'Purpose', 'Data involved']}
          rows={[
            [
              'Cloudflare, Inc. (Workers, D1)',
              'Runs the API and stores the database',
              'All Platform data listed above; request logs including IP address',
            ],
            [
              'Vercel Inc.',
              'Hosts and serves the web application and forwards API requests',
              'Request logs including IP address and browser details',
            ],
            [
              'Resend (Plus Five Five, Inc.)',
              'Sends service email from mail.arvostra.com',
              'Recipient email address, name and the email content',
            ],
            [
              'Google LLC',
              'Optional "Sign in with Google"',
              'Google confirms your email address and name to us; we do not receive your Google password',
            ],
          ]}
        />
        <P>
          Each provider is bound by its own data-processing terms and security commitments. We will update this list
          before adding a provider that receives personal information.
        </P>
      </>
    ),
  },
  {
    id: 'transfers',
    heading: 'Where data is stored and international transfers',
    body: (
      <P>
        The providers above run global infrastructure, so your information may be stored or processed in Canada, India,
        the United States, the European Union or other countries where they operate. Those countries may have different
        data-protection laws. We rely on the providers&apos; contractual safeguards (such as data-processing agreements
        and standard contractual clauses) to protect information wherever it is processed. India&apos;s DPDP Act allows
        transfers outside India except to countries the Government restricts; we will follow any such restriction.
      </P>
    ),
  },
  {
    id: 'retention',
    heading: 'How long we keep it',
    body: (
      <>
        <Table
          head={['Data', 'Kept for']}
          rows={[
            ['Sign-in sessions', 'Deleted 30 days after they expire or you sign out'],
            ['One-time sign-in codes', 'Deleted 7 days after they expire or are used'],
            ['Sent-email records', '90 days after sending (failed ones until resolved)'],
            ['Audit trail', '2 years'],
            [
              'Access requests',
              'Unanswered requests expire after 30 days; requests are deleted 180 days after the decision',
            ],
            ['Abuse-prevention counters', '2 days'],
            [
              'Database backups',
              'The last 12 weekly backups (about 3 months), stored privately with Cloudflare; older ones are deleted automatically',
            ],
            [
              'Account, profile, bookings and evaluations',
              'While your account is active and the programme runs; deleted or anonymised on request or when no longer needed',
            ],
          ]}
        />
        <P>
          Deleted data may remain in our weekly database backups (up to about 3 months) and in provider backups until
          those backups expire. We may keep a minimal record longer if the law requires it, or to resolve a dispute or
          prevent abuse.
        </P>
      </>
    ),
  },
  {
    id: 'security',
    heading: 'How we protect it',
    body: (
      <UL>
        <li>All traffic uses HTTPS (TLS), with HTTP Strict Transport Security.</li>
        <li>No passwords: sign-in uses short-lived one-time codes, stored only as hashes, or Google sign-in.</li>
        <li>
          The session cookie is HttpOnly, Secure and SameSite, so page scripts cannot read it; sessions expire
          automatically.
        </li>
        <li>Role-based access control on every API request, so each role sees only what it needs.</li>
        <li>Rate limits and abuse counters on sign-in and access requests.</li>
        <li>An audit trail of important changes, with secrets and codes redacted.</li>
        <li>A strict Content Security Policy and no third-party scripts in the web app.</li>
      </UL>
    ),
  },
  {
    id: 'rights',
    heading: 'Your rights',
    body: (
      <>
        <P>Depending on where you live, you have some or all of these rights:</P>
        <UL>
          <li>
            <Strong>Access</Strong>: ask what personal information we hold about you and get a copy.
          </li>
          <li>
            <Strong>Correction</Strong>: fix inaccurate or incomplete information. You can edit most of it yourself in{' '}
            <Strong>My profile</Strong>; ask an administrator to change your email address.
          </li>
          <li>
            <Strong>Deletion (erasure)</Strong>: ask us to delete your account and personal information, subject to the
            limited exceptions above.
          </li>
          <li>
            <Strong>Withdraw consent</Strong>: at any time, as easily as you gave it. We will stop processing that is
            based on consent and close your account.
          </li>
          <li>
            <Strong>Grievance redressal and complaints</Strong>: contact us first; we will reply within 30 days. You may
            also complain to the Office of the Privacy Commissioner of Canada, the Data Protection Board of India, or
            your local data-protection authority.
          </li>
          <li>
            <Strong>Nominate</Strong> (India): name another person to exercise your rights if you die or become unable
            to.
          </li>
          <li>
            <Strong>Objection, restriction and portability</Strong> (where the GDPR applies).
          </li>
        </UL>
        <P>
          To use these rights, sign in and update My profile, or contact <GitHubContact />. We may need to confirm your
          identity, usually by a one-time code sent to the email address on your account. Requests are free.
        </P>
      </>
    ),
  },
  {
    id: 'children',
    heading: 'Children',
    body: (
      <P>
        The Platform is not intended for anyone under {minimumAge}. We do not knowingly collect information from
        children. If you believe a child has an account, contact us and we will delete it.
      </P>
    ),
  },
  {
    id: 'automated',
    heading: 'Automated decisions',
    body: (
      <P>
        We do not make decisions about you based solely on automated processing. Evaluations are written by people, and
        access requests are approved or denied by an administrator. Automatic checks (such as rate limits) only slow
        down or block suspicious traffic.
      </P>
    ),
  },
  {
    id: 'breach',
    heading: 'Data breaches',
    body: (
      <P>
        If a breach of security affects your personal information and creates a real risk of significant harm, we will
        notify you and the relevant authorities as the law requires (including the Privacy Commissioner of Canada and
        the Data Protection Board of India).
      </P>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes to this policy',
    body: (
      <P>
        We will update this policy when our practices change and show the new date at the top. For significant changes
        we will tell signed-in users in the Platform or by email, and ask for fresh consent where the law requires it.
      </P>
    ),
  },
  {
    id: 'contact',
    heading: 'Contact and grievance officer',
    body: (
      <P>
        The person responsible for privacy and grievances is {owner}. Contact <GitHubContact />. Please do not post
        personal information in a public issue: ask for a private channel and it will be arranged.
      </P>
    ),
  },
];

/* ------------------------------------------------------------------------------------------------ */

const cookies: LegalSection[] = [
  {
    id: 'summary',
    heading: 'Summary',
    body: (
      <P>
        The Platform uses only what it needs to sign you in and remember a few display preferences. There are no
        advertising, analytics, social-media or other third-party cookies or trackers. Because everything listed here is
        strictly necessary or a preference you set yourself, no cookie banner is shown.
      </P>
    ),
  },
  {
    id: 'cookies',
    heading: 'Cookies',
    body: (
      <Table
        head={['Name', 'Purpose', 'Type', 'Lasts']}
        rows={[
          [
            'session (or __Host-session)',
            'Keeps you signed in',
            'Strictly necessary; HttpOnly, Secure, SameSite=Lax',
            'Until you sign out or the session expires (24 hours, 72 hours for administrators)',
          ],
          [
            'oauth_state',
            'Protects the "Sign in with Google" step against forgery',
            'Strictly necessary; HttpOnly, Secure',
            '10 minutes, deleted after sign-in',
          ],
          [
            'access_proof',
            'Proves you verified your email while requesting access',
            'Strictly necessary; HttpOnly, Secure',
            '15 minutes',
          ],
        ]}
      />
    ),
  },
  {
    id: 'storage',
    heading: 'Browser storage',
    body: (
      <>
        <P>These entries stay in your browser and are never sent to us automatically:</P>
        <Table
          head={['Where', 'What', 'Purpose']}
          rows={[
            [
              'Session storage',
              'Sign-in session reference',
              'Keeps you signed in in this tab; cleared when the tab closes',
            ],
            ['Local storage', 'Light or dark theme', 'Remembers your colour scheme'],
            ['Local storage', 'Show times in IST', 'Remembers whether to show India times'],
            ['Local storage', '12-hour or 24-hour clock', 'Remembers your time format on the schedule page'],
          ]}
        />
      </>
    ),
  },
  {
    id: 'control',
    heading: 'Your choices',
    body: (
      <P>
        You can delete cookies and site data at any time in your browser settings. If you block the session cookie you
        will not be able to sign in; if you clear local storage your display preferences return to their defaults.
      </P>
    ),
  },
  {
    id: 'changes',
    heading: 'Changes',
    body: (
      <P>
        If we ever add a cookie or storage entry that is not strictly necessary, we will update this notice first and,
        where the law requires it, ask for your consent before setting it. See also the{' '}
        <DocLink slug="privacy">Privacy Policy</DocLink>.
      </P>
    ),
  },
  contactSection(),
];

/* ------------------------------------------------------------------------------------------------ */

const acceptableUse: LegalSection[] = [
  {
    id: 'purpose',
    heading: 'Purpose',
    body: (
      <P>
        This policy keeps the Platform safe and respectful for candidates, interviewers and administrators. It is part
        of the <DocLink slug="terms">Terms of Service</DocLink>.
      </P>
    ),
  },
  {
    id: 'do',
    heading: 'Please do',
    body: (
      <UL>
        <li>Treat everyone with courtesy and professionalism, before, during and after interviews.</li>
        <li>Keep your profile accurate, and attend or cancel the interviews you book.</li>
        <li>Keep evaluations honest, constructive and about the interview, not the person.</li>
        <li>Report bugs, security issues and misuse to the developer (see the security notes below).</li>
      </UL>
    ),
  },
  {
    id: 'dont',
    heading: 'Do not',
    body: (
      <UL>
        <li>Share your account, sign in as someone else, or create accounts for people without their knowledge.</li>
        <li>
          Harass, threaten, discriminate against or demean anyone, or post content that is unlawful, obscene, defamatory
          or infringes someone else&apos;s rights.
        </li>
        <li>
          Copy, export, publish or misuse other people&apos;s personal information or evaluations, including screenshots
          shared outside the Platform.
        </li>
        <li>
          Probe, scan or test the Platform for vulnerabilities without following the responsible-disclosure process;
          bypass rate limits, access controls or sign-in; or try to reach data that your role cannot see.
        </li>
        <li>
          Send automated or bulk requests, scrape the Platform, brute-force sign-in codes, or flood the access-request
          form.
        </li>
        <li>Upload or link to malware, phishing pages or spam.</li>
        <li>Use the Platform for commercial solicitation, recruiting outside the programme, or anything illegal.</li>
        <li>Copy, reverse-engineer or reuse the Platform&apos;s code or design (see the Copyright notice).</li>
      </UL>
    ),
  },
  {
    id: 'security-research',
    heading: 'Security research',
    body: (
      <P>
        If you find a security problem, report it privately to <GitHubContact /> and do not access, change or delete
        other people&apos;s data. Good-faith reports that follow this rule are welcome; the details are in the
        repository&apos;s security policy and in the site&apos;s /.well-known/security.txt file.
      </P>
    ),
  },
  {
    id: 'enforcement',
    heading: 'Enforcement',
    body: (
      <P>
        Administrators may warn, restrict, suspend or remove accounts that break this policy, cancel related bookings,
        and keep the relevant audit records. Serious or unlawful conduct may be reported to the authorities.
      </P>
    ),
  },
  contactSection(),
];

/* ------------------------------------------------------------------------------------------------ */

const accessibility: LegalSection[] = [
  {
    id: 'commitment',
    heading: 'Our commitment',
    body: (
      <P>
        We want everyone to be able to use the {serviceName}. We aim to meet the Web Content Accessibility Guidelines
        (WCAG) 2.1 at level AA, the standard referred to by Ontario&apos;s Accessibility for Ontarians with Disabilities
        Act (AODA) and India&apos;s Guidelines for Indian Government Websites.
      </P>
    ),
  },
  {
    id: 'measures',
    heading: 'What we have done',
    body: (
      <UL>
        <li>Works on phones (from 390 pixels wide), tablets and desktops, with no sideways scrolling.</li>
        <li>Every page can be used with a keyboard, with a visible focus outline.</li>
        <li>Form fields have labels, and icon-only buttons have accessible names.</li>
        <li>Colour contrast is checked automatically to meet WCAG AA, in both light and dark themes.</li>
        <li>Touch targets are at least 44 by 44 pixels.</li>
        <li>Times are written out with their time zone (IST or your local zone), never only by colour or position.</li>
        <li>Automated checks for labels, button names and page overflow run on every page in the test suite.</li>
      </UL>
    ),
  },
  {
    id: 'limitations',
    heading: 'Known limitations',
    body: (
      <UL>
        <li>Some dense administrator tables are easier to use on a larger screen.</li>
        <li>CSV exports are plain data files and are not formatted for screen readers.</li>
        <li>
          The Platform has been tested with automated tools and manual keyboard checks, but not yet in a formal audit
          with assistive-technology users.
        </li>
      </UL>
    ),
  },
  {
    id: 'feedback',
    heading: 'Feedback and alternative formats',
    body: (
      <P>
        If you meet a barrier, or need information in another format, contact <GitHubContact />. Tell us the page and
        what went wrong. We aim to reply within 5 working days and, in the meantime, an administrator can help you book
        or change an interview.
      </P>
    ),
  },
  {
    id: 'date',
    heading: 'About this statement',
    body: (
      <P>
        This statement was prepared on the date at the top of the page, based on a self-assessment by the developer. It
        will be reviewed when the Platform changes significantly.
      </P>
    ),
  },
];

/* ------------------------------------------------------------------------------------------------ */

const copyright: LegalSection[] = [
  {
    id: 'ownership',
    heading: 'Ownership',
    body: (
      <>
        <P>
          © {LEGAL_INFO.copyrightYear} {owner}. All rights reserved.
        </P>
        <P>
          The {serviceName} &mdash; its source code, database design, user interface, text, graphics and documentation
          &mdash; was created by {owner} and is protected by the copyright laws of Canada, India and other countries,
          and by international treaties. It is a personal project. It is not for sale and is not offered as a commercial
          product.
        </P>
      </>
    ),
  },
  {
    id: 'license',
    heading: 'License: all rights reserved',
    body: (
      <>
        <P>
          The source code is published on GitHub for viewing only. No license is granted to use, copy, modify, merge,
          publish, distribute, sublicense, host, sell or create derivative works from it, in whole or in part, without
          written permission from {owner}. The full terms are in the LICENSE file in the repository.
        </P>
        <P>
          To ask for permission, contact <GitHubContact />.
        </P>
      </>
    ),
  },
  {
    id: 'third-party',
    heading: 'Third-party software',
    body: (
      <P>
        The Platform is built with open-source software, including React, React Router, TanStack Query, Radix UI,
        Tailwind CSS, Lucide icons, Zod, Hono and Drizzle ORM. Each is used under its own license (mostly MIT, Apache
        2.0 or ISC), and those licenses govern those components. The complete list of packages and licenses is in
        THIRD_PARTY_NOTICES.md in the repository.
      </P>
    ),
  },
  {
    id: 'names',
    heading: 'Names and trademarks',
    body: (
      <P>
        Google, Cloudflare, Vercel, Resend and other product names are trademarks of their owners and are used only to
        describe the services the Platform relies on. Their use does not imply endorsement.
      </P>
    ),
  },
  {
    id: 'infringement',
    heading: 'Reporting infringement',
    body: (
      <P>
        If you believe content on the Platform infringes your copyright, or that the Platform&apos;s code is being used
        without permission, contact <GitHubContact /> with the details. Copies of the source code that appear elsewhere
        without permission can be reported to the hosting provider (for GitHub, through{' '}
        <ExternalLink href="https://docs.github.com/en/site-policy/content-removal-policies/dmca-takedown-policy">
          its DMCA takedown policy
        </ExternalLink>
        ).
      </P>
    ),
  },
  {
    id: 'developer',
    heading: 'Developer',
    body: (
      <>
        <H3>Developed by</H3>
        <P>
          {owner} &middot; <ExternalLink href={LEGAL_INFO.githubUrl}>{LEGAL_INFO.githubLabel}</ExternalLink>
        </P>
      </>
    ),
  },
];

export const LEGAL_DOCUMENTS: Record<LegalSlug, LegalSection[]> = {
  terms,
  privacy,
  cookies,
  'acceptable-use': acceptableUse,
  accessibility,
  copyright,
};
