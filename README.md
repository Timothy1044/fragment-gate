# fragment-gate

Put a serverless site behind an access link.

```
https://example.com/#/TOKEN                 opens  https://example.com/
https://example.com/#/TOKEN/pathname?p=a    opens  https://example.com/pathname?p=a
```

Browsers never send the part after `#`, so the token stays out of access logs and `Referer` headers. A small page reads it, trades it for a signed `HttpOnly`, `Secure` cookie, and removes it from the address bar.

No runtime dependencies. Runs on Cloudflare Workers, and on Node.js 24 and later.

## Install

```sh
pnpm add fragment-gate
```

Set `AUTH_TOKEN` to something long and URL-safe. Fewer than 16 characters are refused.

```sh
openssl rand -hex 32
```

## Use

### Hono

```ts
import { Hono } from 'hono';
import { fragmentGate } from 'fragment-gate/hono';

const app = new Hono();
app.use(fragmentGate()); // before the routes it should guard
```

Register it for the whole app and choose paths with [`protect`](#choose-what-is-protected). Under `app.use('/admin/*', …)`, in a sub-app or after `basePath()`, it never sees `/api/auth`, and nobody can sign in unless you also move the endpoint there, as in `path: '/admin/auth'`.

### Cloudflare Workers

```ts
import { createGate } from 'fragment-gate';

const gate = createGate();

export default {
  async fetch(request, env) {
    return (await gate(request, env)) ?? new Response('Hello');
  },
} satisfies ExportedHandler<Env>;
```

> [!WARNING]
> Cloudflare serves static assets without running your Worker, so the gate never sees those requests. Set `assets.runWorkerFirst: true` in `cloudflare.config.ts`, or `assets.run_worker_first: true` in a Wrangler configuration file.

[`example/`](./example) is a complete Worker.

### Vercel and Next.js

Not tested on Vercel yet. The gate follows the middleware contract, where returning nothing continues the request:

```ts
// middleware.ts, or proxy.ts in Next.js 16 and later
import { createGate } from 'fragment-gate';

const gate = createGate({ token: process.env.AUTH_TOKEN });

export default (request: Request) => gate(request);
```

> [!WARNING]
> Next.js says nothing when it does not run this file. Open a protected page in a private window to check.
>
> - The file belongs next to `app` or `pages`: in `src/` if you have one.
> - If you export a `matcher`, paths it leaves out are not protected. It must include `/api/auth`.

Write paths without `basePath` and locale, as you would in a `matcher`. The exception is the `path` option: with `basePath: '/docs'`, pass `path: '/docs/api/auth'` to `createGate`, and keep `/api/auth` in the `matcher`.

Two kinds of files may need to be `public`:

- `/_next/static/*`, for the CSS and scripts of public pages. It also holds the scripts of protected pages, so keep secrets out of client code.
- Local images shown with `next/image`: `/_next/static/media/*` for imported ones, and the path of each one in `public/`. Next.js loads them without the visitor's cookie, so they are missing even for visitors who are signed in.

### Anything else

A gate is `(request, env?) => Promise<Response | undefined>`. Send the response if there is one, and carry on otherwise.

Your router must look at the same path as the gate. `new URL()` turns `/admin/../x` into `/x`, but Express does not, so hand the result back to it. For Express 5, on the outermost app: in one mounted under a path, nobody can sign in.

```ts
app.use(async (req, res, next) => {
  const url = new URL('https://example.com' + req.url);
  req.url = url.pathname + url.search;
  const headers = new Headers(req.headers as Record<string, string>);
  const blocked = await gate(new Request(url, { method: req.method, headers }));
  if (!blocked) return next();
  res.status(blocked.status).setHeaders(blocked.headers);
  res.send(await blocked.text());
});
```

## Choose what is protected

```ts
createGate({
  public: ['/blog/*'], // needs no session
  protect: ['/blog/admin/*'], // always needs one
});
```

| Given          | Unlisted paths |
| -------------- | -------------- |
| nothing        | protected      |
| only `public`  | protected      |
| only `protect` | open           |
| both           | protected      |

`protect` wins when both match. An empty `public` list counts as given.

| Pattern      | Matches                           |
| ------------ | --------------------------------- |
| `/about`     | that path                         |
| `/users/:id` | any one segment in place of `:id` |
| `/admin/*`   | `/admin` and everything below it  |
| `/*` or `*`  | everything                        |

Anything else, such as `/*.png`, `/a/*/b` or `/admin/**`, throws when the gate is created. Decide those cases in your own code before you call the gate.

- A trailing slash makes no difference to `protect`. For `public`, `/about` and `/about/` are two paths.
- A path with an encoded `/`, `\`, `%` or control character needs a session even when it is public, because routers disagree on what it means. `/blog/100%25` is one. Spaces, `?`, `#` and other languages are fine.
- Patterns match the path in the URL, not a file name. Cloudflare serves `report.html` at `/report`, so protect `/report`: `/report.html` would leave it open.
- Matching is case-sensitive, so `protect: ['/admin/*']` leaves `/ADMIN/` open. If your router ignores case, as Express does, or you serve files from a disk that does, as on macOS and Windows, list what is `public` instead.

## Links for visitors who are already signed in

The server cannot see the fragment. When it has no reason to show the gate page, because the visitor has a session or `/` is public, it serves `/` as usual and the link does not go to its path. To handle that, load the script on the pages your links point to:

```html
<script src="/api/auth"></script>
```

Such a page shows no message: when the link is not valid, or the browser refuses the cookie, it stays as it is.

Leave it out if your site uses hash routing: it would take `#/about` for a token and send it. The gate page does that too, and tells visitors without a session that the link is not valid.

If a page your links point to redirects to another site, browsers pass the fragment on, and the token with it. End the address you redirect to with `#` to prevent that.

## Options

Code wins over the `env` argument, which wins over `process.env`. Variables must be text: for a Secrets Store binding, create the gate in your handler and pass `secret: await env.NAME.get()`.

| Option    | Variable              | Default                                                    |
| --------- | --------------------- | ---------------------------------------------------------- |
| `token`   | `AUTH_TOKEN`          |                                                            |
| `verify`  |                       | compares with `token`                                      |
| `secret`  | `AUTH_SESSION_SECRET` | the token. Required with `verify`. At least 16 characters. |
| `maxAge`  | `AUTH_MAX_AGE`        | `604800` (7 days, in seconds)                              |
| `path`    |                       | `/api/auth`                                                |
| `public`  |                       | not given                                                  |
| `protect` |                       | not given                                                  |

Changing the token or the secret signs everyone out. Lowering `maxAge` does not: a session with more time left than that is refused, but works again once its remaining time fits, or when you raise `maxAge`.

Auth.js and Better Auth live under `/api/auth` too. Only the exact path is taken, but move the gate with `path` if they clash.

### Several tokens

```ts
createGate<Env>({
  secret: '…', // or AUTH_SESSION_SECRET
  verify: async (token, { env }) => (await env.TOKENS.get(token)) !== null,
});
```

In Hono, write `fragmentGate<{ Bindings: Env }>({ … })` to get the type of `env`.

Only `true` opens the gate. Removing a token stops new sign-ins, but sessions it already opened last until they expire. Change `secret` to end them all. Give every site its own `secret`: with the same one, a session from staging also opens production.

## Security notes

- Everyone with the link gets in, and the link may remain in browser history. This is a door for previews and internal tools, not user accounts.
- There is no rate limit. A random 32-byte token does not need one. If you accept shorter ones, call your platform's rate limiter in `verify`.
- Without a separate `secret`, someone who gets hold of a cookie can test guesses for the token offline. That is hopeless for a random token. Set `AUTH_SESSION_SECRET` if yours is a phrase.
- Do not put a shared cache in front of the gate. Next.js marks static pages as cacheable, and the cache would hand them to anyone.
- Mistakes in the settings and errors in `verify` answer 500. They never let a request through.
- Redirect HTTP to HTTPS on your platform. The gate does not, and `workers.dev` answers plain HTTP too, where the token would travel unencrypted.
- The cookie is `Secure`. Over plain HTTP it works only where the browser trusts `localhost`.

## Develop

```sh
pnpm install
pnpm test        # runs in Node.js and in workerd
pnpm typecheck
pnpm lint

cp example/.env.example example/.env
pnpm --filter example dev
```

To release, push a version tag. GitHub Actions publishes it to npm.

```sh
npm version minor -m "chore: release %s"
git push --follow-tags
```

[Architecture](./docs/architecture.md) (Traditional Chinese)

## License

MIT
