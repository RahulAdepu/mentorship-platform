import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestApp, createTestDb, seedTestData, insertSession, authedRequest, TEST_IDS } from '../test-helpers';
import type { UserProfileDTO } from '../../../shared/profile';

vi.stubGlobal(
  'fetch',
  vi.fn(async () => new Response(JSON.stringify({ id: 'mock' }), { status: 200 })),
);

const SECRET = 'test-session-secret-at-least-32-chars';
const OTHER_CANDIDATE_ID = 'usr_candidt0002';
const OTHER_INTERVIEWER_ID = 'usr_intervw0002';

const FULL_PROFILE = {
  headline: '  Backend engineer  ',
  bio: 'I build APIs.',
  location: 'Pune, India',
  phone: '+91 98765 43210',
  linkedinUrl: 'https://www.linkedin.com/in/test',
  githubUrl: 'https://github.com/test',
  portfolioUrl: '',
  yearsExperience: 4,
  skills: [
    { name: 'TypeScript', level: 'ADVANCED' },
    { name: 'SQL', level: 'INTERMEDIATE' },
  ],
  experience: [
    { company: 'Acme', title: 'Engineer', startDate: '2021-01', endDate: null, description: 'APIs' },
    { company: 'Beta', title: 'Intern', startDate: '2020-05', endDate: '2020-08', description: '' },
  ],
  education: [{ institution: 'IIT', degree: 'B.Tech', field: 'CS', startYear: 2016, endYear: 2020 }],
};

describe('Profile routes', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: ReturnType<typeof createTestApp>;
  let founderToken: string;
  let interviewerToken: string;
  let otherInterviewerToken: string;
  let candidateToken: string;
  let otherCandidateToken: string;

  const call = (path: string, token: string, init: RequestInit = {}) => app.request(authedRequest(path, token, init));
  const put = (token: string, body: unknown) =>
    call('/api/me/profile', token, { method: 'PUT', body: JSON.stringify(body) });
  const data = async (res: Response) => ((await res.json()) as { data: UserProfileDTO }).data;
  const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;

  beforeAll(async () => {
    db = await createTestDb();
    app = createTestApp(db.db);
    await seedTestData(db.db);
    const now = new Date().toISOString();
    const addUser = (id: string, email: string, name: string, role: string) =>
      db.db
        .prepare(
          `INSERT INTO users (id, email, full_name, role, email_verified, status, timezone, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, 'ACTIVE', 'Asia/Kolkata', ?, ?)`,
        )
        .bind(id, email, name, role, now, now)
        .run();
    await addUser(OTHER_CANDIDATE_ID, 'candidate2@test.com', 'Other Candidate', 'CANDIDATE');
    await addUser(OTHER_INTERVIEWER_ID, 'interviewer2@test.com', 'Other Interviewer', 'INTERVIEWER');

    // The first interviewer is assigned to the first candidate only.
    await db.db
      .prepare(
        `INSERT INTO bookings (id, slot_id, candidate_id, interviewer_id, status, attendance, topic_note, cancel_reason, calendar_sync_status, idempotency_key, created_at, updated_at)
         VALUES ('bkg_prof000001', 'slt_test000001', ?, ?, 'CONFIRMED', 'PENDING', '', '', 'NOT_STARTED', 'idem-prof-001', ?, ?)`,
      )
      .bind(TEST_IDS.CANDIDATE_ID, TEST_IDS.INTERVIEWER_ID, now, now)
      .run();

    founderToken = await insertSession(db.db, TEST_IDS.FOUNDER_ID, SECRET);
    interviewerToken = await insertSession(db.db, TEST_IDS.INTERVIEWER_ID, SECRET);
    otherInterviewerToken = await insertSession(db.db, OTHER_INTERVIEWER_ID, SECRET);
    candidateToken = await insertSession(db.db, TEST_IDS.CANDIDATE_ID, SECRET);
    otherCandidateToken = await insertSession(db.db, OTHER_CANDIDATE_ID, SECRET);
  });
  afterAll(() => db.close());

  describe('GET /api/me/profile', () => {
    it('requires a session', async () => {
      const res = await app.request('http://localhost/api/me/profile');
      expect(res.status).toBe(401);
    });

    it('returns an empty profile with the account details before the first save', async () => {
      const res = await call('/api/me/profile', otherCandidateToken);
      expect(res.status).toBe(200);
      const p = await data(res);
      expect(p).toMatchObject({
        userId: OTHER_CANDIDATE_ID,
        fullName: 'Other Candidate',
        email: 'candidate2@test.com',
        role: 'CANDIDATE',
        headline: '',
        skills: [],
        experience: [],
        education: [],
        phone: null,
        updatedAt: null,
      });
    });
  });

  describe('PUT /api/me/profile', () => {
    it('has no resume link any more: a stray resumeUrl from an old client is ignored, not stored', async () => {
      const res = await put(candidateToken, { ...FULL_PROFILE, resumeUrl: 'https://example.com/cv.pdf' });
      expect(res.status).toBe(200);
      expect(await data(res)).not.toHaveProperty('resumeUrl');
      const cols = await db.db.prepare("SELECT name FROM pragma_table_info('user_profiles')").all<{ name: string }>();
      expect(cols.results.map((c) => c.name)).not.toContain('resume_url');
    });

    it('saves the callerâ€™s profile, trims text and writes an audit entry', async () => {
      const res = await put(candidateToken, FULL_PROFILE);
      expect(res.status).toBe(200);
      const p = await data(res);
      expect(p.headline).toBe('Backend engineer');
      expect(p.portfolioUrl).toBeNull();
      expect(p.skills).toHaveLength(2);
      expect(p.experience[0]!.endDate).toBeNull();
      expect(p.phone).toBe('+919876543210'); // stored as E.164
      expect(p.updatedAt).toBeTruthy();

      const again = await data(await call('/api/me/profile', candidateToken));
      expect(again.education).toEqual(FULL_PROFILE.education);

      const audit = await db.db
        .prepare("SELECT actor_id, entity_id, diff_sanitized FROM audit_logs WHERE action = 'profile.updateSelf'")
        .first<{ actor_id: string; entity_id: string; diff_sanitized: string }>();
      expect(audit).toMatchObject({ actor_id: TEST_IDS.CANDIDATE_ID, entity_id: TEST_IDS.CANDIDATE_ID });
      expect(audit!.diff_sanitized).not.toContain('98765'); // no phone number in the audit trail
    });

    it('updates again in place (upsert) and can change name and timezone', async () => {
      const res = await put(candidateToken, {
        ...FULL_PROFILE,
        headline: 'Platform engineer',
        fullName: '  Renamed Candidate ',
        timezone: 'Europe/London',
      });
      expect(res.status).toBe(200);
      const p = await data(res);
      expect(p).toMatchObject({
        headline: 'Platform engineer',
        fullName: 'Renamed Candidate',
        timezone: 'Europe/London',
      });
      const count = await db.db
        .prepare('SELECT COUNT(*) AS n FROM user_profiles WHERE user_id = ?')
        .bind(TEST_IDS.CANDIDATE_ID)
        .first<{ n: number }>();
      expect(count!.n).toBe(1);
    });

    it('ignores attempts to edit someone else or escalate the role', async () => {
      const res = await put(otherCandidateToken, {
        ...FULL_PROFILE,
        headline: 'Hijack',
        userId: TEST_IDS.CANDIDATE_ID,
        user_id: TEST_IDS.CANDIDATE_ID,
        role: 'FOUNDER',
        email: 'candidate@test.com',
      });
      expect(res.status).toBe(200);
      const p = await data(res);
      expect(p.userId).toBe(OTHER_CANDIDATE_ID);
      expect(p.role).toBe('CANDIDATE');
      expect(p.email).toBe('candidate2@test.com');
      const victim = await data(await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, founderToken));
      expect(victim.headline).toBe('Platform engineer');
    });

    it('has no route for writing another userâ€™s profile', async () => {
      const res = await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, otherCandidateToken, {
        method: 'PUT',
        body: JSON.stringify({ ...FULL_PROFILE, headline: 'Hijack' }),
      });
      expect(res.status).toBe(404);
    });

    const invalid: Array<[string, Record<string, unknown>, RegExp]> = [
      ['a headline over 120 characters', { headline: 'x'.repeat(121) }, /headline/i],
      ['a bio over 2000 characters', { bio: 'x'.repeat(2001) }, /about/i],
      ['an http:// link', { linkedinUrl: 'http://linkedin.com/in/x' }, /https/i],
      ['a javascript: link', { portfolioUrl: 'javascript:alert(1)' }, /https/i],
      ['years of experience over 60', { yearsExperience: 61 }, /at most 60/i],
      ['negative years of experience', { yearsExperience: -1 }, /negative/i],
      [
        'duplicate skills (case-insensitive)',
        {
          skills: [
            { name: 'React', level: 'EXPERT' },
            { name: 'react', level: 'BEGINNER' },
          ],
        },
        /more than once/i,
      ],
      [
        'more than 50 skills',
        { skills: Array.from({ length: 51 }, (_, i) => ({ name: `Skill ${i}`, level: 'BEGINNER' })) },
        /at most 50/i,
      ],
      ['an unknown skill level', { skills: [{ name: 'Go', level: 'GURU' }] }, /skill level/i],
      [
        'more than 20 experience entries',
        {
          experience: Array.from({ length: 21 }, () => ({
            company: 'A',
            title: 'B',
            startDate: '2020-01',
            endDate: null,
            description: '',
          })),
        },
        /at most 20/i,
      ],
      [
        'an invalid start month',
        { experience: [{ company: 'A', title: 'B', startDate: '2020-13', endDate: null, description: '' }] },
        /month/i,
      ],
      [
        'an end month before the start',
        { experience: [{ company: 'A', title: 'B', startDate: '2020-06', endDate: '2020-01', description: '' }] },
        /before the start/i,
      ],
      [
        'more than 10 education entries',
        {
          education: Array.from({ length: 11 }, () => ({
            institution: 'U',
            degree: 'D',
            field: '',
            startYear: 2010,
            endYear: 2014,
          })),
        },
        /at most 10/i,
      ],
      [
        'an end year before the start year',
        { education: [{ institution: 'U', degree: 'D', field: '', startYear: 2015, endYear: 2010 }] },
        /before the start/i,
      ],
      ['an unknown timezone', { timezone: 'Not/AZone' }, /timezone/i],
      ['markup in the name', { fullName: '<b>Bob</b>' }, /"<"/],
      ['a name without letters', { fullName: '12' }, /letters/i],
      ['a zero-width character in the name', { fullName: 'Ad\u200Bmin' }, /invisible/i],
      ['a phone number without a country code', { phone: '98765 43210' }, /country code/i],
      ['letters in the phone number', { phone: 'call me' }, /phone/i],
    ];

    for (const [what, patch, message] of invalid) {
      it(`rejects ${what}`, async () => {
        const res = await put(otherCandidateToken, { ...FULL_PROFILE, ...patch });
        expect(res.status).toBe(400);
        const error = await errorOf(res);
        expect(error.code).toBe('VALIDATION_ERROR');
        expect(error.message).toMatch(message);
      });
    }

    it('rejects a body that is not an object', async () => {
      const res = await call('/api/me/profile', candidateToken, { method: 'PUT', body: '[]' });
      expect(res.status).toBe(400);
    });

    it('leaves the stored profile untouched after a rejected update', async () => {
      await put(candidateToken, { ...FULL_PROFILE, headline: 'y'.repeat(500) });
      const p = await data(await call('/api/me/profile', candidateToken));
      expect(p.headline).toBe('Platform engineer');
    });
  });

  describe('GET /api/users/:id/profile', () => {
    it('lets a founder read any profile, phone included', async () => {
      const res = await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, founderToken);
      expect(res.status).toBe(200);
      expect((await data(res)).phone).toBe('+919876543210');
      expect((await call(`/api/users/${TEST_IDS.INTERVIEWER_ID}/profile`, founderToken)).status).toBe(200);
    });

    it('returns 404 to a founder for an unknown user', async () => {
      expect((await call('/api/users/usr_missing/profile', founderToken)).status).toBe(404);
    });

    it('lets an interviewer read an assigned candidate, without the phone number', async () => {
      const res = await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, interviewerToken);
      expect(res.status).toBe(200);
      const p = await data(res);
      expect(p.headline).toBe('Platform engineer');
      expect(p.phone).toBeNull();
    });

    it('refuses an interviewer for unassigned candidates, staff and unknown ids alike', async () => {
      for (const id of [OTHER_CANDIDATE_ID, TEST_IDS.FOUNDER_ID, OTHER_INTERVIEWER_ID, 'usr_missing']) {
        expect((await call(`/api/users/${id}/profile`, interviewerToken)).status).toBe(403);
      }
      expect((await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, otherInterviewerToken)).status).toBe(403);
    });

    it('stops counting an assignment once the booking is cancelled', async () => {
      await db.db.prepare("UPDATE bookings SET status = 'CANCELLED' WHERE id = 'bkg_prof000001'").run();
      expect((await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, interviewerToken)).status).toBe(403);
      await db.db.prepare("UPDATE bookings SET status = 'CONFIRMED' WHERE id = 'bkg_prof000001'").run();
      expect((await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, interviewerToken)).status).toBe(200);
    });

    it('refuses a candidate reading anyone else', async () => {
      for (const id of [OTHER_CANDIDATE_ID, TEST_IDS.INTERVIEWER_ID, TEST_IDS.FOUNDER_ID]) {
        const res = await call(`/api/users/${id}/profile`, candidateToken);
        expect(res.status).toBe(403);
        expect((await errorOf(res)).code).toBe('FORBIDDEN');
      }
    });

    it('lets anyone read their own profile here too', async () => {
      const res = await call(`/api/users/${TEST_IDS.CANDIDATE_ID}/profile`, candidateToken);
      expect(res.status).toBe(200);
      expect((await data(res)).phone).toBe('+919876543210');
    });
  });

  it('removes the profile together with its user', async () => {
    await db.db.exec('PRAGMA foreign_keys = ON');
    await db.db.prepare('DELETE FROM audit_logs').run();
    await db.db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(OTHER_CANDIDATE_ID).run();
    await db.db.prepare('DELETE FROM users WHERE id = ?').bind(OTHER_CANDIDATE_ID).run();
    const row = await db.db
      .prepare('SELECT COUNT(*) AS n FROM user_profiles WHERE user_id = ?')
      .bind(OTHER_CANDIDATE_ID)
      .first<{ n: number }>();
    expect(row!.n).toBe(0);
  });
});
