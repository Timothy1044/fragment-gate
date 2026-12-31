import { fragmentGate } from 'fragment-gate/hono';
import { Hono } from 'hono';

interface Bindings {
  AUTH_TOKEN: string;
  ASSETS: { fetch: typeof fetch };
}

const app = new Hono<{ Bindings: Bindings }>();

app.use(fragmentGate({ public: ['/blog/*'], protect: ['/blog/admin/*'] }));

// The script lets access links work for visitors who are already signed in.
app.get('/', (c) =>
  c.html('<!doctype html><script src="/api/auth"></script><h1>Protected home</h1>'),
);
app.get('/pathname', (c) => c.text(`Protected page, p=${c.req.query('p') ?? ''}`));
app.get('/blog/post', (c) => c.text('Public post'));
app.get('/blog/admin/panel', (c) => c.text('Protected panel'));
app.get('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
