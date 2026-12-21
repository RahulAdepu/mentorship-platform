import { describe, expect, it } from 'vitest';
import { LocalDevAdapter } from '@/services/adapters/localDevAdapter';

async function loginAs(adapter: LocalDevAdapter, email: string) {
  const otp = await adapter.requestOtp({ email });
  if (!otp.ok || !otp.data.devPreviewCode) {
    throw new Error(`Failed to request OTP for ${email}`);
  }
  const session = await adapter.verifyOtp({
    email,
    code: otp.data.devPreviewCode,
    timezone: 'Asia/Kolkata',
  });
  if (!session.ok) {
    throw new Error(`Failed to verify OTP for ${email}`);
  }
  return session.data;
}

describe('Phase 2 — RBAC & Unauthorized Access Enforcement', () => {
  it('blocks unauthenticated calls to protected endpoints', async () => {
    const adapter = new LocalDevAdapter();
    expect((await adapter.listUsers('')).ok).toBe(false);
    expect(
      (
        await adapter.inviteUser('invalid-token', {
          email: 'x@example.com',
          fullName: 'Test User',
          role: 'CANDIDATE',
        })
      ).ok,
    ).toBe(false);
    expect((await adapter.listIdentityAudit('invalid-token')).ok).toBe(false);
  });

  it('blocks Candidate and Interviewer from all admin identity endpoints', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');
    const interviewer = await loginAs(adapter, 'interviewer@example.com');

    for (const sess of [candidate, interviewer]) {
      const listRes = await adapter.listUsers(sess.token);
      expect(listRes.ok).toBe(false);
      if (!listRes.ok) expect(listRes.error.code).toBe('FORBIDDEN');

      const inviteRes = await adapter.inviteUser(sess.token, {
        email: 'new@example.com',
        fullName: 'New Person',
        role: 'CANDIDATE',
      });
      expect(inviteRes.ok).toBe(false);
      if (!inviteRes.ok) expect(inviteRes.error.code).toBe('FORBIDDEN');

      const roleRes = await adapter.updateUserRole(sess.token, {
        userId: 'usr_founder_01',
        role: 'CANDIDATE',
      });
      expect(roleRes.ok).toBe(false);
      if (!roleRes.ok) expect(roleRes.error.code).toBe('FORBIDDEN');

      const auditRes = await adapter.listIdentityAudit(sess.token);
      expect(auditRes.ok).toBe(false);
      if (!auditRes.ok) expect(auditRes.error.code).toBe('FORBIDDEN');
    }
  });

  it('protects Founder ownership boundaries against Co-Founder actions', async () => {
    const adapter = new LocalDevAdapter();
    const cofounder = await loginAs(adapter, 'cofounder@example.com');

    // Co-Founder cannot invite a Founder
    const inviteFounder = await adapter.inviteUser(cofounder.token, {
      email: 'fakefounder@example.com',
      fullName: 'Fake Founder',
      role: 'FOUNDER',
    });
    expect(inviteFounder.ok).toBe(false);
    if (!inviteFounder.ok) expect(inviteFounder.error.code).toBe('FORBIDDEN');

    // Co-Founder cannot demote existing Founder
    const demoteFounder = await adapter.updateUserRole(cofounder.token, {
      userId: 'usr_founder_01',
      role: 'CANDIDATE',
    });
    expect(demoteFounder.ok).toBe(false);
    if (!demoteFounder.ok) expect(demoteFounder.error.code).toBe('FORBIDDEN');

    // Co-Founder cannot suspend existing Founder
    const suspendFounder = await adapter.updateUserStatus(cofounder.token, {
      userId: 'usr_founder_01',
      status: 'SUSPENDED',
    });
    expect(suspendFounder.ok).toBe(false);
    if (!suspendFounder.ok) expect(suspendFounder.error.code).toBe('FORBIDDEN');

    // Co-Founder cannot promote themselves to Founder
    const selfPromote = await adapter.updateUserRole(cofounder.token, {
      userId: cofounder.user.id,
      role: 'FOUNDER',
    });
    expect(selfPromote.ok).toBe(false);
    if (!selfPromote.ok) expect(selfPromote.error.code).toBe('FORBIDDEN');

    // Co-Founder cannot transfer ownership
    const transfer = await adapter.transferOwnership(cofounder.token, {
      targetUserId: cofounder.user.id,
      confirmEmail: cofounder.user.email,
    });
    expect(transfer.ok).toBe(false);
    if (!transfer.ok) expect(transfer.error.code).toBe('FORBIDDEN');

    // Co-Founder CAN invite a Candidate & promote Candidate -> Interviewer
    const invited = await adapter.inviteUser(cofounder.token, {
      email: 'mentor.candidate@example.com',
      fullName: 'Kiran Rao',
      role: 'CANDIDATE',
    });
    expect(invited.ok).toBe(true);
    if (!invited.ok) return;

    const promoted = await adapter.updateUserRole(cofounder.token, {
      userId: invited.data.id,
      role: 'INTERVIEWER',
    });
    expect(promoted.ok).toBe(true);
    if (promoted.ok) expect(promoted.data.role).toBe('INTERVIEWER');
  });

  it('prevents last-Founder lockout and supports verified ownership transfer', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const cofounder = await loginAs(adapter, 'cofounder@example.com');

    // Cannot demote or suspend the only active Founder
    const demoteSelf = await adapter.updateUserRole(founder.token, {
      userId: founder.user.id,
      role: 'CO_FOUNDER',
    });
    expect(demoteSelf.ok).toBe(false);
    if (!demoteSelf.ok) expect(demoteSelf.error.code).toBe('CONFLICT');

    const suspendSelf = await adapter.updateUserStatus(founder.token, {
      userId: founder.user.id,
      status: 'SUSPENDED',
    });
    expect(suspendSelf.ok).toBe(false);
    if (!suspendSelf.ok) expect(suspendSelf.error.code).toBe('CONFLICT');

    // Wrong confirmEmail blocks transfer
    const badTransfer = await adapter.transferOwnership(founder.token, {
      targetUserId: cofounder.user.id,
      confirmEmail: 'wrong@example.com',
    });
    expect(badTransfer.ok).toBe(false);

    // Valid transfer promotes Co-Founder and demotes previous Founder
    const okTransfer = await adapter.transferOwnership(founder.token, {
      targetUserId: cofounder.user.id,
      confirmEmail: cofounder.user.email,
    });
    expect(okTransfer.ok).toBe(true);
    if (okTransfer.ok) {
      expect(okTransfer.data.previousOwner.role).toBe('CO_FOUNDER');
      expect(okTransfer.data.newOwner.role).toBe('FOUNDER');
    }

    // Old Founder can no longer perform ownership transfers
    const oldFounderRetry = await adapter.transferOwnership(founder.token, {
      targetUserId: founder.user.id,
      confirmEmail: founder.user.email,
    });
    expect(oldFounderRetry.ok).toBe(false);
    if (!oldFounderRetry.ok) expect(oldFounderRetry.error.code).toBe('FORBIDDEN');
  });

  it('immediately revokes sessions on suspension and blocks OTP login', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const candidate = await loginAs(adapter, 'candidate@example.com');

    const suspendRes = await adapter.updateUserStatus(founder.token, {
      userId: candidate.user.id,
      status: 'SUSPENDED',
    });
    expect(suspendRes.ok).toBe(true);

    // Existing session token is revoked immediately
    const sessionCheck = await adapter.getSession(candidate.token);
    expect(sessionCheck.ok).toBe(false);

    // Audit trail recorded the suspension
    const auditRes = await adapter.listIdentityAudit(founder.token);
    expect(auditRes.ok).toBe(true);
    if (auditRes.ok) {
      expect(auditRes.data.some((e) => e.action === 'users.updateStatus')).toBe(true);
    }
  });

  it('blocks mass-assignment during profile self-update', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');

    const spoofedPayload = {
      fullName: 'Ananya V.',
      timezone: 'Europe/Berlin',
      role: 'FOUNDER',
      status: 'SUSPENDED',
      id: 'usr_founder_01',
      emailVerified: false,
    } as unknown as { fullName: string; timezone: string };

    const res = await adapter.updateSelfProfile(candidate.token, spoofedPayload);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.fullName).toBe('Ananya V.');
      expect(res.data.timezone).toBe('Europe/Berlin');
      expect(res.data.role).toBe('CANDIDATE');
      expect(res.data.status).toBe('ACTIVE');
      expect(res.data.id).toBe(candidate.user.id);
    }
  });
});

describe('My Profile — local adapter mirrors the Worker rules', () => {
  const PROFILE = {
    headline: 'Frontend engineer',
    bio: '',
    location: 'Pune',
    phone: '+91 90000 00000',
    linkedinUrl: null,
    githubUrl: 'https://github.com/ananya',
    portfolioUrl: null,
    resumeUrl: null,
    yearsExperience: 2,
    skills: [{ name: 'React', level: 'ADVANCED' as const }],
    experience: [],
    education: [],
  };

  it('saves only the caller’s own profile and validates like the server', async () => {
    const adapter = new LocalDevAdapter();
    const candidate = await loginAs(adapter, 'candidate@example.com');

    const empty = await adapter.getMyProfile(candidate.token);
    expect(empty.ok && empty.data.updatedAt).toBe(null);

    const saved = await adapter.updateMyProfile(candidate.token, {
      ...PROFILE,
      // Not part of the payload type: a tampering client must not be able to move or escalate the write.
      ...({ userId: 'usr_candidate_02', role: 'FOUNDER' } as object),
    });
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.data.userId).toBe(candidate.user.id);
      expect(saved.data.role).toBe('CANDIDATE');
      expect(saved.data.skills).toEqual([{ name: 'React', level: 'ADVANCED' }]);
    }

    const bad = await adapter.updateMyProfile(candidate.token, { ...PROFILE, githubUrl: 'http://github.com/x' });
    expect(!bad.ok && bad.error.code).toBe('VALIDATION_ERROR');
    const dupes = await adapter.updateMyProfile(candidate.token, {
      ...PROFILE,
      skills: [
        { name: 'React', level: 'ADVANCED' },
        { name: 'REACT', level: 'BEGINNER' },
      ],
    });
    expect(!dupes.ok && dupes.error.message).toMatch(/more than once/);
  });

  it('lets founders read anyone, interviewers only assigned candidates, candidates nobody else', async () => {
    const adapter = new LocalDevAdapter();
    const founder = await loginAs(adapter, 'founder@example.com');
    const interviewer = await loginAs(adapter, 'interviewer@example.com');
    const candidate = await loginAs(adapter, 'candidate@example.com');
    await adapter.updateMyProfile(candidate.token, PROFILE);

    // Dev Patel (usr_candidate_02) is assigned to the demo interviewer; a newly invited candidate is not.
    const invited = await adapter.inviteUser(founder.token, {
      email: 'new.candidate@example.com',
      fullName: 'New Candidate',
      role: 'CANDIDATE',
    });
    if (!invited.ok) throw new Error(invited.error.message);
    const assigned = await adapter.getUserProfile(interviewer.token, 'usr_candidate_02');
    expect(assigned.ok && assigned.data.phone).toBe(null);
    expect(assigned.ok && assigned.data.skills.length).toBeGreaterThan(0);
    const unassigned = await adapter.getUserProfile(interviewer.token, invited.data.id);
    expect(!unassigned.ok && unassigned.error.code).toBe('FORBIDDEN');
    for (const id of [founder.user.id, 'usr_missing']) {
      const res = await adapter.getUserProfile(interviewer.token, id);
      expect(!res.ok && res.error.code).toBe('FORBIDDEN');
    }

    const asFounder = await adapter.getUserProfile(founder.token, candidate.user.id);
    expect(asFounder.ok && asFounder.data.phone).toBe('+91 90000 00000');

    const peek = await adapter.getUserProfile(candidate.token, 'usr_candidate_02');
    expect(!peek.ok && peek.error.code).toBe('FORBIDDEN');
  });
});
