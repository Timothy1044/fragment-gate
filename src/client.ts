const STATUS_ID = 'fragment-gate';

/**
 * Browser code that trades `#/TOKEN/path` for a session cookie, then opens `/path`.
 *
 * Kept as text rather than `fn.toString()`: bundlers may inject helpers that only exist on the server.
 */
export const clientScript = (path: string): string => `(() => {
  const status = document.getElementById(${JSON.stringify(STATUS_ID)});
  const say = (text) => { if (status) status.textContent = text; };

  const run = async () => {
    const match = /^#\\/([^/?#]+)(.*)$/.exec(location.hash);
    if (!match) return say('Access link required.');
    say('Checking your access link…');
    try {
      const response = await fetch(${JSON.stringify(path)}, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + match[1] },
      });
      if (response.status === 401) return say('This access link is not valid.');
      if (!response.ok) return say('Something went wrong. Please try again later.');
    } catch {
      return say('Could not reach the server. Reload the page to try again.');
    }
    try {
      history.replaceState(null, '', match[2] || location.pathname + location.search);
    } catch {
      // Another origin, such as "//evil.example".
      history.replaceState(null, '', '/');
    }
    location.reload();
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
<p id="${STATUS_ID}" role="status">Access link required.</p>
<noscript><p>JavaScript is needed to open an access link.</p></noscript>
<script src="${path}"></script>
</body>
</html>
`;
