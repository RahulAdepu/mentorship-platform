/**
 * Google sign-in (OpenID Connect authorization-code flow with PKCE).
 *
 * Flow: GET /auth/google creates a random state, nonce and PKCE verifier, stores them in a short-lived
 * HttpOnly cookie (HMAC-signed with SESSION_SECRET), and redirects to Google with the state, the nonce
 * and the S256 code challenge. GET /auth/callback checks the state against the cookie, exchanges the code
 * (with the client secret and the PKCE verifier) at Google's token endpoint and validates the ID token's
 * claims.
 *
 * Why the ID token's signature is not checked against Google's JWKS: the token comes straight from
 * Google's token endpoint, over TLS, in the response to a request authenticated with our client secret
 * and bound to this browser by the PKCE verifier. OpenID Connect Core 1.0 §3.1.3.7 (6) allows TLS server
 * validation to stand in for the signature check in exactly this case, and Google's own docs say the
 * same. Skipping JWKS avoids a second network dependency (and its key-rotation and caching failure modes)
 * without weakening anything: an attacker who could forge that response could already forge TLS to
 * Google. All claims (iss, aud, azp, exp, iat, nonce, sub, email_verified) are still validated.
 */
import { hashToken, timingSafeEqual } from '../lib/crypto';

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

export const OAUTH_COOKIE = 'oauth_state';
export const OAUTH_COOKIE_TTL_SECONDS = 600;
export const CALLBACK_PATH = '/auth/callback';

/** Allowed clock skew when checking exp/iat. */
const CLOCK_SKEW_SECONDS = 300;

/** Error codes the login page understands (`/#/login?error=<code>`). */
export type GoogleLoginError =
  | 'cancelled'
  | 'expired'
  | 'not_verified'
  | 'not_allowed'
  /** Verified but unknown in invite-only mode: the login page offers an access request. */
  | 'not_registered'
  | 'suspended'
  | 'unavailable'
  | 'failed';

export class GoogleLoginFailure extends Error {
  constructor(
    readonly code: GoogleLoginError,
    detail: string,
  ) {
    super(detail);
  }
}

interface OAuthEnv {
  APP_ENV?: string;
  APP_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

/**
 * The frontend origin users sign in on, from the configured APP_URL only (never the request's Host
 * header, which a proxy or attacker controls). https is required outside development and tests.
 */
export function appOrigin(env: OAuthEnv): string | null {
  const raw = env.APP_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const devLike = env.APP_ENV === 'development' || env.APP_ENV === 'test';
    if (url.protocol === 'https:' || (devLike && url.protocol === 'http:')) return url.origin;
  } catch {
    // fall through
  }
  return null;
}

/** Google sign-in works only with a client id, a client secret and a valid APP_URL. */
export function isGoogleEnabled(env: OAuthEnv): boolean {
  return !!(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim() && appOrigin(env));
}

export function redirectUri(origin: string): string {
  return `${origin}${CALLBACK_PATH}`;
}

/**
 * Where to land after sign-in: a hash-router path such as `/candidate/slots`. Anything else, including
 * `//host`, `/\host`, schemes, query strings and encoded characters, falls back to `/`. The result is
 * always appended after `${APP_URL}/#`, so it cannot leave the app's origin anyway.
 */
export function safeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  if (raw.length > 100 || !/^\/[A-Za-z0-9_\-/]*$/.test(raw) || raw.startsWith('//')) return '/';
  if (raw === '/login') return '/';
  return raw;
}

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

export function randomToken(bytes = 32): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return base64url(arr);
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

export interface FlowState {
  /** state parameter */
  s: string;
  /** nonce */
  n: string;
  /** PKCE code verifier */
  v: string;
  /** return path (hash route) */
  r: string;
}

export function newFlow(returnPath: unknown): FlowState {
  return { s: randomToken(), n: randomToken(), v: randomToken(48), r: safeReturnPath(returnPath) };
}

/** Cookie value: base64url(JSON) + "." + HMAC, so it cannot be forged or altered client-side. */
export async function sealFlow(flow: FlowState, secret: string): Promise<string> {
  const body = base64url(new TextEncoder().encode(JSON.stringify(flow)));
  const mac = await hashToken(`oauth-flow|${body}`, secret);
  return `${body}.${mac}`;
}

export async function openFlow(value: string | undefined, secret: string): Promise<FlowState | null> {
  if (!value) return null;
  const dot = value.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  const expected = await hashToken(`oauth-flow|${body}`, secret);
  if (!timingSafeEqual(mac, expected)) return null;
  try {
    const parsed = JSON.parse(fromBase64url(body)) as Partial<FlowState>;
    if (![parsed.s, parsed.n, parsed.v, parsed.r].every((x) => typeof x === 'string' && x)) return null;
    return parsed as FlowState;
  } catch {
    return null;
  }
}

export function flowCookie(value: string, maxAge = OAUTH_COOKIE_TTL_SECONDS): string {
  return `${OAUTH_COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=${maxAge}`;
}

export const CLEAR_FLOW_COOKIE = flowCookie('', 0);

export async function buildAuthUrl(env: OAuthEnv, origin: string, flow: FlowState): Promise<string> {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', env.GOOGLE_CLIENT_ID!.trim());
  url.searchParams.set('redirect_uri', redirectUri(origin));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', flow.s);
  url.searchParams.set('nonce', flow.n);
  url.searchParams.set('code_challenge', await pkceChallenge(flow.v));
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('access_type', 'online');
  url.searchParams.set('prompt', 'select_account');
  return url.toString();
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
}

/** Exchange the code at Google's token endpoint and return the validated identity. */
export async function exchangeCode(
  env: OAuthEnv,
  origin: string,
  code: string,
  flow: FlowState,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleIdentity> {
  let resp: Response;
  try {
    resp = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!.trim(),
        client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
        redirect_uri: redirectUri(origin),
        grant_type: 'authorization_code',
        code_verifier: flow.v,
      }),
    });
  } catch (err) {
    throw new GoogleLoginFailure('failed', `token endpoint unreachable: ${(err as Error).message}`);
  }
  if (!resp.ok) throw new GoogleLoginFailure('failed', `token endpoint returned ${resp.status}`);

  let idToken: unknown;
  try {
    idToken = ((await resp.json()) as { id_token?: unknown }).id_token;
  } catch {
    throw new GoogleLoginFailure('failed', 'token endpoint returned non-JSON');
  }
  if (typeof idToken !== 'string') throw new GoogleLoginFailure('failed', 'no id_token in token response');
  return validateIdToken(idToken, env.GOOGLE_CLIENT_ID!.trim(), flow.n);
}

export function validateIdToken(idToken: string, clientId: string, nonce: string, nowMs = Date.now()): GoogleIdentity {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new GoogleLoginFailure('failed', 'malformed id_token');
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(fromBase64url(parts[1]!)) as Record<string, unknown>;
  } catch {
    throw new GoogleLoginFailure('failed', 'undecodable id_token');
  }
  if (!claims || typeof claims !== 'object') throw new GoogleLoginFailure('failed', 'undecodable id_token');

  if (typeof claims.iss !== 'string' || !GOOGLE_ISSUERS.has(claims.iss))
    throw new GoogleLoginFailure('failed', 'bad iss');
  const aud = claims.aud;
  const audOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId));
  if (!audOk) throw new GoogleLoginFailure('failed', 'bad aud');
  if (Array.isArray(aud) && aud.length > 1 && claims.azp !== clientId)
    throw new GoogleLoginFailure('failed', 'bad azp');
  const now = Math.floor(nowMs / 1000);
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now)
    throw new GoogleLoginFailure('expired', 'id_token expired');
  if (typeof claims.iat === 'number' && claims.iat - CLOCK_SKEW_SECONDS > now)
    throw new GoogleLoginFailure('failed', 'id_token issued in the future');
  if (typeof claims.nonce !== 'string' || !timingSafeEqual(claims.nonce, nonce))
    throw new GoogleLoginFailure('expired', 'nonce mismatch');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new GoogleLoginFailure('failed', 'no sub');
  if (typeof claims.email !== 'string' || !claims.email) throw new GoogleLoginFailure('not_verified', 'no email');
  // Only trust addresses Google has verified; otherwise anyone could claim a registered user's email on an
  // unverified Google account. Must be the boolean true (not "true").
  if (claims.email_verified !== true) throw new GoogleLoginFailure('not_verified', 'email not verified');

  return {
    sub: claims.sub,
    email: claims.email,
    name: typeof claims.name === 'string' ? claims.name : '',
  };
}
