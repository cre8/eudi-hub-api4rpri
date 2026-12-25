import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { EventView } from '../lib/contract.ts';
import { Vocabulary } from '../lib/vocabulary.ts';
import { notifyLinks } from '../ui/parts.ts';
import { eventList } from './changes.ts';

// The browser's store of the chosen language.
const stored = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let lang = 'en';
before(() => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => lang } }));
after(() => (stored ? Object.defineProperty(globalThis, 'localStorage', stored) : Reflect.deleteProperty(globalThis, 'localStorage')));

const M = 'https://mirror.example';
const vocabulary = (subscribe: string | null = null) =>
  new Vocabulary({
    links: { requestsFeed: `${M}/feed.atom`, subscribe, searchCsv: `${M}/search.csv`, privacy: null },
    families: [{ id: 'pid', label: { en: 'PID', de: 'PID' }, types: ['urn:pid'] }],
    fields: [], fieldNames: {}, categories: [], qualityRules: [], claimAliases: {},
  });
const event = (e: Partial<EventView>): EventView => ({ at: '2026-12-24T10:00:00.000Z', kind: 'rp-changed', source: 'snapshot', party: { id: 'p1', name: 'A & B' }, detail: '', ...e });
const text = (html: unknown) => String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

test('a first request names the credential and links to it', () => {
  const html = String(eventList(vocabulary(), [event({ kind: 'credential-requested', source: 'register', family: 'pid', detail: 'urn:pid' })]));
  assert.match(html, /Asks for <a href="#\/credential\/pid">PID<\/a> for the first time/);
  assert.match(text(html), /A &amp; B · Asks for PID for the first time urn:pid First request$/);
});

test('changed details say what went and what came, as far as the mirror tells', () => {
  const changes: EventView['changes'] = [
    { detail: 'name', removed: ['<b>Old</b>'], added: ['New'] },
    { detail: 'sector', removed: ['private'], added: ['public'] },
    { detail: 'supportUris', removed: [], added: ['https://x.example'] },
    { detail: 'emails' },
  ];
  const list = () => String(eventList(vocabulary(), [event({ changes, detail: 'name, sector, supportUris, emails' })], true));
  assert.match(text(list()), /Party details changed Name: &lt;b&gt;Old&lt;\/b&gt; → New Sector: Private → Public sector Support: none → https:\/\/x.example Email Party$/);
  assert.ok(!list().includes('A &amp; B'), 'the page of a party does not name it in every line');
  lang = 'de';
  assert.match(text(list()), /Sektor: Privat → Öffentliche Stelle Support: keine Angabe → /);
  lang = 'en';
});

test('subscribing is offered only while the service does; the feed always', () => {
  const off = String(notifyLinks(vocabulary(), 'Notify me', { party: { id: 'p1', wrpId: 'DP:DE-1' } }));
  assert.ok(!off.includes('Notify me'));
  assert.match(off, /href="https:\/\/mirror\.example\/feed\.atom\?identifier=DP%3ADE-1"/);
  const on = String(notifyLinks(vocabulary('https://monitor.example/#/notify'), 'Notify me', { party: { id: 'p1', wrpId: 'DP:DE-1' }, types: ['urn:a', 'b&c'] }));
  assert.match(on, /href="#\/notify\?party=p1&amp;identifier=DP%3ADE-1&amp;type=urn%3Aa&amp;type=b%26c"/);
  assert.match(on, /feed\.atom\?identifier=DP%3ADE-1&amp;credentialMeta=urn%3Aa&amp;credentialMeta=b%26c"/);
  assert.match(String(notifyLinks(vocabulary(), '')), /href="https:\/\/mirror\.example\/feed\.atom"/);
});
