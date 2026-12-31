import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { fragmentGate } from '../src/hono.js';

const env = { AUTH_TOKEN: 'a-token-long-enough-for-tests' };

const app = new Hono<{ Bindings: typeof env }>();
app.use(fragmentGate({ protect: ['/admin/*'] }));
app.get('/', (c) => c.text('home'));
app.get('/admin/panel', (c) => c.text('panel'));

test('guards Hono routes', async () => {
  expect(await (await app.request('/', {}, env)).text()).toBe('home');
  expect((await app.request('/admin/panel', {}, env)).status).toBe(401);

  const exchange = await app.request(
    '/api/auth',
    { method: 'POST', headers: { authorization: `Bearer ${env.AUTH_TOKEN}` } },
    env,
  );
  const cookie = exchange.headers.get('set-cookie')?.split(';')[0] ?? '';
  const visit = await app.request('/admin/panel', { headers: { cookie } }, env);
  expect(await visit.text()).toBe('panel');
});

test('blocks an encoded path that Hono itself would route', async () => {
  const open = new Hono().get('/admin/panel', (c) => c.text('panel'));
  expect((await open.request('/%61dmin/panel')).status).toBe(200);
  expect((await app.request('/%61dmin/panel', {}, env)).status).toBe(401);
});
