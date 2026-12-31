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
    check(compileRoutes([], ['/admin/*', '/exact']), {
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
    check(compileRoutes([], ['/*']), { '/': true, '/a/b': true });
  });

  test('encoded paths cannot slip past protect', () => {
    check(compileRoutes([], ['/admin/*']), {
      '/%61dmin/x': true,
      '//admin/x': true,
      '/%2Fadmin': true,
      '/a%2F..%2Fadmin': true,
      '/%5Cadmin': true,
      '/ad%09min': true,
      '/%E0%A4%A': true, // malformed
    });
  });

  test('encoded paths cannot escape from public', () => {
    check(compileRoutes(['/blog/*']), {
      '/blog/..%2Fadmin': true,
      '/blog/%3F/..%2F..%2Fadmin': true,
      '/blog/%23/..%2F..%2Fadmin': true,
      '/blog/%E6%96%87%E7%AB%A0': false,
      '/blog/100%25': false,
    });
  });

  test('rejects a pattern that could never match', () => {
    expect(() => compileRoutes([], ['admin/*'])).toThrow(TypeError);
  });
});
