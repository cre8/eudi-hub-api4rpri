import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Answer, Page } from '../lib/contract.ts';
import { nextPage } from './more.ts';

/** Answers of a mirror behind caches: which state each request gets, in the order of the requests for that offset. */
function lists(states: Record<number, string[]>) {
  const calls: string[] = [];
  const load = async (offset: number, fresh: boolean): Promise<Answer<Page<string>>> => {
    calls.push(`${offset}${fresh ? ' fresh' : ''}`);
    const queue = states[offset]!;
    const state = queue.length > 1 ? queue.shift()! : queue[0]!;
    return { meta: { state } as Answer<unknown>['meta'], data: { total: 9, offset, limit: 3, items: [`${state}:${offset}`] } };
  };
  return { load, calls };
}
const waits: number[] = [];
const wait = async (ms: number) => void waits.push(ms);

test('goes on with the next page', async () => {
  const { load, calls } = lists({ 3: ['a'] });
  const { answer, restart } = await nextPage(load, 3, 'a', wait);
  assert.deepEqual([answer.data.items, restart, calls], [['a:3'], false, ['3']]);
});

test('starts again when the register has changed', async () => {
  const { load, calls } = lists({ 0: ['b'], 3: ['b'] });
  const { answer, restart } = await nextPage(load, 3, 'a', wait);
  assert.deepEqual([answer.data.items, restart, calls], [['b:0'], true, ['3', '0 fresh', '3 fresh']]);
});

test('waits for a cache that still has an older answer', async () => {
  // The next page was stored before the list's first one: it catches up.
  const behind = lists({ 0: ['b'], 3: ['a', 'a', 'b'] });
  assert.equal((await nextPage(behind.load, 3, 'b', wait)).restart, false);
  // The first page is behind.
  const first = lists({ 0: ['a', 'b'], 3: ['b'] });
  const { answer, restart } = await nextPage(first.load, 3, 'a', wait);
  assert.deepEqual([answer.data.items, restart], [['b:0'], true]);
});

test('ends when the caches never agree', async () => {
  const { load } = lists({ 0: ['a'], 3: ['b'] });
  const { answer, restart } = await nextPage(load, 3, 'a', wait);
  assert.deepEqual([answer.meta.state, restart], ['a', true]);
});

test('a failed request fails', async () => {
  await assert.rejects(nextPage(() => Promise.reject(new Error('down')), 3, 'a', wait));
});
