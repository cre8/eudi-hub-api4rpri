import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { PrivacyNotice } from '../lib/contract.ts';
import { noticeText } from './privacy.ts';

const stored = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
let lang = 'en';
before(() => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => lang } }));
after(() => (stored ? Object.defineProperty(globalThis, 'localStorage', stored) : Reflect.deleteProperty(globalThis, 'localStorage')));

const full: PrivacyNotice = {
  operator: 'Ada <Example>', address: 'Street 1, 12345 City', email: 'privacy@monitor.test', officer: 'dpo@monitor.test', authority: 'Authority X', hosting: 'Host GmbH, Germany',
  mail: { provider: 'Mail Ltd, USA', logDays: 31 }, transfer: { en: 'Copy: https://mail.example/dpa.', de: 'Kopie: https://mail.example/dpa.' }, logDays: 30, accessLogDays: 7,
};
const lean: PrivacyNotice = { ...full, officer: null, authority: null, hosting: null, mail: null, transfer: null, accessLogDays: null };
const both = (n: PrivacyNotice): string[] => ['en', 'de'].map((l) => ((lang = l), String(noticeText(n))));

test('what the operator says is in both languages', () => {
  for (const html of both(full)) {
    for (const said of ['Ada &lt;Example&gt;', 'Street 1, 12345 City', 'mailto:privacy@monitor.test', 'dpo@monitor.test', 'Authority X', 'Host GmbH, Germany', 'Mail Ltd, USA', '31 ', '30 ', '7 ']) {
      assert.ok(html.includes(said), said);
    }
    assert.match(html, /<a href="https:\/\/mail\.example\/dpa" [^>]*>https:\/\/mail\.example\/dpa<\/a>\./);
    assert.ok(!/undefined|null|\[object/.test(html));
  }
});

test('nothing is said about what there is not', () => {
  const [en = '', de = ''] = both(lean);
  assert.ok(!/mail provider|hosting provider|Art\. 28|tracking pixels|confirm it/i.test(en), en);
  assert.ok(!/Mailanbieter|Hostinganbieter|Art\. 28|Zählpixel/.test(de));
  assert.match(en, /No access log is kept/);
  assert.match(en, /server of our own/);
  assert.match(en, /not transferred to countries outside the EU\/EEA/);
});

test('both languages have the same parts', () => {
  for (const n of [full, lean]) {
    const [en, de] = both(n).map((html) => (html.match(/<(h2|h3|tr|li|p)\b/g) ?? []).join());
    assert.equal(en, de);
  }
});
