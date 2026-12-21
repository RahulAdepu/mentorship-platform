import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Runs the real backend/gas/*.gs files in Node against in-memory stand-ins for Google's services.
 * The fake sheet copies the part of Google Sheets that causes real bugs: plain strings written to
 * a cell are parsed into dates, booleans, numbers or formulas unless they start with an apostrophe.
 */
const GAS_DIR = path.resolve(process.cwd(), 'backend/gas');

type Cell = string | number | boolean | Date;

function coerceCell(value: unknown): Cell {
  if (typeof value !== 'string') return value as Cell;
  if (value.startsWith("'")) return value.slice(1);
  if (value.startsWith('=')) return '#ERROR!';
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  if (value !== '' && !Number.isNaN(Number(value))) return Number(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00+05:30`);
  return value;
}

class FakeSheet {
  rows: Cell[][] = [];

  getLastRow() {
    return this.rows.length;
  }
  appendRow(row: unknown[]) {
    this.rows.push(row.map(coerceCell));
  }
  deleteRow(index: number) {
    this.rows.splice(index - 1, 1);
  }
  setFrozenRows() {}
  protect() {
    return { setDescription: () => ({ setWarningOnly() {} }) };
  }
  getRange(row: number, col: number, numRows: number, numCols: number) {
    return {
      getValues: () =>
        Array.from({ length: numRows }, (_, r) =>
          Array.from({ length: numCols }, (_c, c) => this.rows[row - 1 + r]?.[col - 1 + c] ?? ''),
        ),
      setValues: (values: unknown[][]) => {
        values.forEach((vals, r) => {
          const target = (this.rows[row - 1 + r] ??= []);
          vals.forEach((v, c) => (target[col - 1 + c] = coerceCell(v)));
        });
      },
      setFontWeight() {},
    };
  }
}

export class FakeEvent {
  deleted = false;
  constructor(
    readonly id: string,
    public title: string,
    public start: Date,
    public end: Date,
    public description: string,
    public guests: string[],
  ) {}
  getId() {
    return this.id;
  }
  setTitle(t: string) {
    this.title = t;
  }
  setTime(s: Date, e: Date) {
    this.start = s;
    this.end = e;
  }
  setDescription(d: string) {
    this.description = d;
  }
  getGuestList() {
    return this.guests.map((g) => ({ getEmail: () => g }));
  }
  addGuest(g: string) {
    this.guests.push(g);
  }
  removeGuest(g: string) {
    this.guests = this.guests.filter((x) => x !== g);
  }
  deleteEvent() {
    this.deleted = true;
  }
}

export interface Mail {
  to: string;
  subject: string;
  body: string;
}

export function createGas(founderEmail = 'founder@example.com') {
  const sheets = new Map<string, FakeSheet>();
  const cache = new Map<string, { value: string; expires: number }>();
  const outbox: Mail[] = [];
  const events: FakeEvent[] = [];
  const triggers: string[] = [];
  const state = { mailQuota: 100, mailError: '', calendarError: '', scriptLockHeld: false };
  const props: Record<string, string> = {
    SPREADSHEET_ID: 'sheet',
    OTP_PEPPER: 'test-pepper-test-pepper-test-pepper',
    FOUNDER_EMAIL: founderEmail,
    APP_ENV: 'test',
    APP_URL: 'https://app.example.com',
  };

  const spreadsheet = {
    getSheetByName: (name: string) => sheets.get(name) ?? null,
    insertSheet: (name: string) => {
      const sheet = new FakeSheet();
      sheets.set(name, sheet);
      return sheet;
    },
    getSpreadsheetTimeZone: () => 'Asia/Kolkata',
  };

  const calendar = {
    getEventById: (id: string) => events.find((e) => e.id === id && !e.deleted) ?? null,
    createEvent: (title: string, start: Date, end: Date, o: { description: string; guests: string }) => {
      if (state.calendarError) throw new Error(state.calendarError);
      const event = new FakeEvent(
        `evt_${events.length + 1}`,
        title,
        start,
        end,
        o.description,
        o.guests.split(',').filter(Boolean),
      );
      events.push(event);
      return event;
    },
  };

  const makeLock = (isHeld: () => boolean, set: (v: boolean) => void) => ({
    tryLock: () => (isHeld() ? false : (set(true), true)),
    releaseLock: () => set(false),
  });
  let userLockHeld = false;

  const sandbox: Record<string, unknown> = {
    console: { error() {}, log() {} },
    SpreadsheetApp: { openById: () => spreadsheet, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props[k] ?? null }) },
    LockService: {
      getScriptLock: () =>
        makeLock(
          () => state.scriptLockHeld,
          (v) => (state.scriptLockHeld = v),
        ),
      getUserLock: () =>
        makeLock(
          () => userLockHeld,
          (v) => (userLockHeld = v),
        ),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => {
          const hit = cache.get(k);
          return hit && hit.expires > Date.now() ? hit.value : null;
        },
        put: (k: string, value: string, ttl: number) => cache.set(k, { value, expires: Date.now() + ttl * 1000 }),
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (_alg: string, input: string) =>
        Array.from(createHash('sha256').update(input, 'utf8').digest(), (b) => (b > 127 ? b - 256 : b)),
      getUuid: () => randomUUID(),
      formatDate: (date: Date, timeZone: string, pattern: string) =>
        pattern === 'yyyy-MM-dd'
          ? new Intl.DateTimeFormat('en-CA', { timeZone }).format(date)
          : new Intl.DateTimeFormat('en-GB', { timeZone, dateStyle: 'full', timeStyle: 'short' }).format(date),
    },
    MailApp: {
      getRemainingDailyQuota: () => state.mailQuota,
      sendEmail: (mail: Mail) => {
        if (state.mailError) throw new Error(state.mailError);
        state.mailQuota -= 1;
        outbox.push(mail);
      },
    },
    CalendarApp: { getDefaultCalendar: () => calendar, getCalendarById: () => calendar },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text: string) => ({ setMimeType: () => text }),
    },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((name) => ({ getHandlerFunction: () => name })),
      deleteTrigger: (t: { getHandlerFunction(): string }) =>
        triggers.splice(triggers.indexOf(t.getHandlerFunction()), 1),
      newTrigger: (name: string) => {
        const builder = {
          timeBased: () => builder,
          everyMinutes: () => builder,
          everyDays: () => builder,
          atHour: () => builder,
          create: () => triggers.push(name),
        };
        return builder;
      },
    },
  };
  // Follow the test's fake clock.
  Object.defineProperty(sandbox, 'Date', { get: () => globalThis.Date, configurable: true });

  const context = vm.createContext(sandbox);
  for (const file of readdirSync(GAS_DIR)
    .filter((f) => f.endsWith('.gs'))
    .sort()) {
    vm.runInContext(readFileSync(path.join(GAS_DIR, file), 'utf8'), context, { filename: file });
  }
  const call = <T>(expression: string): T => vm.runInContext(expression, context) as T;
  call('initializeDatabase()');

  const post = (body: unknown) => {
    sandbox.__body = JSON.stringify(body);
    return JSON.parse(call<string>('doPost({ postData: { contents: __body } })'));
  };

  return {
    state,
    props,
    outbox,
    events,
    triggers,
    call,
    post,
    /** Stored cells of one table, as objects. */
    table(name: string): Array<Record<string, Cell>> {
      const [headers, ...rows] = sheets.get(name)!.rows;
      return rows.map((r) => Object.fromEntries(headers!.map((h, i) => [String(h), r[i] ?? ''])));
    },
    /** Stand-in for window.fetch that hands the request to doPost. */
    fetch: async (_url: unknown, init?: { body?: unknown }) => {
      sandbox.__body = String(init?.body);
      const text = call<string>('doPost({ postData: { contents: __body } })');
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    },
    lastCode(email: string): string {
      const mail = outbox.filter((m) => m.to === email && /verification code is/.test(m.body)).pop();
      const code = mail && /code is: (\d{6})/.exec(mail.body)?.[1];
      if (!code) throw new Error(`No sign-in code was emailed to ${email}`);
      return code;
    },
  };
}

export type Gas = ReturnType<typeof createGas>;
