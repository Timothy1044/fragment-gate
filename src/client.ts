/**
 * Browser code that trades `#/TOKEN/path` for a session cookie, then opens `/path`.
 *
 * Kept as text rather than `fn.toString()`: bundlers may inject helpers that only exist on the server.
 * URLs are absolute because a `<base>` element on the page would redirect relative ones.
 */
export const clientScript = (path: string): string => `(() => {
  // Only the gate page has this. Other pages may load the script too.
  const status = document.querySelector('[data-fragment-gate]');
  const say = (text) => { if (status) status.textContent = text; };
  const post = (headers) => fetch(location.origin + ${JSON.stringify(path)}, { method: 'POST', headers });

  // Resolves to the problem, if there is one.
  const exchange = async (token) => {
    try {
      const response = await post({ authorization: 'Bearer ' + token });
      if (response.status === 401) return 'This access link is not valid.';
      if (!response.ok) return 'Something went wrong. Please try again later.';
      // Without a token, the answer tells whether the browser kept the cookie.
      if ((await post()).status === 401) {
        return 'Your browser refused the session cookie. Allow cookies for this site, or open the link in its own tab over HTTPS.';
      }
    } catch {
      return 'Could not reach the server. Reload the page to try again.';
    }
  };

  let latest = 0;
  const run = async () => {
    const turn = ++latest;
    const match = /^#\\/([^/?#]+)(.*)$/.exec(location.hash);
    if (!match) return say('Access link required.');
    say('Checking your access link…');
    const problem = await exchange(match[1]);
    if (turn !== latest) return; // Another link was pasted meanwhile.
    if (problem) return say(problem);

    let target = location.origin + '/';
    try {
      const url = new URL(match[2], location.origin + location.pathname + location.search);
      // "//evil.example" is another origin.
      if (url.origin === location.origin) target = url.href;
    } catch {}
    // Stays on screen when the link leads to a download.
    say('Access granted. If nothing opens, reload the page.');
    // Drops the token, and makes reloading open the target. When only the fragment is new, replace()
    // would scroll instead of loading the page, so leave from an address with a longer query.
    history.replaceState(null, '', target.replace('#', /^[^#]*\\?/.test(target) ? '&#' : '?#'));
    location.replace(target);
  };

  // Pasting a link while already on the page only changes the hash.
  addEventListener('hashchange', run);
  return run();
})();
`;

/** Page shown instead of protected content. Loads the script by URL, so a strict CSP can stay on. */
export const gatePage = (path: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex">
<title>Access required</title>
</head>
<body>
<p data-fragment-gate role="status">Access link required.</p>
<noscript><p>JavaScript is needed to open an access link.</p></noscript>
<script src="${path}"></script>
</body>
</html>
`;
