import { expect, test } from 'vitest';

test('the runtime provides the platform APIs this package relies on', () => {
  expect(new URLPattern({ pathname: '/a/*' }).test({ pathname: '/a/b' })).toBe(true);
  expect(typeof crypto.subtle.verify).toBe('function');
});
