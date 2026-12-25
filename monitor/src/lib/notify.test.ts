import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chosenOf, filterOf } from './notify.ts';

const choices = [{ id: 'pid', types: ['urn:pid', 'pid.1'] }, { id: 'mdl', types: ['mdl.1'] }];

test('a credential is ticked only if all its technical names are meant', () => {
  assert.deepEqual(chosenOf(['pid.1', 'urn:pid', 'x', 'x'], choices), { ids: ['pid'], others: 'x' });
  assert.deepEqual(chosenOf(['urn:pid', ' mdl.1 ', ''], choices), { ids: ['mdl'], others: 'urn:pid' });
  assert.deepEqual(chosenOf([], choices), { ids: [], others: '' });
});

test('the filter has every technical name once', () => {
  assert.deepEqual(filterOf(' DE-1 ', { ids: ['pid'], others: 'x\r\n\n urn:pid \n' }, choices), { identifier: 'DE-1', credentialMeta: ['urn:pid', 'pid.1', 'x'] });
  assert.deepEqual(filterOf(' ', { ids: [], others: ' \n' }, choices), {});
});

test('there and back', () => {
  const chosen = { ids: ['pid', 'mdl'], others: 'x\ny' };
  assert.deepEqual(chosenOf(filterOf('', chosen, choices).credentialMeta ?? [], choices), chosen);
});
