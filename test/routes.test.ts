import { describe, expect, test } from 'vitest';
import { compileRoutes } from '../src/routes.js';

const check = (needsSession: (pathname: string) => boolean, cases: Record<string, boolean>) => {
  for (const [path, expected] of Object.entries(cases)) {
    expect(needsSession(new URL('http://localhost' + path).pathname), path).toBe(expected);
  }
};

describe('compileRoutes', () => {
  test('locks everything when nothing is configured', () => {
    check(compileRoutes(), { '/': true, '/a/b': true });
  });

  test('public only: the rest stays locked', () => {
    check(compileRoutes(['/blog/*', '/about', '/docs/']), {
      '/blog': false,
      '/blog/': false,
      '/blog/a/b': false,
      '/about': false,
      '/docs/': false,
      '/blogger': true,
      '/': true,
    });
  });

  test('protect only: the rest is open', () => {
    check(compileRoutes(undefined, ['/admin/*', '/exact']), {
      '/': false,
      '/administrator': false,
      '/admin': true,
      '/admin/': true,
      '/admin/x': true,
      '/exact': true,
      '/exact/': true,
    });
  });

  test('protect wins over public, and unlisted paths are locked', () => {
    check(compileRoutes(['/blog/*'], ['/blog/admin/*']), {
      '/blog/post': false,
      '/blog/admin/x': true,
      '/other': true,
    });
  });

  test('"*" and "/*" match every path', () => {
    check(compileRoutes(['*']), { '/': false, '/a/b': false });
    check(compileRoutes(undefined, ['/*']), { '/': true, '/a/b': true });
  });

  test('protect only: a trailing slash makes no difference', () => {
    check(compileRoutes(undefined, ['/secret/', '/users/:id']), {
      '/secret': true,
      '/secret/': true,
      '/users/7': true,
      '/users/7/': true,
      '//users//7': true,
      '/users': false,
      '/users/7/posts': false,
      '/secret/x': false,
    });
  });

  test('an empty public list opens nothing', () => {
    check(compileRoutes([], ['/admin/*']), { '/billing': true, '/admin/x': true });
  });

  test(':name matches one segment', () => {
    check(compileRoutes(['/blog/:slug/comments']), {
      '/blog/a/comments': false,
      '/blog//comments': true,
      '/blog/a/b/comments': true,
      '/blog/a': true,
    });
  });

  test('encoded paths cannot slip past protect', () => {
    check(compileRoutes(undefined, ['/admin/*', '/users/:id', '/文章/*']), {
      '/%61dmin/x': true,
      '//admin/x': true,
      '/%2Fadmin': true,
      '/a%2F..%2Fadmin': true,
      '/%5Cadmin': true,
      '/ad%09min': true,
      '/%E0%A4%A': true, // malformed
      // Routers that decode only part of the path still see /admin/:id here.
      '/%61dmin/7%2Fx': true,
      '/%61dmin/7%2f..%2F..%2Fx': true,
      '/%61dmin/%252e%252e': true,
      '/users/7%2Fx/': true,
      '/%e6%96%87%e7%ab%a0/x': true,
    });
  });

  test('encoded paths cannot escape from public', () => {
    check(compileRoutes(['/blog/*', '/@me']), {
      '/blog/..%2Fadmin': true,
      '/blog/%3F/..%2F..%2Fadmin': true,
      '/blog/%23/..%2F..%2Fadmin': true,
      // A router that does not decode would send this to its fallback, not to the public page.
      '/%62log/x': true,
      '/%40me': true,
    });
  });

  test('ordinary encoded paths stay public', () => {
    check(compileRoutes(['/blog/*', '/文章/*']), {
      '/blog/%E6%96%87%E7%AB%A0': false,
      '/blog/what%3F%20%231': false,
      '/%E6%96%87%E7%AB%A0/x': false,
      '/%e6%96%87%e7%ab%a0/x': false,
    });
  });

  test('a path that routers could read in several ways needs a session', () => {
    for (const needsSession of [compileRoutes(['/*']), compileRoutes(undefined, ['/admin/*'])]) {
      check(needsSession, { '/a%2Fb': true, '/a%5cb': true, '/100%25': true, '/a%00': true });
    }
  });

  test.each([
    ...['admin/*', '', '/admin/* ', '//admin/*', '/admin//x', '/admin/[id]', '/%61dmin', '/a/../b'],
    ...['/admin/**', '/admin/**/edit', '/*/edit', '/*.png', '/:id?', '/:a-:b', '/((?!admin).*)'],
  ])('rejects %j, which would not do what it looks like', (pattern) => {
    expect(() => compileRoutes(undefined, [pattern])).toThrow(TypeError);
    expect(() => compileRoutes([pattern])).toThrow(TypeError);
  });
});
