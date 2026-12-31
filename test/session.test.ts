import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSession, hasSession, safeEqual, type SessionSettings } from '../src/session.js';

const settings: SessionSettings = {
  secret: 'a-secret-long-enough-for-tests',
  path: '/api/auth',
  token: 'a-token-long-enough-for-tests',
  maxAge: 60,
};
const cookieOf = (setCookie: string) => setCookie.slice(0, setCookie.indexOf(';'));

afterEach(() => vi.useRealTimers());

describe('session cookie', () => {
  test('is locked down', async () => {
    expect(await createSession(settings)).toMatch(
      /^__Host-fragment-gate-api-auth=\d+\.[0-9a-f]{64}; Path=\/; Max-Age=60; HttpOnly; Secure; SameSite=Lax$/,
    );
  });

  test('round-trips, also next to other cookies', async () => {
    const cookie = cookieOf(await createSession(settings));
    expect(await hasSession(settings, cookie)).toBe(true);
    expect(await hasSession(settings, `a=1; ${cookie}; b=2`)).toBe(true);
  });

  test('is rejected once expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookie = cookieOf(await createSession(settings));
    vi.setSystemTime(Date.now() + 59_000);
    expect(await hasSession(settings, cookie)).toBe(true);
    vi.setSystemTime(Date.now() + 1_000);
    expect(await hasSession(settings, cookie)).toBe(false);
  });

  test('is rejected once maxAge is lowered below the time it has left', async () => {
    const cookie = cookieOf(await createSession({ ...settings, maxAge: 86_400 }));
    expect(await hasSession({ ...settings, maxAge: 86_400 }, cookie)).toBe(true);
    expect(await hasSession({ ...settings, maxAge: 3600 }, cookie)).toBe(false);
  });

  test('survives servers whose clocks differ a little', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const cookie = cookieOf(await createSession(settings));
    vi.setSystemTime(Date.now() - 30_000);
    expect(await hasSession(settings, cookie)).toBe(true);
  });

  test('opens only the gate that made it', async () => {
    const cookie = cookieOf(await createSession(settings));
    for (const other of [
      { secret: 'another-secret-long-enough' },
      { token: 'another-token-long-enough' },
      { token: undefined },
      { path: '/other' },
    ]) {
      expect(await hasSession({ ...settings, ...other }, cookie), JSON.stringify(other)).toBe(
        false,
      );
    }
    const renamed = cookie.replace('-api-auth=', '-other=');
    expect(await hasSession({ ...settings, path: '/other' }, renamed)).toBe(false);
  });

  test('has its own name for every path', async () => {
    const paths = ['/a/b', '/a-b', '/a.b', '/a~b', '/a_b', '/a-/b', '/a/-b'];
    const gates = paths.map((path) => ({ ...settings, path }));
    const cookies = (await Promise.all(gates.map(createSession))).map(cookieOf);
    expect(new Set(cookies.map((cookie) => cookie.split('=')[0])).size).toBe(paths.length);
    for (const gate of gates) {
      expect(await hasSession(gate, cookies.join('; ')), gate.path).toBe(true);
    }
  });

  test('is rejected when tampered with or malformed', async () => {
    const cookie = cookieOf(await createSession(settings));
    const extended = cookie.replace(/=(\d+)/, (_, exp: string) => `=${Number(exp) + 1}`);
    expect(await hasSession(settings, extended)).toBe(false);
    expect(await hasSession(settings, `x${cookie}`)).toBe(false);
    expect(await hasSession(settings, '__Host-fragment-gate-api-auth=1')).toBe(false);
    expect(await hasSession(settings, null)).toBe(false);
  });
});

test('safeEqual', async () => {
  expect(await safeEqual('token', 'token')).toBe(true);
  expect(await safeEqual('token', 'tokem')).toBe(false);
  expect(await safeEqual('token', 'token2')).toBe(false);
  expect(await safeEqual('', 'token')).toBe(false);
});
