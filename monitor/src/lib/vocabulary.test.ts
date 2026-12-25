import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FieldInfo } from './contract.ts';
import { Vocabulary } from './vocabulary.ts';

const field = (key: string, group: FieldInfo['group'], en?: string, de?: string, parts?: string[]): FieldInfo => {
  const path = key.split('|')[1]!;
  return { key, group, named: en !== undefined, label: { en: en ?? path, de: de ?? path }, ...(parts ? { parts } : {}) };
};

const v = new Vocabulary({
  links: { requestsFeed: '', subscribe: null, privacy: null, searchCsv: '' },
  families: [
    { id: 'pid', label: { en: 'PID', de: 'PID' }, description: { en: 'From the ID card', de: 'Aus dem Ausweis' }, types: ['urn:eudi:pid:1'] },
    { id: 'mdl', label: { en: 'Mobile driving licence', de: 'Mobiler Führerschein' }, description: { en: 'ISO' }, types: [] },
  ],
  fields: [
    field('pid|address', 'address', 'Address (whole entry)', 'Anschrift (ganzer Eintrag)', ['pid|address/locality', 'pid|address/country']),
    field('pid|address/locality', 'address', 'Town of residence', 'Wohnort'),
    field('pid|address/country', 'address', 'Country of residence', 'Wohnsitzland'),
    field('pid|birthdate', 'birth', 'Date of birth', 'Geburtsdatum'),
    field('pid|family_name', 'name', 'Family name', 'Familienname'),
    field('pid|given_name', 'name', 'Given name', 'Vorname'),
    field('mdl|some/new_field', 'other'),
  ],
  fieldNames: { picture: { en: 'Photo', de: 'Lichtbild' } },
  categories: [
    { id: 'aml', label: { en: 'KYC', de: 'Geldwäscheprävention' } },
    { id: 'other', label: { en: 'Other', de: 'Sonstiges' } },
  ],
  qualityRules: [{ id: 'no-claims', label: { en: 'No field', de: 'Ohne Felder' } }],
  claimAliases: { 'pid|birth_date': 'birthdate' },
});

test('labels follow the language, or the one asked for', () => {
  v.lang = 'de';
  assert.equal(v.familyLabel('mdl'), 'Mobiler Führerschein');
  assert.equal(v.familyLabel('mdl', 'en'), 'Mobile driving licence');
  assert.equal(v.claimLabel('pid|birthdate'), 'Geburtsdatum');
  assert.equal(v.categoryLabel('aml'), 'Geldwäscheprävention');
  assert.equal(v.ruleLabel('no-claims'), 'Ohne Felder');
  // English where there is no German description.
  assert.equal(v.familyDescription('mdl'), 'ISO');
  v.lang = 'en';
  assert.equal(v.claimLabel('pid|birthdate'), 'Date of birth');
});

test('ids the vocabulary does not have yet are readable', () => {
  assert.equal(v.familyLabel('type:https://example.org/vct/ticket/1'), 'ticket 1');
  assert.equal(v.familyLabel('type:urn:de:example:pass'), 'example pass');
  assert.equal(v.familyLabel('nonsense'), 'nonsense');
  assert.equal(v.familyDescription('nonsense'), undefined);
  assert.equal(v.claimLabel('pid|brand/new'), 'brand/new');
  assert.equal(v.hasFieldLabel('pid|brand/new'), false);
  assert.equal(v.fieldGroup('pid|brand/new'), 'other');
  assert.equal(v.partsOf('pid|brand/new'), undefined);
  assert.equal(v.categoryLabel('new'), 'Other');
  assert.equal(v.ruleLabel('new'), 'new');
});

test('a field nobody asks for any more keeps its plain name', () => {
  assert.equal(v.claimLabel('pid|picture'), 'Photo');
  assert.equal(v.claimLabel('pid|picture', 'de'), 'Lichtbild');
  assert.equal(v.hasFieldLabel('pid|picture'), true);
  assert.equal(v.claimLabel('pid|constructor'), 'constructor');
});

test('a key is a family and a path', () => {
  assert.equal(v.claimFamily('mdl|some/new_field'), 'mdl');
  assert.equal(v.claimPath('mdl|some/new_field'), 'some/new_field');
  assert.equal(v.hasFieldLabel('mdl|some/new_field'), false);
  assert.equal(v.hasFieldLabel('pid|address'), true);
});

test('whole entries and their parts', () => {
  assert.deepEqual(v.partsOf('pid|address'), ['pid|address/locality', 'pid|address/country']);
  assert.equal(v.wholeOf('pid|address/country'), 'pid|address');
  assert.equal(v.wholeOf('pid|birthdate'), undefined);
  assert.deepEqual(v.wholesOf('pid'), ['address']);
  assert.deepEqual(v.wholesOf('mdl'), []);
});

test('related fields are kept next to each other', () => {
  assert.deepEqual(v.byGroup(['pid|address/locality', 'pid|birthdate', 'pid|family_name', 'pid|address/country', 'pid|given_name']), [
    'pid|family_name',
    'pid|given_name',
    'pid|birthdate',
    'pid|address/locality',
    'pid|address/country',
  ]);
});
