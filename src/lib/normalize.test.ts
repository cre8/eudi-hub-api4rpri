import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanType, familyOf } from './aliases.ts';
import { categorize } from './categories.ts';
import { parseClaim } from './normalize.ts';

const paths = (format: string, family: string, raw: string[]) => parseClaim(format, family, raw).map((c) => c.path);

test('a clean SD-JWT path is kept as is', () => {
  const [claim] = parseClaim('dc+sd-jwt', 'pid', ['address', 'postal_code']);
  assert.equal(claim?.path, 'address/postal_code');
  assert.equal(claim?.repaired, false);
});

test('mdoc paths drop the namespace and use the SD-JWT name', () => {
  assert.deepEqual(paths('mso_mdoc', 'pid', ['eu.europa.ec.eudi.pid.1', 'resident_city']), ['address/locality']);
  assert.deepEqual(paths('mso_mdoc', 'pid', ['eu.europa.ec.eudi.pid.1', 'age_over_18']), ['age_equal_or_over/18']);
  assert.deepEqual(paths('mso_mdoc', 'mdl', ['org.iso.18013.5.1', 'birth_date']), ['birth_date']);
});

test('several names pasted into one segment become several fields', () => {
  const claims = parseClaim('dc+sd-jwt', 'pid', ['family_name birth_name birthdate age_equal_or_over', '12 age_equal_or_over', '16']);
  assert.deepEqual(
    claims.map((c) => c.path),
    ['family_name', 'birth_family_name', 'birthdate', 'age_equal_or_over/12', 'age_equal_or_over/16'],
  );
  assert.ok(claims.every((c) => c.repaired));
});

test('a list of names registered as one path becomes several fields', () => {
  assert.deepEqual(
    paths('dc+sd-jwt', 'pid', ['family_name', 'given_name', 'birthdate', 'address.postal_code', 'address.street_address']),
    ['family_name', 'given_name', 'birthdate', 'address/postal_code', 'address/street_address'],
  );
});

test('quotes and dots are repaired', () => {
  assert.deepEqual(paths('dc+sd-jwt', 'pid', ['age_equal_or_over', '"18"']), ['age_equal_or_over/18']);
  assert.deepEqual(paths('dc+sd-jwt', 'pid', ['address.postal_code']), ['address/postal_code']);
});

test('types are trimmed and grouped into families', () => {
  assert.equal(cleanType('urn:eudi:pid:de:1"'), 'urn:eudi:pid:de:1');
  assert.equal(familyOf('eu.europa.ec.eudi.pid.1'), 'pid');
  assert.equal(familyOf('urn:example:unknown'), 'type:urn:example:unknown');
});

test('purposes fall into categories by keyword', () => {
  assert.deepEqual(categorize(['Verification of Your Age of Majority']), ['age']);
  assert.ok(categorize(['Identifizierung nach dem Geldwäschegesetz (GwG)']).includes('aml'));
  assert.ok(!categorize(['Sign up for an account']).includes('signature'));
  assert.deepEqual(categorize(['DEMO: to get your package']), ['other']);
});
