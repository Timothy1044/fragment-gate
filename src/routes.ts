const compile = (patterns: readonly string[]): URLPattern[] =>
  patterns.map((pattern) => {
    // Without the leading slash a pattern matches nothing, which would leave `protect` wide open.
    if (!/^[/*]/.test(pattern)) {
      throw new TypeError(`Route pattern must start with "/" or "*": ${JSON.stringify(pattern)}`);
    }
    // `/admin/*` covers `/admin` as well.
    return new URLPattern({ pathname: pattern.replace(/\/\*$/, '{/*}?') });
  });

/** The path as a router that decodes and resolves it would see it. */
function normalize(pathname: string): string {
  const decoded = decodeURIComponent(pathname)
    .replace(/[\\/]+/g, '/')
    .replace(/[?#]/g, encodeURIComponent);
  return new URL(decoded, 'http://localhost').pathname;
}

/**
 * Returns a function that tells whether a pathname needs a session.
 *
 * `protect` wins over `public`. Anything unlisted needs a session, unless only `protect` is given.
 * Paths are checked both as sent and normalized, so `/%61dmin` cannot slip past `/admin`.
 */
export function compileRoutes(
  publicPatterns: readonly string[] = [],
  protectPatterns: readonly string[] = [],
): (pathname: string) => boolean {
  const open = compile(publicPatterns);
  const locked = compile(protectPatterns);
  const openByDefault = locked.length > 0 && open.length === 0;
  const hits = (patterns: URLPattern[], pathname: string) =>
    patterns.some((pattern) => pattern.test({ pathname }));

  return (pathname) => {
    let normalized: string;
    try {
      normalized = normalize(pathname);
    } catch {
      return true;
    }
    const withoutSlash = normalized.replace(/\/$/, '');
    if ([pathname, normalized, withoutSlash].some((path) => hits(locked, path))) return true;
    return !openByDefault && ![pathname, normalized].every((path) => hits(open, path));
  };
}
