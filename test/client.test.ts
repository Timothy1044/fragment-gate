import { expect, test, vi } from 'vitest';
import { clientScript } from '../src/client.js';

/** Runs the browser script against stand-ins for the few globals it touches. */
async function open(url: string, status = 204) {
  let current = new URL(url);
  const element = { textContent: '' };
  const reload = vi.fn();
  const fetch = vi.fn(() => Promise.resolve({ status, ok: status < 400 }));
  const listeners: Record<string, () => Promise<void>> = {};
  const location = {
    get hash() {
      return current.hash;
    },
    get pathname() {
      return current.pathname;
    },
    get search() {
      return current.search;
    },
    reload,
  };
  const history = {
    replaceState(_state: null, _title: string, target: string) {
      const next = new URL(target, current);
      if (next.origin !== current.origin) throw new Error('SecurityError');
      current = next;
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const run = new Function(
    'location',
    'history',
    'document',
    'fetch',
    'addEventListener',
    `return ${clientScript('/api/auth')}`,
  ) as (...globals: unknown[]) => Promise<void>;
  await run(
    location,
    history,
    { getElementById: () => element },
    fetch,
    (name: string, listener: () => Promise<void>) => (listeners[name] = listener),
  );
  return {
    fetch,
    reload,
    element,
    url: () => current.href,
    async paste(next: string) {
      current = new URL(next);
      await listeners.hashchange?.();
    },
  };
}

test.each([
  ['https://site.test/#/TOKEN', 'https://site.test/'],
  ['https://site.test/#/TOKEN/pathname?p=a', 'https://site.test/pathname?p=a'],
  ['https://site.test/#/TOKEN/page#part', 'https://site.test/page#part'],
  ['https://site.test/deep/link?q=1#/TOKEN', 'https://site.test/deep/link?q=1'],
  ['https://site.test/#/TOKEN//evil.test/x', 'https://site.test/'],
  ['https://site.test/#/TOKEN/\\evil.test/x', 'https://site.test/'],
])('%s opens %s', async (from, to) => {
  const page = await open(from);
  expect(page.fetch).toHaveBeenCalledWith('/api/auth', {
    method: 'POST',
    headers: { authorization: 'Bearer TOKEN' },
  });
  expect(page.url()).toBe(to);
  expect(page.reload).toHaveBeenCalledOnce();
});

test('stays put without a token', async () => {
  const page = await open('https://site.test/');
  expect(page.fetch).not.toHaveBeenCalled();
  expect(page.element.textContent).toBe('Access link required.');
});

test('stays put when the token is refused or the server fails', async () => {
  const refused = await open('https://site.test/#/WRONG/x', 401);
  expect(refused.element.textContent).toBe('This access link is not valid.');
  expect(refused.reload).not.toHaveBeenCalled();

  const failed = await open('https://site.test/#/TOKEN/x', 500);
  expect(failed.element.textContent).toContain('Something went wrong');
  expect(failed.reload).not.toHaveBeenCalled();
});

test('picks up a link pasted while already on the page', async () => {
  const page = await open('https://site.test/');
  await page.paste('https://site.test/#/TOKEN/x');
  expect(page.url()).toBe('https://site.test/x');
  expect(page.reload).toHaveBeenCalledOnce();
});
