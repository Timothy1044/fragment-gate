const COOKIE = '__Host-fragment-gate';
const COOKIE_PATTERN = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([0-9a-f]{64})(?:;|$)`);

const encoder = new TextEncoder();
const hmac = { name: 'HMAC', hash: 'SHA-256' };
const importKey = (secret: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', secret, hmac, false, ['sign', 'verify']);

const payload = (expiresAt: string) => encoder.encode(`fragment-gate:${expiresAt}`);
const now = () => Math.floor(Date.now() / 1000);

/** Compares two strings without leaking, through timing, how much of them matches. */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const key = await importKey(crypto.getRandomValues(new Uint8Array(32)));
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(a));
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(b));
}

/** Builds the `Set-Cookie` value for a session that lasts `maxAge` seconds. */
export async function createSession(secret: string, maxAge: number): Promise<string> {
  const expiresAt = String(now() + maxAge);
  const key = await importKey(encoder.encode(secret));
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, payload(expiresAt)));
  const hex = Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${COOKIE}=${expiresAt}.${hex}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

/** Tells whether a `Cookie` header carries an unexpired session signed with `secret`. */
export async function hasSession(secret: string, cookieHeader: string | null): Promise<boolean> {
  const [, expiresAt, hex] = COOKIE_PATTERN.exec(cookieHeader ?? '') ?? [];
  if (!expiresAt || !hex || Number(expiresAt) <= now()) return false;
  const signature = Uint8Array.from(hex.match(/../g) ?? [], (byte) => parseInt(byte, 16));
  const key = await importKey(encoder.encode(secret));
  return crypto.subtle.verify('HMAC', key, signature, payload(expiresAt));
}
