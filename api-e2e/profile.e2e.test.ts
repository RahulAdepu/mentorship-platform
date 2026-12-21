/* eslint-disable @typescript-eslint/no-explicit-any -- untyped JSON from the wire */
/**
 * My Profile endpoints against the real Worker and local D1 (run through api-e2e/run.ps1).
 * Self-contained: it signs in the founder (bootstrapping if needed) and invites its own people.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Client, expectError, okData, saturday, signIn } from './helpers';

const FOUNDER = 'founder@e2e.test';
const P_INTERVIEWER = 'prof-interviewer@e2e.test';
const P_OTHER_INTERVIEWER = 'prof-interviewer2@e2e.test';
const P_CANDIDATE = 'prof-candidate@e2e.test';
const P_OTHER_CANDIDATE = 'prof-candidate2@e2e.test';

const PROFILE = {
  headline: 'Backend engineer',
  bio: 'APIs and databases.',
  location: 'Pune',
  phone: '+91 98765 00000',
  linkedinUrl: 'https://www.linkedin.com/in/prof',
  githubUrl: null,
  portfolioUrl: '',
  resumeUrl: 'https://example.com/cv.pdf',
  yearsExperience: 3,
  skills: [
    { name: 'Go', level: 'ADVANCED' },
    { name: 'SQL', level: 'EXPERT' },
  ],
  experience: [{ company: 'Acme', title: 'Engineer', startDate: '2022-01', endDate: null, description: '' }],
  education: [{ institution: 'Uni', degree: 'BSc', field: 'CS', startYear: 2018, endYear: 2021 }],
};

let founder: Client;
let interviewer: Client;
let otherInterviewer: Client;
let candidate: Client;
let otherCandidate: Client;
const ids: Record<string, string> = {};

const put = (c: Client, body: unknown) => c.req('PUT', '/api/me/profile', body);

beforeAll(async () => {
  founder = await signIn(FOUNDER);
  for (const [email, fullName, role] of [
    [P_INTERVIEWER, 'Pia Interviewer', 'INTERVIEWER'],
    [P_OTHER_INTERVIEWER, 'Paul Interviewer', 'INTERVIEWER'],
    [P_CANDIDATE, 'Pat Candidate', 'CANDIDATE'],
    [P_OTHER_CANDIDATE, 'Pam Candidate', 'CANDIDATE'],
  ] as const) {
    ids[email] = okData(await founder.post('/api/users/invite', { email, fullName, role }), 201).id;
  }
  interviewer = await signIn(P_INTERVIEWER);
  otherInterviewer = await signIn(P_OTHER_INTERVIEWER);
  candidate = await signIn(P_CANDIDATE);
  otherCandidate = await signIn(P_OTHER_CANDIDATE);

  // Book the first candidate on a far-off Saturday and assign the first interviewer.
  const date = saturday(9);
  const generated = await founder.post('/api/slots/generate', { dateIst: date });
  const slots =
    generated.status === 200 ? generated.body.data : okData(await founder.get(`/api/slots?dateIst=${date}`));
  const slot = slots.find((s: any) => s.slotType === 'INTERVIEW' && s.status === 'OPEN');
  const booking = okData(
    await founder.post('/api/admin/bookings', { candidateId: ids[P_CANDIDATE], slotId: slot.id }),
    201,
  );
  okData(await founder.post(`/api/admin/bookings/${booking.id}/assign`, { interviewerId: ids[P_INTERVIEWER] }));
});

describe('GET/PUT /api/me/profile', () => {
  it('requires a session', async () => {
    expectError(await new Client().get('/api/me/profile'), 401, 'UNAUTHORIZED');
  });

  it('starts empty with the account details', async () => {
    const p = okData(await candidate.get('/api/me/profile'));
    expect(p).toMatchObject({
      userId: ids[P_CANDIDATE],
      email: P_CANDIDATE,
      fullName: 'Pat Candidate',
      role: 'CANDIDATE',
      skills: [],
      updatedAt: null,
    });
  });

  it('saves and reloads the own profile; mass-assignment is ignored', async () => {
    const saved = okData(
      await put(candidate, {
        ...PROFILE,
        userId: ids[P_OTHER_CANDIDATE],
        role: 'FOUNDER',
        fullName: 'Pat C. Candidate',
      }),
    );
    expect(saved).toMatchObject({
      userId: ids[P_CANDIDATE],
      role: 'CANDIDATE',
      fullName: 'Pat C. Candidate',
      portfolioUrl: null,
      phone: '+91 98765 00000',
    });
    const again = okData(await candidate.get('/api/me/profile'));
    expect(again.skills).toEqual(PROFILE.skills);
    expect(again.experience[0].endDate).toBeNull();
    expect(okData(await otherCandidate.get('/api/me/profile')).headline).toBe('');
    expect(okData(await candidate.get('/auth/session')).fullName).toBe('Pat C. Candidate');
  });

  it('rejects invalid input with VALIDATION_ERROR and keeps the stored profile', async () => {
    const bad: Array<Record<string, unknown>> = [
      { headline: 'x'.repeat(121) },
      { resumeUrl: 'http://example.com/cv.pdf' },
      { yearsExperience: 99 },
      {
        skills: [
          { name: 'Go', level: 'ADVANCED' },
          { name: 'go', level: 'BEGINNER' },
        ],
      },
      { experience: [{ company: 'A', title: 'B', startDate: '2022-05', endDate: '2021-01', description: '' }] },
      { education: [{ institution: 'U', degree: 'D', field: '', startYear: 1800, endYear: null }] },
      { timezone: 'Mars/Olympus' },
    ];
    for (const patch of bad) expectError(await put(candidate, { ...PROFILE, ...patch }), 400, 'VALIDATION_ERROR');
    expectError(await candidate.req('PUT', '/api/me/profile', undefined, { rawBody: '{oops' }), 400);
    expect(okData(await candidate.get('/api/me/profile')).headline).toBe('Backend engineer');
  });

  it('refuses a write without a matching Origin (CSRF)', async () => {
    expectError(await candidate.req('PUT', '/api/me/profile', PROFILE, { origin: 'https://evil.example' }), 403);
  });

  it('writes an audit entry visible to admins', async () => {
    const audit = okData(await founder.get('/api/users/audit'));
    expect(audit.some((a: any) => a.action === 'profile.updateSelf' && a.entityId === ids[P_CANDIDATE])).toBe(true);
  });
});

describe('GET /api/users/:id/profile', () => {
  it('lets founders read anyone, phone included', async () => {
    expect(okData(await founder.get(`/api/users/${ids[P_CANDIDATE]}/profile`)).phone).toBe('+91 98765 00000');
    okData(await founder.get(`/api/users/${ids[P_INTERVIEWER]}/profile`));
    expectError(await founder.get('/api/users/usr_missing/profile'), 404);
  });

  it('lets the assigned interviewer read the candidate without the phone number', async () => {
    const p = okData(await interviewer.get(`/api/users/${ids[P_CANDIDATE]}/profile`));
    expect(p.headline).toBe('Backend engineer');
    expect(p.phone).toBeNull();
  });

  it('refuses interviewers for anyone not assigned to them', async () => {
    expectError(await otherInterviewer.get(`/api/users/${ids[P_CANDIDATE]}/profile`), 403, 'FORBIDDEN');
    expectError(await interviewer.get(`/api/users/${ids[P_OTHER_CANDIDATE]}/profile`), 403, 'FORBIDDEN');
    expectError(await interviewer.get(`/api/users/${ids[P_OTHER_INTERVIEWER]}/profile`), 403, 'FORBIDDEN');
    expectError(await interviewer.get('/api/users/usr_missing/profile'), 403, 'FORBIDDEN');
  });

  it('refuses candidates reading other people', async () => {
    expectError(await otherCandidate.get(`/api/users/${ids[P_CANDIDATE]}/profile`), 403, 'FORBIDDEN');
    expectError(await candidate.get(`/api/users/${ids[P_INTERVIEWER]}/profile`), 403, 'FORBIDDEN');
  });

  it('offers no way to write someone else’s profile', async () => {
    const res = await otherCandidate.req('PUT', `/api/users/${ids[P_CANDIDATE]}/profile`, {
      ...PROFILE,
      headline: 'Hijacked',
    });
    expect(res.status).toBe(404);
    expect(okData(await candidate.get('/api/me/profile')).headline).toBe('Backend engineer');
  });
});
