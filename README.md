# fragment-gate

Put a serverless site behind an access link.

```
https://example.com/#/TOKEN                 opens  https://example.com/
https://example.com/#/TOKEN/pathname?p=a    opens  https://example.com/pathname?p=a
```

Browsers never send the part after `#`, so the token stays out of access logs and `Referer` headers. A small page reads it, trades it for a signed `HttpOnly`, `Secure` cookie, and removes it from the address bar.

No runtime dependencies. Needs a runtime with Web Crypto and a global `URLPattern`: Cloudflare Workers, or Node.js 24 and later.

## Install

```sh
pnpm add fragment-gate
```

Set `AUTH_TOKEN` to something long and URL-safe:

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

### Cloudflare Workers

```ts
import { createGate } from 'fragment-gate';

const gate = createGate();

export default {
  async fetch(request, env) {
    return (await gate(request, env)) ?? new Response('Hello');
  },
};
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
> If you export a `matcher`, paths it leaves out are not protected. It must include `/api/auth`.

### Anything else

A gate is `(request, env?) => Promise<Response | undefined>`. Send the response if there is one, and carry on otherwise.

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

`protect` wins when both match. Patterns use [`URLPattern`](https://developer.mozilla.org/docs/Web/API/URLPattern) pathname syntax, and a trailing `/*` also covers the path itself: `/admin/*` includes `/admin`.

Matching is case-sensitive. If your router is not (Express, for one), do not rely on `protect` alone: list what is `public` instead.

## Links for visitors who are already signed in

The server cannot see the fragment. When it has no reason to show the gate page, because the visitor has a session or `/` is public, it serves `/` as usual and the link does not go to its path. To handle that, load the script on the pages your links point to:

```html
<script src="/api/auth"></script>
```

Leave it out if your site uses hash routing: it would take `#/about` for a token and send it.

## Options

Code wins over the `env` argument, which wins over `process.env`.

| Option    | Variable              | Default                                                               |
| --------- | --------------------- | --------------------------------------------------------------------- |
| `token`   | `AUTH_TOKEN`          |                                                                       |
| `verify`  |                       | compares with `token`                                                 |
| `secret`  | `AUTH_SESSION_SECRET` | the token, so changing it signs everyone out. At least 16 characters. |
| `maxAge`  | `AUTH_MAX_AGE`        | `604800` (7 days, in seconds)                                         |
| `path`    |                       | `/api/auth`                                                           |
| `public`  |                       | `[]`                                                                  |
| `protect` |                       | `[]`                                                                  |

Auth.js and Better Auth live under `/api/auth` too. Only the exact path is taken, but move the gate with `path` if they clash.

### Several tokens

```ts
createGate<Env>({
  secret: '…', // or AUTH_SESSION_SECRET
  verify: async (token, { env }) => (await env.TOKENS.get(token)) !== null,
});
```

Only `true` opens the gate. Removing a token stops new sign-ins, but sessions it already opened last until they expire. Change `secret` to end them all.

## Security notes

- Everyone with the link gets in, and the link may remain in browser history. This is a door for previews and internal tools, not user accounts.
- There is no rate limit. A random 32-byte token does not need one. If you accept shorter ones, call your platform's rate limiter in `verify`.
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

[Architecture](./docs/architecture.md) (Traditional Chinese)

## License

MIT
