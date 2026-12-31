/** A session opens only the gate with the same secret, path and token. */
export interface SessionSettings {
  secret: string;
  path: string;
  /** Left out with `verify`, which has no single token. */
  token?: string | undefined;
  /** In seconds. */
  maxAge: number;
}

/**
 * One name per path, so that two gates on a host do not overwrite each other's cookie. Names cannot
 * contain "/", and paths cannot contain "!".
 */
const cookieName = (path: string) =>
  `__Host-fragment-gate${path.replaceAll('-', '!').replaceAll('/', '-')}`;

const encoder = new TextEncoder();
const hmac = { name: 'HMAC', hash: 'SHA-256' };
const importKey = (secret: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', secret, hmac, false, ['sign', 'verify']);

// The path has no colon and the token comes last, so no two settings give the same text.
const payload = ({ path, token = '' }: SessionSettings, expiresAt: string) =>
  encoder.encode(`fragment-gate:${path}:${expiresAt}:${token}`);
const now = () => Math.floor(Date.now() / 1000);
/** Seconds by which the clocks of two servers may differ. */
const CLOCK_SKEW = 60;

/** Compares two strings without leaking, through timing, how much of them matches. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const key = await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(a));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(b));
}

/** Builds the `Set-Cookie` value for a new session. */
export async function createSession(settings: SessionSettings): Promise<string> {
  const { secret, path, maxAge } = settings;
  const expiresAt = String(now() + maxAge);
  const key = await importKey(encoder.encode(secret));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, payload(settings, expiresAt)));
  const hex = Array.from(mac, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${cookieName(path)}=${expiresAt}.${hex}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/** Tells whether a `Cookie` header carries an unexpired session made with these settings. */
export async function hasSession(
  settings: SessionSettings,
  cookieHeader: string | null,
): Promise<boolean> {
  const { secret, path, maxAge } = settings;
  const name = cookieName(path).replaceAll('.', '\\.');
  const cookie = new RegExp(`(?:^|;\\s*)${name}=(\\d+)\\.([0-9a-f]{64})(?:;|$)`);
  const [, expiresAt, hex] = cookie.exec(cookieHeader ?? '') ?? [];
  if (!expiresAt || !hex) return false;
  const left = Number(expiresAt) - now();
  // More time left than a new session gets: `maxAge` was lowered since.
  if (left <= 0 || left > maxAge + CLOCK_SKEW) return false;
  const signature = Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const key = await importKey(encoder.encode(secret));
  return crypto.subtle.verify('HMAC', key, signature, payload(settings, expiresAt));
}
