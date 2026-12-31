interface Route {
  /** Fixed text, or `undefined` for a `:name` segment. */
  segments: (string | undefined)[];
  /** Ends in `/*`: covers the path itself and everything below it. */
  rest: boolean;
}

/** Syntax of other pattern languages, and text that no path can contain. */
const UNSUPPORTED = /[\s%\\*?#{}()[\]:]|^\.{0,2}$/;

/**
 * A pattern that never matches would leave `protect` wide open, so everything except fixed text,
 * `:name` and a final `/*` is an error. That also rules out patterns that are slow to match.
 */
function parse(pattern: string): Route {
  const parts = (pattern === '*' ? '/*' : pattern).split('/');
  const rest = parts.length > 1 && parts.at(-1) === '*';
  if (rest) parts.pop();
  const [root, ...segments] = parts;
  const valid = segments.every(
    (text, index) =>
      /^:\w+$/.test(text) ||
      !UNSUPPORTED.test(text) ||
      // A trailing slash.
      (text === '' && !rest && index === segments.length - 1),
  );
  if (root !== '' || pattern === '' || !valid) {
    throw new TypeError(
      `Unsupported route pattern ${JSON.stringify(pattern)}. Start with "/", and use only fixed text, ":name" for one segment, and "/*" at the end.`,
    );
  }
  return { segments: segments.map((text) => (text.startsWith(':') ? undefined : text)), rest };
}

const matches = ({ segments, rest }: Route, path: readonly string[]): boolean =>
  (rest ? path.length >= segments.length : path.length === segments.length) &&
  segments.every((text, index) => (text === undefined ? path[index] !== '' : text === path[index]));

/** Encoded `/`, `\`, `%` and control characters. Routers disagree on the path these stand for. */
const AMBIGUOUS = /%(?:[01]|2[5f]|5c|7f)/i;

/**
 * Returns a function that tells whether a pathname needs a session.
 *
 * `protect` wins over `public`. Anything unlisted needs a session, unless only `protect` is given.
 * So does any path that routers could read in more than one way.
 */
export function compileRoutes(
  publicPatterns?: readonly string[],
  protectPatterns: readonly string[] = [],
): (pathname: string) => boolean {
  // Compared with the path as sent: a router that does not decode it would answer with something
  // other than the public page when that is spelled differently.
  const open = publicPatterns?.map(parse).map(({ segments, rest }) => ({
    segments: segments.map((text) => text && new URL(`http://x/${text}`).pathname.slice(1)),
    rest,
  }));
  // Compared with the decoded path, both without empty segments, so that `//admin/` is `/admin`.
  const locked = protectPatterns.map(parse).map(({ segments, rest }) => ({
    segments: segments.filter((text) => text !== ''),
    rest,
  }));
  const openByDefault = !open && locked.length > 0;

  return (pathname) => {
    if (AMBIGUOUS.test(pathname)) return true;
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return true;
    }
    const resolved = decoded.split('/').filter((text) => text !== '');
    if (locked.some((route) => matches(route, resolved))) return true;
    if (!open) return !openByDefault;
    const sent = pathname.replace(/%../g, (byte) => byte.toUpperCase()).split('/');
    return !open.some((route) => matches(route, sent.slice(1)));
  };
}
