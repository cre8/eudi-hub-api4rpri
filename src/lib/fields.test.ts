import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byGroup, childrenOf, expandClaims, fieldCount, fieldLabel } from './fields.ts';

test('a whole entry counts as its parts', () => {
  assert.deepEqual(childrenOf('pid|place_of_birth'), ['pid|place_of_birth/locality']);
  assert.equal(childrenOf('pid|family_name'), undefined);
  // The whole address and one of its parts reach the same four fields.
  const expanded = expandClaims(['pid|address', 'pid|address/postal_code', 'pid|family_name']);
  assert.deepEqual([...expanded].sort(), [
    'pid|address/country',
    'pid|address/locality',
    'pid|address/postal_code',
    'pid|address/street_address',
    'pid|family_name',
  ]);
  assert.equal(fieldCount(expanded), 5);
});

test('several age thresholds of one credential count once', () => {
  assert.equal(fieldCount(['pid|age_equal_or_over/16', 'pid|age_equal_or_over/18', 'pid|given_name']), 2);
  assert.equal(fieldCount(['pid|age_equal_or_over/18']), 1);
  // A year of birth is not a yes-or-no answer.
  assert.equal(fieldCount(['pid|age_equal_or_over/18', 'pid|age_birth_year']), 2);
});

test('fields get a plain name, unknown ones keep their path', () => {
  assert.equal(fieldLabel('pid|address/postal_code', 'de'), 'Postleitzahl');
  assert.equal(fieldLabel('pid|age_equal_or_over/18', 'en'), 'Aged 18 or over');
  assert.equal(fieldLabel('x|some/new_field', 'en'), 'some/new_field');
});

test('related fields are kept next to each other', () => {
  assert.deepEqual(byGroup(['pid|address/locality', 'pid|birthdate', 'pid|family_name', 'pid|address/country', 'pid|given_name']), [
    'pid|family_name',
    'pid|given_name',
    'pid|birthdate',
    'pid|address/locality',
    'pid|address/country',
  ]);
});
