import { describe, expect, it } from 'vitest';
import {
  canonicalEmail,
  coercePersonName,
  formatPhone,
  inviteUserSchema,
  parseBulkInvite,
  validateEmailAddress,
  validatePersonName,
  validatePhone,
} from '../../shared/identity';
import { validateMyProfile } from '../../shared/profile';

describe('validatePersonName', () => {
  const accepted: Array<[string, string, string?]> = [
    ['apostrophe', "O'Brien"],
    ['typographic apostrophe', 'O’Brien'],
    ['hyphenated given name', 'Mary-Jane Watson'],
    ['Spanish accents and tilde', 'José Ñúñez'],
    ['Chinese', '李小龙'],
    ['Vietnamese (stacked diacritics)', 'Nguyễn Văn A'],
    ['Arabic', 'محمد'],
    ['Devanagari with combining marks', 'अनन्या वर्मा'],
    ['Tamil', 'செந்தில் குமார்'],
    ['Persian with ZWNJ between letters', 'مهر\u200Cنوش'],
    ['mononym', 'Björk'],
    ['hyphenated French', 'Jean-Luc Picard'],
    ['digits with letters (legal-name edge case)', 'X Æ A-12'],
    ['title and initials', 'Dr. J. R. R. Tolkien'],
    ['suffix with comma', 'Martin Luther King, Jr.'],
    ['Dutch particle starting with an apostrophe', "Gerard 't Hooft"],
    ['Catalan middle dot', 'Gal·la Puig'],
    ['Japanese katakana middle dot', 'ジョン・スミス'],
    ['single letter', 'Q'],
    ['Hawaiian ʻokina (a letter)', 'Kaʻiulani'],
    ['exactly 100 characters', 'a'.repeat(100)],
  ];
  it.each(accepted)('accepts %s: %s', (_label, input) => {
    const r = validatePersonName(input);
    expect(r).toEqual({ ok: true, value: input.normalize('NFC') });
  });

  it('trims, collapses inner whitespace (tabs, NBSP, newlines) and NFC-normalises', () => {
    expect(validatePersonName('  Ana\t\u00A0 María \n López ')).toEqual({ ok: true, value: 'Ana María López' });
    const decomposed = 'Jose\u0301'; // e + combining acute
    const r = validatePersonName(decomposed);
    expect(r.ok && r.value).toBe('Jos\u00E9');
    expect(r.ok && r.value.length).toBe(4);
  });

  const rejected: Array<[string, unknown, RegExp]> = [
    ['empty', '', /required/],
    ['whitespace only', ' \t\u00A0 ', /required/],
    ['not text', 42, /must be text/],
    ['zero-width space injected', 'Ad\u200Bmin', /invisible character \(U\+200B\)/],
    ['zero-width joiner in a Latin name', 'Ad\u200Dmin', /invisible/],
    ['zero-width no-break space inside (a leading BOM is trimmed like whitespace)', 'Al\uFEFFice', /U\+FEFF/],
    ['soft hyphen', 'Al\u00ADice', /invisible/],
    ['right-to-left override (Trojan Source)', 'Alice \u202Egnp.exe', /U\+202E/],
    ['left-to-right isolate', '\u2066Bob\u2069', /invisible/],
    ['NUL control character', 'Bob\u0000', /invisible/],
    ['markup', '<script>alert(1)</script>', /"<"/],
    ['angle bracket alone', 'Bob <b>', /"<"/],
    ['emoji', 'Alice 😀', /"😀"/],
    ['symbol', 'Bob™', /"™"/],
    ['digits only', '12345', /must include letters/],
    ['punctuation only', "'-.", /must include letters|punctuation/],
    ['email instead of a name', 'bob@example.com', /"@"/],
    ['over 100 characters', 'a'.repeat(101), /at most 100/],
    ['leading hyphen', '-Bob', /start or end/],
    ['trailing comma', 'Bob,', /start or end/],
    ['doubled hyphen', 'Mary--Jane', /repeat/],
    ['ampersand', 'Tom & Jerry', /"&"/],
  ];
  it.each(rejected)('rejects %s', (_label, input, message) => {
    const r = validatePersonName(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(message);
  });

  it('uses the given label in messages', () => {
    const r = validatePersonName('', 'Full name');
    expect(!r.ok && r.message).toBe('Full name is required.');
  });

  it('coercePersonName salvages names from outside sources and falls back otherwise', () => {
    expect(coercePersonName('Asha 🚀 Rao', 'x')).toBe('Asha Rao');
    expect(coercePersonName('\u202EAsha', 'x')).toBe('Asha');
    expect(coercePersonName('😀😀', 'fallback')).toBe('fallback');
    expect(coercePersonName(undefined, 'fallback')).toBe('fallback');
    expect(coercePersonName('  Valid Name ', 'x')).toBe('Valid Name');
  });
});

describe('validateEmailAddress', () => {
  const accepted: Array<[string, string, string]> = [
    ['plain', 'neha@example.com', 'neha@example.com'],
    ['trimmed and lower-cased', '  Neha.Sharma@Example.COM ', 'neha.sharma@example.com'],
    ['plus addressing kept', 'neha+interviews@gmail.com', 'neha+interviews@gmail.com'],
    ['gmail dots kept (not provider-folded)', 'n.e.h.a@gmail.com', 'n.e.h.a@gmail.com'],
    ['subdomain', 'a@mail.cs.example.ac.in', 'a@mail.cs.example.ac.in'],
    ['hyphenated domain', 'a@my-company.io', 'a@my-company.io'],
    ['punycode domain accepted', 'a@xn--bcher-kva.de', 'a@xn--bcher-kva.de'],
    ['Unicode domain converted to punycode', 'a@bücher.de', 'a@xn--bcher-kva.de'],
    ['punycode TLD', 'a@example.xn--p1ai', 'a@example.xn--p1ai'],
    ['RFC atext characters', "o'brien_j-r@example.com", "o'brien_j-r@example.com"],
    ['64-character local part', `${'a'.repeat(64)}@example.com`, `${'a'.repeat(64)}@example.com`],
  ];
  it.each(accepted)('accepts %s', (_label, input, canonical) => {
    expect(validateEmailAddress(input)).toEqual({ ok: true, value: canonical });
  });

  const rejected: Array<[string, unknown, RegExp]> = [
    ['empty', '', /required/],
    ['not text', null, /must be text/],
    ['no @', 'neha.example.com', /exactly one @/],
    ['two @', 'a@b@example.com', /exactly one @/],
    ['inner space', 'neha sharma@example.com', /spaces/],
    ['tab', 'neha\t@example.com', /spaces/],
    ['zero-width space', 'ne\u200Bha@example.com', /invisible/],
    ['control character', 'neha\u0007@example.com', /invisible/],
    ['missing local part', '@example.com', /before the @/],
    ['missing domain', 'neha@', /domain/],
    ['no TLD', 'neha@localhost', /ending like \.com/],
    ['numeric TLD', 'neha@example.123', /ending like \.com/],
    ['single-letter TLD', 'neha@example.c', /ending like \.com/],
    ['IP literal', 'neha@[127.0.0.1]', /domain/],
    ['leading dot in local part', '.neha@example.com', /dot/],
    ['trailing dot in local part', 'neha.@example.com', /dot/],
    ['consecutive dots in local part', 'ne..ha@example.com', /dot/],
    ['consecutive dots in domain', 'neha@example..com', /domain/],
    ['domain label starting with hyphen', 'neha@-example.com', /domain/],
    ['non-ASCII local part', 'néha@example.com', /English letters/],
    ['quoted local part', '"neha sharma"@example.com', /spaces|character/],
    ['65-character local part', `${'a'.repeat(65)}@example.com`, /at most 64/],
    [
      'over 254 characters',
      `a@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(63)}.${'e'.repeat(63)}.com`,
      /at most 254/,
    ],
    ['markup', '<script>@example.com', /character/],
  ];
  it.each(rejected)('rejects %s', (_label, input, message) => {
    const r = validateEmailAddress(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(message);
  });

  it('canonicalEmail gives the comparison key and never throws', () => {
    expect(canonicalEmail(' A@B.COM ')).toBe('a@b.com');
    expect(canonicalEmail('A@Bücher.de')).toBe('a@xn--bcher-kva.de');
    expect(canonicalEmail('not an email')).toBe('not an email');
    expect(canonicalEmail(12)).toBe('');
  });
});

describe('validatePhone', () => {
  const accepted: Array<[string, unknown, string | null]> = [
    ['empty means not set', '', null],
    ['null means not set', null, null],
    ['India with spaces', '+91 98765 43210', '+919876543210'],
    ['US with brackets and dashes', '+1 (415) 555-0132', '+14155550132'],
    ['dots and slashes', '+44 20.7946/0958', '+442079460958'],
    ['00 international prefix', '0044 20 7946 0958', '+442079460958'],
    ['full-width digits', '＋９１ ９８７６５ ４３２１０', '+919876543210'],
    ['short (7 digits) Niue-style', '+683 4002', '+6834002'],
    ['15 digits max', '+123456789012345', '+123456789012345'],
  ];
  it.each(accepted)('accepts %s', (_label, input, expected) => {
    expect(validatePhone(input)).toEqual({ ok: true, value: expected });
  });

  const rejected: Array<[string, unknown, RegExp]> = [
    ['no country code', '98765 43210', /country code/],
    ['letters', '+91 98765 ABCDE', /only contain digits/],
    ['plus in the middle', '91+98765', /only contain digits/],
    ['too few digits', '+91 123', /7 to 15 digits/],
    ['more than 15 digits', '+1234567890123456', /7 to 15 digits|at most 30/],
    ['country code starting with 0', '+0 98765 43210', /never starts with 0/],
    ['too long input', `+91 ${'9 '.repeat(20)}`, /at most 30/],
    ['not text', 919876543210, /must be text/],
  ];
  it.each(rejected)('rejects %s', (_label, input, message) => {
    const r = validatePhone(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(message);
  });

  it('formats stored numbers for display', () => {
    expect(formatPhone('+919876543210')).toBe('+91 98765 43210');
    expect(formatPhone('+14155550132')).toBe('+1 415 555 0132');
    expect(formatPhone('+442079460958')).toBe('+442079460958');
    expect(formatPhone('+91 98765 43210')).toBe('+91 98765 43210'); // legacy stored value as-is
    expect(formatPhone(null)).toBe('');
  });
});

describe('profile schema uses the shared rules', () => {
  const base = { headline: '', bio: '', location: '', skills: [], experience: [], education: [] };
  it('normalises name and phone, validates timezone against Intl', () => {
    const r = validateMyProfile({
      ...base,
      fullName: '  José   Ñúñez ',
      phone: '+91 98765 43210',
      timezone: 'Asia/Kolkata',
    });
    expect(r.ok && r.data.fullName).toBe('José Ñúñez');
    expect(r.ok && r.data.phone).toBe('+919876543210');
    expect(validateMyProfile({ ...base, timezone: 'Mars/Olympus' })).toMatchObject({ ok: false });
    expect(validateMyProfile({ ...base, fullName: 'Ad\u200Bmin' })).toMatchObject({
      ok: false,
      fieldErrors: { fullName: expect.stringMatching(/invisible/) },
    });
    expect(validateMyProfile({ ...base, phone: '98765 43210' })).toMatchObject({
      ok: false,
      fieldErrors: { phone: expect.stringMatching(/country code/) },
    });
  });
});

describe('inviteUserSchema', () => {
  it('canonicalises and validates an invite', () => {
    const r = inviteUserSchema.safeParse({
      email: ' Neha@Example.com ',
      fullName: ' Neha  Sharma ',
      role: 'CANDIDATE',
    });
    expect(r.success && r.data).toEqual({ email: 'neha@example.com', fullName: 'Neha Sharma', role: 'CANDIDATE' });
    const bad = inviteUserSchema.safeParse({ email: 'x', fullName: '<b>', role: 'ADMIN' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues.map((i) => i.path[0])).toEqual(['email', 'fullName', 'role']);
  });
});

describe('parseBulkInvite', () => {
  it('reads the supported line formats, skips blanks and a header, and flags each bad line', () => {
    const text = [
      'name,email',
      'Neha Sharma <Neha@Example.com>',
      '',
      '"Sharma, Ravi", ravi@example.com',
      'arjun@example.com, Arjun Mehta',
      'Li Wei\tli.wei@example.cn',
      'No Email Here',
      'Bad Mail <bad@@example.com>',
      '<nobody@example.com>',
      'Again <NEHA@example.com>',
      'Emoji 😀 <emoji@example.com>',
    ].join('\n');
    const lines = parseBulkInvite(text);
    expect(lines.map((l) => [l.line, l.fullName, l.email, l.error ?? null])).toEqual([
      [2, 'Neha Sharma', 'neha@example.com', null],
      [4, 'Sharma, Ravi', 'ravi@example.com', null],
      [5, 'Arjun Mehta', 'arjun@example.com', null],
      [6, 'Li Wei', 'li.wei@example.cn', null],
      [7, 'No Email Here', '', expect.stringMatching(/No email/)],
      [8, 'Bad Mail', 'bad@@example.com', expect.stringMatching(/exactly one @/)],
      [9, '', 'nobody@example.com', expect.stringMatching(/No name/)],
      [10, 'Again', 'neha@example.com', 'Same email as line 2.'],
      [11, 'Emoji 😀', 'emoji@example.com', expect.stringMatching(/"😀"/)],
    ]);
  });

  it('caps a paste at 200 invites', () => {
    const text = Array.from(
      { length: 201 },
      (_, i) => `User ${String.fromCharCode(65 + (i % 26))} <u${i}@example.com>`,
    ).join('\n');
    const lines = parseBulkInvite(text);
    expect(lines.filter((l) => !l.error)).toHaveLength(200);
    expect(lines.at(-1)?.error).toMatch(/200/);
  });
});
