import { type Received, orNull } from '../lib/api.ts';
import type { CredentialStats, CredentialsStats, UseView } from '../lib/contract.ts';
import type { Vocabulary } from '../lib/vocabulary.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, pick, plural, route } from '../ui/dom.ts';
import { type MoreList, moreButton } from '../ui/more.ts';
import { claimChips, claimHref, claimName, familyHref, formatLabel, notFound, notifyLinks, pageHeader, partyLinks, rpLink } from '../ui/parts.ts';
import type { PageModule } from './page.ts';

const formats = (ids: string[]) => ids.map(formatLabel).join(', ');
/** The search for everyone who declares to issue the credential. */
const issuersHref = (id: string) => route('search', { issues: id });

export const credentialsPage: PageModule<Received<CredentialsStats>> = {
  section: 'credentials',
  load: (api) => api.credentials(),
  title: () => L('Credentials', 'Nachweise'),
  render: (v, { data }) => credentials(v, data),
};

function credentials(v: Vocabulary, { verifiers, families }: CredentialsStats): Html {
  const requested = families.filter((f) => f.requestedBy > 0);
  const unrequested = families.filter((f) => f.requestedBy === 0);
  return html`
    ${pageHeader(
      L('Credentials', 'Nachweise'),
      L(
        'Every kind of credential in the register: who asks for it and who declares that they issue it. Different types and spellings of the same credential are grouped; the data quality page lists the grouping.',
        'Jede Art von Nachweis im Register: wer sie anfragt und wer angibt, sie auszustellen. Verschiedene Typen und Schreibweisen desselben Nachweises sind zusammengefasst; die Seite Datenqualität zeigt die Zuordnung.',
      ),
    )}
    <section class="card">
      <h2>${L('Requested credentials', 'Angefragte Nachweise')} <span class="count">${requested.length}</span></h2>
      <p class="sub">${L(
        `Bars: parties asking for the credential, out of ${fmt(verifiers)} that request any.`,
        `Balken: Beteiligte, die den Nachweis anfragen, von ${fmt(verifiers)}, die überhaupt Nachweise anfragen.`,
      )}</p>
      <div class="uses">${requested.map((f) => {
        const { id } = f;
        const description = v.familyDescription(id);
        return html`<article class="use cred-card">
          <h3><a href="${familyHref(id)}">${v.familyLabel(id)}</a></h3>
          ${description ? html`<p class="muted">${description}</p>` : ''}
          ${hbar(
            [{ label: L('Asked for by', 'Angefragt von'), value: f.requestedBy, note: L('parties', 'Beteiligten'), href: route('search', { asks: id }) }],
            { max: verifiers },
          )}
          <dl class="facts">
            <dt>${L('Intended uses', 'Beabsichtigte Verwendungen')}</dt><dd>${fmt(f.uses)}</dd>
            <dt>${L('Issued by', 'Ausgestellt von')}</dt><dd>${f.providedBy ? partyLinks(f.issuers, issuersHref(id)) : L('no registered party', 'keinem registrierten Beteiligten')}</dd>
            <dt>${L('Formats', 'Formate')}</dt><dd>${formats(f.formats)} · ${plural(f.types, L('type', 'Typ'), L('types', 'Typen'))}</dd>
          </dl>
          ${f.topFields.length ? html`<p class="sub">${L('Most requested fields', 'Am häufigsten angefragte Felder')}</p>${claimChips(v, f.topFields)}` : ''}
        </article>`;
      })}</div>
    </section>
    <section class="card">
      <h2>${L('Declared by issuers, not requested yet', 'Von Ausstellern angegeben, noch nicht angefragt')} <span class="count">${unrequested.length}</span></h2>
      <p class="sub">${L(
        'Credentials a registered party declares to issue that no intended use in this register asks for.',
        'Nachweise, die ein registrierter Beteiligter auszustellen angibt, die aber keine beabsichtigte Verwendung in diesem Register anfragt.',
      )}</p>
      ${unrequested.length
        ? dataTable({
            head: [L('Credential', 'Nachweis'), L('Issued by', 'Ausgestellt von'), L('Formats', 'Formate'), L('Types', 'Typen')],
            rows: unrequested.map((f) => [
              html`<a href="${familyHref(f.id)}">${v.familyLabel(f.id)}</a>`,
              partyLinks(f.issuers, issuersHref(f.id)),
              formats(f.formats),
              f.types,
            ]),
          })
        : html`<p class="empty">${L('None', 'Keine')}</p>`}
    </section>`;
}

/** Who asks for the credential and what for. */
const purposeItems = (v: Vocabulary, id: string, uses: UseView[]) =>
  html`${uses.map(
    (u) => html`<li>
                  <p><strong>${rpLink(u.party)}</strong>: ${pick(u.purpose)}</p>
                  ${claimChips(v, u.credentials.filter((c) => c.family === id).flatMap((c) => c.claims))}
                </li>`,
  )}`;

/** The rest of a purpose category; the button is called `purposes:<category>`. */
const morePurposes: MoreList<UseView> = {
  load: (api, { id }, category, slice) => api.uses({ family: id, category }, slice),
  items: (v, items, { id }) => purposeItems(v, id, items),
};

export const credentialPage: PageModule<Received<CredentialStats> | null> = {
  section: 'credentials',
  load: (api, { id }) => orNull(api.credential(id)),
  title: (v, _answer, { id }) => v.familyLabel(id),
  render: (v, answer) => (answer ? credential(v, answer) : notFound(L('This credential', 'Dieser Nachweis'))),
  lists: { purposes: morePurposes },
};

function credential(v: Vocabulary, { data, meta }: Received<CredentialStats>): Html {
  const { id, requestedBy, uses, providedBy, fields } = data;
  const label = v.familyLabel(id);
  const together = data.together.map((x) => ({ ...x, label: v.familyLabel(x.id) }));

  return html`
    ${pageHeader(label, v.familyDescription(id), notifyLinks(v, L('Notify me when another party asks for it', 'Benachrichtigen, wenn ein weiterer Beteiligter ihn anfragt'), { types: data.types.map((t) => t.type) }))}
    ${statTiles([
      { label: L('Requested by', 'Angefragt von'), value: requestedBy, note: L('relying parties', 'vertrauenden Beteiligten'), href: route('search', { asks: id }) },
      { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: uses },
      { label: L('Issued by', 'Ausgestellt von'), value: providedBy, note: L('registered parties', 'registrierten Beteiligten'), href: providedBy ? issuersHref(id) : undefined },
    ])}
    <section class="card">
      <h2>${L('Types', 'Typen')}</h2>
      ${dataTable({
        head: [L('Type', 'Typ'), L('Formats', 'Formate'), L('Requested', 'Angefragt'), L('Issued', 'Ausgestellt')],
        rows: data.types.map((t) => [html`<code>${t.type}</code>`, formats(t.formats), t.requested, t.provided]),
      })}
      ${providedBy
        ? html`<p>${L('Issued by', 'Ausgestellt von')} ${partyLinks(data.issuers, issuersHref(id))}.</p>`
        : html`<p class="muted">${L('No registered party declares that it issues this credential.', 'Kein registrierter Beteiligter gibt an, diesen Nachweis auszustellen.')}</p>`}
    </section>
    ${uses === 0
      ? ''
      : html`<div class="grid-2">
          ${figure(
            L('Requested fields', 'Angefragte Felder'),
            L(`Relying parties asking for each field of the ${label}`, `Vertrauende Beteiligte, die das jeweilige Feld des Nachweises „${label}“ anfragen`),
            hbar(
              fields.slice(0, 25).map((c) => ({
                label: v.claimLabel(c.key),
                code: v.claimPath(c.key),
                value: c.parties,
                href: claimHref(c.key),
                tip: L(
                  `${v.claimLabel(c.key)}: ${fmt(c.parties)} of ${fmt(requestedBy)} parties, ${fmt(c.uses)} intended uses`,
                  `${v.claimLabel(c.key)}: ${fmt(c.parties)} von ${fmt(requestedBy)} Beteiligten, ${fmt(c.uses)} beabsichtigte Verwendungen`,
                ),
              })),
              { max: requestedBy },
            ),
            {
              head: [L('Field', 'Feld'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen')],
              rows: fields.map((c) => [claimName(v, c.key), c.parties, c.uses]),
            },
          )}
          ${figure(
            L('Requested in the same intended use', 'In derselben beabsichtigten Verwendung angefragt'),
            L(
              'Parties that name another credential next to this one. The register cannot say whether they are needed together or are alternatives.',
              'Beteiligte, die daneben einen anderen Nachweis nennen. Das Register kann nicht ausdrücken, ob sie zusammen nötig sind oder Alternativen.',
            ),
            hbar(
              together.map((x) => ({
                label: x.label,
                value: x.parties,
                href: familyHref(x.id),
                tip: L(
                  `${x.label}: named next to it by ${fmt(x.parties)} of ${fmt(requestedBy)} parties (${pct(x.parties / requestedBy)})`,
                  `${x.label}: daneben genannt von ${fmt(x.parties)} von ${fmt(requestedBy)} Beteiligten (${pct(x.parties / requestedBy)})`,
                ),
              })),
              { max: requestedBy },
            ),
            { head: [L('Credential', 'Nachweis'), L('Parties', 'Beteiligte')], rows: together.map((x) => [x.label, x.parties]) },
          )}
        </div>
        <section class="card">
          <h2>${L('Purposes', 'Zwecke')}</h2>
          <p class="muted">${L(
            'Grouped by keyword. A purpose that fits several groups is shown in each.',
            'Nach Stichwörtern gruppiert. Ein Zweck, der zu mehreren Gruppen passt, steht in jeder.',
          )}</p>
          ${data.purposes.map(
            ({ category, uses: page }) => html`<details class="card purpose-group" open>
              <summary><h3>${v.categoryLabel(category)} <span class="count">${page.total}</span></h3></summary>
              <ul class="purpose-list">${purposeItems(v, id, page.items)}</ul>${moreButton(`purposes:${category}`, page, meta.state)}
            </details>`,
          )}
        </section>`}`;
}
