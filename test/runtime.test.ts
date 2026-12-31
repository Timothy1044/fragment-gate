import { expect, test } from 'vitest';

test('the runtime provides the platform API this package relies on', () => {
  expect(typeof crypto.subtle.verify).toBe('function');
});
