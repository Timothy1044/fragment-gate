import { expect, test, vi } from 'vitest';
import { clientScript } from '../src/client.js';

interface Setup {
  /** Answers to the token exchange, in order. The last one repeats. */
  statuses?: number[];
  cookieKept?: boolean;
  /** Whether the page is the gate page, rather than one that loads the script. */
  gatePage?: boolean;
}

/** Runs the browser script against stand-ins for the few globals it touches. */
async function open(
  url: string,
  { statuses = [204], cookieKept = true, gatePage = true }: Setup = {},
) {
  let current = new URL(url);
  const element = { textContent: '' };
  const opened = vi.fn();
  let waiting = '';
  const answers: (() => void)[] = [];
  let hold = false;
  const fetch = vi.fn(async (_url: string, init: { headers?: { authorization: string } }) => {
    if (!init.headers) return { status: cookieKept ? 204 : 401, ok: cookieKept };
    if (hold) await new Promise<void>((resolve) => answers.push(resolve));
    const status = (statuses.length > 1 ? statuses.shift() : statuses[0]) ?? 0;
    return { status, ok: status < 400 };
  });
  const listeners: Record<string, () => Promise<void>> = {};
  const location = {
    get origin() {
      return current.origin;
    },
    get hash() {
      return current.hash;
    },
    get pathname() {
      return current.pathname;
    },
    get search() {
      return current.search;
    },
    replace(target: string) {
      waiting = current.href;
      const [before] = current.href.split('#');
      current = new URL(target, current);
      // A browser only scrolls when the new address has a fragment and is otherwise the same.
      if (!current.href.includes('#') || current.href.split('#')[0] !== before) {
        opened(current.href);
      }
    },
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
    { querySelector: () => (gatePage ? element : null) },
    fetch,
    (name: string, listener: () => Promise<void>) => (listeners[name] = listener),
  );
  return {
    fetch,
    /** Called with the address of each page load. */
    opened,
    element,
    /** The address until the next page answers, which a reload would open. */
    waiting: () => waiting,
    url: () => current.href,
    paste(next: string) {
      current = new URL(next);
      return listeners.hashchange?.();
    },
    /** Keeps exchanges waiting until the returned functions are called. */
    holdAnswers() {
      hold = true;
      return answers;
    },
  };
}

test.each([
  ['https://site.test/#/TOKEN', 'https://site.test/'],
  ['https://site.test/#/TOKEN/pathname?p=a', 'https://site.test/pathname?p=a'],
  ['https://site.test/#/TOKEN/page#part', 'https://site.test/page#part'],
  ['https://site.test/#/TOKEN#part', 'https://site.test/#part'],
  ['https://site.test/#/TOKEN/#', 'https://site.test/#'],
  ['https://site.test/#/TOKEN/page?p=a#b?c', 'https://site.test/page?p=a#b?c'],
  ['https://site.test/deep/link?q=1#/TOKEN', 'https://site.test/deep/link?q=1'],
  ['https://site.test/deep/link#/TOKEN?q=1', 'https://site.test/deep/link?q=1'],
  ['https://site.test/#/TOKEN//evil.test/x', 'https://site.test/'],
  ['https://site.test/#/TOKEN/\\evil.test/x', 'https://site.test/'],
  ['https://site.test/#/TOKEN//', 'https://site.test/'],
])('%s opens %s', async (from, to) => {
  for (const gatePage of [true, false]) {
    const page = await open(from, { gatePage });
    expect(page.fetch).toHaveBeenCalledWith('https://site.test/api/auth', {
      method: 'POST',
      headers: { authorization: 'Bearer TOKEN' },
    });
    expect(page.opened.mock.calls).toEqual([[to]]);
  }
});

test.each([
  ['https://site.test/#/TOKEN/slow', 'https://site.test/slow'],
  ['https://site.test/#/TOKEN#part', 'https://site.test/?#part'],
  ['https://site.test/#/TOKEN/slow?p=a#b?c', 'https://site.test/slow?p=a&#b?c'],
])('reloading while %s is slow to open loads the same page', async (from, address) => {
  expect((await open(from)).waiting()).toBe(address);
});

test('a refused cookie leaves the link in place on other pages too', async () => {
  const link = 'https://site.test/#/TOKEN/x';
  const page = await open(link, { cookieKept: false, gatePage: false });
  expect(page.opened).not.toHaveBeenCalled();
  expect(page.url()).toBe(link);
});

test('stays put without a token', async () => {
  const page = await open('https://site.test/');
  expect(page.fetch).not.toHaveBeenCalled();
  expect(page.element.textContent).toBe('Access link required.');
});

test.each<[string, Setup]>([
  ['This access link is not valid.', { statuses: [401] }],
  ['Something went wrong', { statuses: [500] }],
  ['Your browser refused the session cookie.', { cookieKept: false }],
])('stays put and says: %s', async (message, setup) => {
  const page = await open('https://site.test/#/TOKEN/x', setup);
  expect(page.element.textContent).toContain(message);
  expect(page.opened).not.toHaveBeenCalled();
});

test('picks up a link pasted while already on the page', async () => {
  const page = await open('https://site.test/');
  await page.paste('https://site.test/#/TOKEN/x');
  expect(page.opened.mock.calls).toEqual([['https://site.test/x']]);
});

test('the link pasted last wins, whichever answer comes first', async () => {
  const page = await open('https://site.test/');
  const answers = page.holdAnswers();
  const first = page.paste('https://site.test/#/TOKEN/first');
  const second = page.paste('https://site.test/#/TOKEN/second');
  answers[1]?.();
  await second;
  answers[0]?.();
  await first;
  expect(page.opened.mock.calls).toEqual([['https://site.test/second']]);
});
