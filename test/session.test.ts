import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSession, hasSession, safeEqual } from '../src/session.js';

const SECRET = 'a-secret-long-enough-for-tests';
const cookieOf = (setCookie: string) => setCookie.slice(0, setCookie.indexOf(';'));

afterEach(() => vi.useRealTimers());

describe('session cookie', () => {
  test('is locked down', async () => {
    expect(await createSession(SECRET, 60)).toMatch(
      /^__Host-fragment-gate=\d+\.[0-9a-f]{64}; Path=\/; Max-Age=60; HttpOnly; Secure; SameSite=Lax$/,
    );
  });

  test('round-trips, also next to other cookies', async () => {
    const cookie = cookieOf(await createSession(SECRET, 60));
    expect(await hasSession(SECRET, cookie)).toBe(true);
    expect(await hasSession(SECRET, `a=1; ${cookie}; b=2`)).toBe(true);
  });

  test('is rejected once expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookie = cookieOf(await createSession(SECRET, 60));
    vi.setSystemTime(Date.now() + 59_000);
    expect(await hasSession(SECRET, cookie)).toBe(true);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await hasSession(SECRET, cookie)).toBe(false);
  });

  test('is rejected when tampered with, signed by another secret, or malformed', async () => {
    const cookie = cookieOf(await createSession(SECRET, 60));
    const extended = cookie.replace(/=(\d+)/, (_, exp: string) => `=${Number(exp) + 1}`);
    expect(await hasSession(SECRET, extended)).toBe(false);
    expect(await hasSession('another-secret-long-enough', cookie)).toBe(false);
    expect(await hasSession(SECRET, `x${cookie}`)).toBe(false);
    expect(await hasSession(SECRET, '__Host-fragment-gate=1')).toBe(false);
    expect(await hasSession(SECRET, null)).toBe(false);
  });
});

test('safeEqual', async () => {
  expect(await safeEqual('token', 'token')).toBe(true);
  expect(await safeEqual('token', 'tokem')).toBe(false);
  expect(await safeEqual('token', 'token2')).toBe(false);
  expect(await safeEqual('', 'token')).toBe(false);
});
