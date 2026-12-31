import { clientScript, gatePage } from './client.js';
import { compileRoutes } from './routes.js';
import { createSession, hasSession, safeEqual } from './session.js';

/** Next.js requests also carry the URL without the base path and locale, as its own `matcher` sees it. */
type NextRequest = Request & { nextUrl?: { pathname: string } };

const DEFAULT_PATH = '/api/auth';
const DEFAULT_MAX_AGE = 60 * 60 * 24 * 7;
const MIN_SECRET_LENGTH = 16;

declare const process: { env: Record<string, string | undefined> } | undefined;

export interface GateOptions<Env = unknown> {
  /** Token expected in the link, at least 16 characters. Falls back to `AUTH_TOKEN`. */
  token?: string | undefined;
  /** Replaces the comparison with `token`, for example to look tokens up in a database. */
  verify?: (token: string, context: { request: Request; env: Env }) => boolean | Promise<boolean>;
  /**
   * Signs session cookies, at least 16 characters. Falls back to `AUTH_SESSION_SECRET`, then to the
   * token. Required with `verify`.
   */
  secret?: string | undefined;
  /** Session lifetime in seconds. Falls back to `AUTH_MAX_AGE`, then to 7 days. */
  maxAge?: number | undefined;
  /** Endpoint that serves the browser script and exchanges tokens. Defaults to `/api/auth`. */
  path?: string;
  /** Paths that need no session. */
  public?: readonly string[];
  /** Paths that always need a session, even when `public` matches too. */
  protect?: readonly string[];
}

/** Resolves to `undefined` to let the request through, or to the response to send instead. */
export type Gate<Env = unknown> = (request: Request, env?: Env) => Promise<Response | undefined>;

type Variable = 'AUTH_TOKEN' | 'AUTH_SESSION_SECRET' | 'AUTH_MAX_AGE';

function readVariable(env: unknown, name: Variable): string | undefined {
  const value = (env as Partial<Record<Variable, unknown>> | null | undefined)?.[name];
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (value != null) {
    throw new Error(`${name} is a binding, not text. Read its value and pass it as an option.`);
  }
  if (typeof process === 'undefined') return undefined;
  // Spelled out because some bundlers only inline literal `process.env.NAME`.
  return {
    AUTH_TOKEN: process.env.AUTH_TOKEN,
    AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET,
    AUTH_MAX_AGE: process.env.AUTH_MAX_AGE,
  }[name];
}

/** Also catches what plain JavaScript lets through, such as a promise that was not awaited. */
const isStrong = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length >= MIN_SECRET_LENGTH;

function resolveSettings<Env>(options: GateOptions<Env>, env: Env | undefined) {
  // Ignored next to `verify`: signing with a token would let whoever knows it make their own session,
  // or guess it through the cookie, without `verify` being asked.
  const token = options.verify ? undefined : (options.token ?? readVariable(env, 'AUTH_TOKEN'));
  if (!options.verify && !isStrong(token)) {
    throw new Error(
      `Set AUTH_TOKEN, or pass \`token\`, with at least ${MIN_SECRET_LENGTH} characters. Or pass \`verify\`.`,
    );
  }
  if (token !== token?.trim()) {
    throw new Error(
      'AUTH_TOKEN, or `token`, starts or ends with whitespace. No link would match it.',
    );
  }
  const secret = options.secret ?? readVariable(env, 'AUTH_SESSION_SECRET') ?? token;
  if (!isStrong(secret)) {
    throw new Error(
      `Set AUTH_SESSION_SECRET, or pass \`secret\`, with at least ${MIN_SECRET_LENGTH} characters.`,
    );
  }

  const maxAge = Number(options.maxAge ?? readVariable(env, 'AUTH_MAX_AGE') ?? DEFAULT_MAX_AGE);
  if (!Number.isSafeInteger(maxAge) || maxAge <= 0) {
    throw new Error('The session lifetime (AUTH_MAX_AGE) must be a positive number of seconds.');
  }
  return { token, secret, maxAge };
}

function reply(status: number, body: string | null, headers: Record<string, string> = {}) {
  return new Response(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

/** The token as typed in the link, where it may be percent-encoded. */
function readBearer(request: Request): string | undefined {
  const [, raw] = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '') ?? [];
  try {
    return raw && decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

/**
 * The path in a URL, before `new URL()` resolves things like `/admin/..`. Includes a `#`, which no
 * browser sends and some routers take for part of the path.
 */
const unresolvedPath = (url: string) => /^[^/]+\/\/[^/]*([^?]*)/.exec(url)?.[1];

/**
 * Other addresses under which Next.js serves a page: its data, and its prefetched parts. Next.js has
 * already removed a final `.rsc`. Older versions also use `.prefetch.rsc` and `.action`.
 */
const NEXT_ALIAS = /\/_next\/data\/|\.segments\/|\.(?:prefetch|action)$/;

export function createGate<Env = unknown>(options: GateOptions<Env> = {}): Gate<Env> {
  const path = options.path ?? DEFAULT_PATH;
  // Goes into HTML, a script and a cookie name.
  if (!/^(?:\/[\w\-.~]+)+$/.test(path) || new URL(path, 'http://x').pathname !== path) {
    throw new TypeError(
      `\`path\` must look like "/api/auth", with only letters, digits, "-", ".", "_" and "~": ${JSON.stringify(path)}`,
    );
  }
  const needsSession = compileRoutes(options.public, options.protect);

  const handle: Gate<Env> = async (request, env) => {
    const { pathname } = new URL(request.url);
    const reading = request.method === 'GET' || request.method === 'HEAD';

    // Next.js adds a slash when `trailingSlash` is on.
    if (pathname.replace(/\/$/, '') === path) {
      if (reading) {
        return reply(200, clientScript(path), { 'content-type': 'text/javascript; charset=utf-8' });
      }
      if (request.method !== 'POST') return reply(405, null, { allow: 'GET, HEAD, POST' });
      const settings = { path, ...resolveSettings(options, env) };
      if (!request.headers.has('authorization')) {
        // Lets the script tell whether the browser kept the cookie, which it cannot read.
        const signedIn = await hasSession(settings, request.headers.get('cookie'));
        return signedIn ? reply(204, null) : reply(401, 'Unauthorized');
      }
      const given = readBearer(request);
      const valid =
        given !== undefined &&
        (options.verify
          ? await options.verify(given, { request, env: env as Env })
          : await safeEqual(given, settings.token ?? ''));
      // Strict, so that an untyped `verify` returning some truthy value does not open the gate.
      if (valid !== true) return reply(401, 'Unauthorized');
      return reply(204, null, { 'set-cookie': await createSession(settings) });
    }

    const { nextUrl } = request as NextRequest;
    const route = nextUrl?.pathname ?? pathname;
    // Cloudflare may hand over an unresolved URL, on which a router can see another path than we do.
    if (unresolvedPath(request.url) === pathname && !needsSession(route)) {
      // Decoding cannot fail here: a malformed path needs a session.
      if (!nextUrl || !NEXT_ALIAS.test(decodeURIComponent(route))) return undefined;
    }
    const settings = { path, ...resolveSettings(options, env) };
    if (await hasSession(settings, request.headers.get('cookie'))) return undefined;
    if (!reading || !request.headers.get('accept')?.includes('text/html')) {
      return reply(401, 'Unauthorized');
    }
    return reply(401, gatePage(path), {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'",
    });
  };

  return async (request, env) => {
    try {
      return await handle(request, env);
    } catch (error) {
      // Answer rather than throw: a platform may be set up to skip a middleware that throws.
      console.error('[fragment-gate]', error);
      return reply(500, 'Internal Server Error');
    }
  };
}
