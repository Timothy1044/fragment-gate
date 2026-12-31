import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createGate, type Gate } from '../src/index.js';

const TOKEN = 'a-token-long-enough-for-tests';
const env = { AUTH_TOKEN: TOKEN };
const page = { headers: { accept: 'text/html' } };

const request = (path: string, init?: RequestInit) => new Request('https://site.test' + path, init);
const exchange = (gate: Gate, token: string, vars: unknown = env, path = '/api/auth') =>
  gate(request(path, { method: 'POST', headers: { authorization: `Bearer ${token}` } }), vars);
const cookieFrom = (response: Response | undefined) =>
  response?.headers.get('set-cookie')?.split(';')[0] ?? '';

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('without a session', () => {
  test('a page request gets the gate page', async () => {
    const response = await createGate()(request('/secret', page), env);
    expect(response?.status).toBe(401);
    expect(response?.headers.get('content-type')).toContain('text/html');
    expect(response?.headers.get('cache-control')).toBe('no-store');
    expect(await response?.text()).toContain('<script src="/api/auth"></script>');
  });

  test('other requests get a plain 401', async () => {
    const gate = createGate();
    for (const blocked of [
      await gate(request('/data.json'), env),
      await gate(request('/form', { method: 'POST', ...page }), env),
    ]) {
      expect(blocked?.status).toBe(401);
      expect(await blocked?.text()).toBe('Unauthorized');
    }
  });

  test('a URL that the runtime left unresolved is not trusted', async () => {
    const gate = createGate({ public: ['/', '/blog/*'] });
    for (const url of [
      'https://site.test/admin/..',
      'https://site.test/admin/../blog/x',
      'https://site.test/admin/%2e%2e/blog/x',
      'https://site.test?/admin/x', // from "Host: site.test?"
      'https://site.test#/admin/x',
    ]) {
      const headers = new Headers();
      expect((await gate({ url, method: 'GET', headers } as Request, env))?.status, url).toBe(401);
    }
    expect(await gate(request('/?next=//x/..'), env)).toBeUndefined();
  });

  test('a "#" that reaches the server is not trusted', async () => {
    // Hono before 4.11.9 routes this to /users/:id/orders, while `new URL()` stops at the "#".
    const gate = createGate({ protect: ['/users/:id/orders'] });
    expect((await gate(request('/users/7#/orders'), env))?.status).toBe(401);
    expect(await gate(request('/users/7'), env)).toBeUndefined();
    expect(await gate(request('/users/7?tab=a#/orders'), env)).toBeUndefined();
  });

  test('public paths pass', async () => {
    expect(await createGate({ public: ['/blog/*'] })(request('/blog/a'), env)).toBeUndefined();
  });
});

describe('Next.js', () => {
  const visit = (gate: Gate, url: string, pathname = url) =>
    gate(Object.assign(request(url), { nextUrl: { pathname } }), env);

  test('paths are matched without base path and locale', async () => {
    const gate = createGate({ protect: ['/admin/*'] });
    expect((await visit(gate, '/docs/fr/admin/panel', '/admin/panel'))?.status).toBe(401);
    expect(await visit(gate, '/docs/fr/blog', '/blog')).toBeUndefined();
  });

  test.each([
    // Next.js has already removed a final ".rsc" from these.
    '/blog/admin.segments/blog/admin/__PAGE__.segment',
    '/blog/admin%2Esegments/blog/admin/__PAGE__.segment',
    '/blog/admin.prefetch',
    '/blog/admin.action',
  ])('%s, another address of a protected page, needs a session', async (path) => {
    const gate = createGate({ public: ['/blog/*'], protect: ['/blog/admin/*'] });
    expect((await visit(gate, path))?.status).toBe(401);
    // Means nothing outside Next.js.
    expect(await gate(request(path), env)).toBeUndefined();
  });

  test('page data needs a session when Next.js does not normalize its URL', async () => {
    const gate = createGate({ protect: ['/admin/*'] });
    expect((await visit(gate, '/_next/data/build-id/admin.json'))?.status).toBe(401);
    expect((await visit(gate, '/_next/d%61ta/build-id/admin.json'))?.status).toBe(401);
    expect(await visit(gate, '/_next/static/chunks/main.js')).toBeUndefined();
  });
});

describe('token exchange', () => {
  test('the right token opens the gate until the token changes', async () => {
    const gate = createGate();
    const response = await exchange(gate, TOKEN);
    expect(response?.status).toBe(204);
    expect(response?.headers.get('set-cookie')).toContain('Max-Age=604800;');

    const visit = request('/secret', { headers: { cookie: cookieFrom(response) } });
    expect(await gate(visit, env)).toBeUndefined();
    expect((await gate(visit, { AUTH_TOKEN: 'another-token-long-enough' }))?.status).toBe(401);
  });

  test('changing the token ends sessions even when the secret stays', async () => {
    const gate = createGate();
    const vars = { ...env, AUTH_SESSION_SECRET: 'one-session-secret-for-every-site' };
    const headers = { cookie: cookieFrom(await exchange(gate, TOKEN, vars)) };
    expect(await gate(request('/secret', { headers }), vars)).toBeUndefined();
    const changed = { ...vars, AUTH_TOKEN: 'another-token-long-enough' };
    expect((await gate(request('/secret', { headers }), changed))?.status).toBe(401);
  });

  test('two gates on a host keep their sessions apart', async () => {
    const admin = createGate({ path: '/admin/auth' });
    const site = createGate();
    const name = (response?: Response) => cookieFrom(response).split('=')[0];
    expect(name(await exchange(admin, TOKEN, env, '/admin/auth'))).not.toBe(
      name(await exchange(site, TOKEN)),
    );
  });

  test('wrong, missing and malformed tokens are refused', async () => {
    const gate = createGate();
    for (const token of ['wrong', '', '%', TOKEN + 'x']) {
      const response = await exchange(gate, token);
      expect(response?.status, token).toBe(401);
      expect(response?.headers.has('set-cookie')).toBe(false);
    }
    expect((await gate(request('/api/auth', { method: 'POST' }), env))?.status).toBe(401);
  });

  test('a percent-encoded token is decoded', async () => {
    const token = 'slash/percent%/文字-long-enough';
    const response = await exchange(createGate({ token }), encodeURIComponent(token));
    expect(response?.status).toBe(204);
  });
});

describe('endpoint', () => {
  test('serves the script and rejects other methods', async () => {
    const gate = createGate();
    const script = await gate(request('/api/auth'), env);
    expect(script?.headers.get('content-type')).toContain('text/javascript');
    expect((await gate(request('/api/auth', { method: 'DELETE' }), env))?.status).toBe(405);
  });

  test('without a token, tells whether there is a session', async () => {
    const gate = createGate();
    const cookie = cookieFrom(await exchange(gate, TOKEN));
    const ask = (headers: HeadersInit) =>
      gate(request('/api/auth', { method: 'POST', headers }), env);
    expect((await ask({ cookie }))?.status).toBe(204);
    expect((await ask({}))?.status).toBe(401);
    // A cookie does not make up for a wrong token.
    expect((await ask({ cookie, authorization: 'Bearer wrong' }))?.status).toBe(401);
    expect((await ask({ cookie, authorization: '' }))?.status).toBe(401);
  });

  test('can move, and leaves sub-paths alone', async () => {
    const gate = createGate({ path: '/__auth', public: ['/api/*'] });
    expect((await exchange(gate, TOKEN, env, '/__auth'))?.status).toBe(204);
    expect(await gate(request('/api/auth'), env)).toBeUndefined();
    expect(await gate(request('/api/auth/session'), env)).toBeUndefined();
  });

  test('answers with a trailing slash too', async () => {
    expect((await exchange(createGate(), TOKEN, env, '/api/auth/'))?.status).toBe(204);
  });

  test('rejects a path that is not plain', () => {
    const paths = ['api/auth', '//evil.test', '/a?b', '/"><script>', '/', '/auth/', '/a/../b'];
    for (const path of [...paths, '/auth&copy', '/auth|gate']) {
      expect(() => createGate({ path }), path).toThrow(TypeError);
    }
  });
});

describe('verify', () => {
  const secret = 'a-session-secret-for-tests';

  test('replaces the token comparison and receives env', async () => {
    const gate = createGate<{ tokens: string[] }>({
      secret,
      verify: (token, { env }) => env.tokens.includes(token),
    });
    const vars = { tokens: ['alice', 'bob'] };
    expect((await exchange(gate as Gate, 'bob', vars))?.status).toBe(204);
    expect((await exchange(gate as Gate, 'eve', vars))?.status).toBe(401);
  });

  test('only `true` opens the gate', async () => {
    const verify = (() => 'yes') as unknown as () => boolean;
    expect((await exchange(createGate({ secret, verify }), 'x'))?.status).toBe(401);
  });

  test('a rejection never lets the request through', async () => {
    const verify = () => Promise.reject(new Error('database down'));
    expect((await exchange(createGate({ secret, verify }), 'x'))?.status).toBe(500);
    expect(logged).toHaveBeenCalled();
  });
});

describe('settings', () => {
  test('mistakes answer 500 instead of letting requests through', async () => {
    const verify = () => true;
    const secret = 'a-session-secret-for-tests';
    const binding = { get: () => Promise.resolve(secret) };
    const unawaited = binding.get() as unknown as string;
    const broken: [Parameters<typeof createGate>[0], unknown][] = [
      [{}, undefined],
      [{}, { AUTH_TOKEN: '' }],
      [{}, { AUTH_TOKEN: 'too-short' }],
      [{}, { AUTH_TOKEN: TOKEN + '\n' }], // a link with the plain token would not work
      [{ token: ' ' + TOKEN }, {}],
      [{ verify }, {}],
      [{ verify }, env], // AUTH_TOKEN must not sign sessions that `verify` never saw
      [{ secret }, { AUTH_TOKEN: 'too-short' }],
      [{ secret }, { AUTH_TOKEN: ' '.repeat(20) }],
      [{ secret: unawaited, verify }, {}],
      [{ token: unawaited }, {}],
      [{}, { ...env, AUTH_SESSION_SECRET: binding }],
      [{}, { ...env, AUTH_MAX_AGE: '7d' }],
      [{ maxAge: 0 }, env],
    ];
    for (const [options, vars] of broken) {
      const response = await createGate(options)(request('/secret', page), vars);
      expect(response?.status, JSON.stringify([options, vars])).toBe(500);
    }
    expect(logged).toHaveBeenCalledTimes(broken.length);
  });

  test('a lifetime given as a number in env counts', async () => {
    const response = await exchange(createGate(), TOKEN, { ...env, AUTH_MAX_AGE: 3600 });
    expect(response?.headers.get('set-cookie')).toContain('Max-Age=3600;');
  });

  test('code wins over env', async () => {
    const vars = { AUTH_TOKEN: 'the-token-from-the-env', AUTH_MAX_AGE: '60' };
    const fromEnv = await exchange(createGate(), vars.AUTH_TOKEN, vars);
    expect(fromEnv?.headers.get('set-cookie')).toContain('Max-Age=60;');

    const gate = createGate({ token: TOKEN, maxAge: 120 });
    expect((await exchange(gate, vars.AUTH_TOKEN, vars))?.status).toBe(401);
    expect((await exchange(gate, TOKEN, vars))?.headers.get('set-cookie')).toContain(
      'Max-Age=120;',
    );
  });
});
