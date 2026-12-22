import type { Analytics } from '../lib/analytics.ts';
import { CATEGORIES, OTHER_CATEGORY } from '../lib/categories.ts';
import { dataTable, figure, hbar, statTiles } from '../ui/charts.ts';
import { type Html, L, fmt, html, pct, pick, plural, route } from '../ui/dom.ts';
import { catLabel, claimChips, claimHref, claimName, familyHref, formatLabel, notFound, pageHeader, rpLink } from '../ui/parts.ts';

export function credentialsPage(a: Analytics): Html {
  const families = a.familiesByDemand();
  const requested = families.filter((f) => f.requestedBy.size > 0);
  const unrequested = families.filter((f) => f.requestedBy.size === 0);
  const verifiers = a.rps.filter((r) => r.roles.verifier).length;
  const formatsOf = (id: string) => [...new Set([...a.families.get(id)!.types.values()].flatMap((t) => [...t.formats]))].map(formatLabel);
  const issuers = (ids: Set<string>) => [...ids].map((id, i) => html`${i ? ', ' : ''}${rpLink(a.rp(id)!)}`);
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
        const id = f.family.id;
        const top = a.claimStats(id).slice(0, 6);
        return html`<article class="use cred-card">
          <h3><a href="${familyHref(id)}">${a.familyLabel(id)}</a></h3>
          ${a.familyDescription(id) ? html`<p class="muted">${a.familyDescription(id)}</p>` : ''}
          ${hbar(
            [{ label: L('Asked for by', 'Angefragt von'), value: f.requestedBy.size, note: L('parties', 'Beteiligten'), href: route('search', { asks: id }) }],
            { max: verifiers },
          )}
          <dl class="facts">
            <dt>${L('Intended uses', 'Beabsichtigte Verwendungen')}</dt><dd>${fmt(f.uses)}</dd>
            <dt>${L('Issued by', 'Ausgestellt von')}</dt><dd>${f.providedBy.size ? issuers(f.providedBy) : L('no registered party', 'keinem registrierten Beteiligten')}</dd>
            <dt>${L('Formats', 'Formate')}</dt><dd>${formatsOf(id).join(', ')} · ${plural(f.types.size, L('type', 'Typ'), L('types', 'Typen'))}</dd>
          </dl>
          ${top.length ? html`<p class="sub">${L('Most requested fields', 'Am häufigsten angefragte Felder')}</p>${claimChips(a, top.map((c) => c.key))}` : ''}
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
              html`<a href="${familyHref(f.family.id)}">${a.familyLabel(f.family.id)}</a>`,
              html`${issuers(f.providedBy)}`,
              formatsOf(f.family.id).join(', '),
              f.types.size,
            ]),
          })
        : html`<p class="empty">${L('None', 'Keine')}</p>`}
    </section>`;
}

export function credentialPage(a: Analytics, id: string): Html {
  const stats = a.families.get(id);
  if (!stats) return notFound(L('This credential', 'Dieser Nachweis'));
  const label = a.familyLabel(id);
  const uses = a.usesOfFamily(id);
  const claims = a.claimStats(id);
  const others = a
    .familiesByDemand()
    .filter((f) => f.family.id !== id)
    .map((f) => ({ id: f.family.id, label: a.familyLabel(f.family.id), n: a.partiesWith([id, f.family.id], 'family').size }))
    .filter((x) => x.n > 0);
  const byCategory = [...CATEGORIES, OTHER_CATEGORY]
    .map((c) => ({ id: c.id, uses: uses.filter((u) => u.use.categories.includes(c.id)) }))
    .filter((x) => x.uses.length > 0)
    .sort((x, y) => y.uses.length - x.uses.length);
  const providers = [...stats.providedBy].map((rid) => a.rp(rid)!);

  return html`
    ${pageHeader(label, a.familyDescription(id))}
    ${statTiles([
      { label: L('Requested by', 'Angefragt von'), value: stats.requestedBy.size, note: L('relying parties', 'vertrauenden Beteiligten'), href: route('search', { asks: id }) },
      { label: L('Intended uses', 'Beabsichtigte Verwendungen'), value: stats.uses },
      { label: L('Issued by', 'Ausgestellt von'), value: stats.providedBy.size, note: L('registered parties', 'registrierten Beteiligten'), href: stats.providedBy.size ? route('search', { issues: id }) : undefined },
    ])}
    <section class="card">
      <h2>${L('Types', 'Typen')}</h2>
      ${dataTable({
        head: [L('Type', 'Typ'), L('Formats', 'Formate'), L('Requested', 'Angefragt'), L('Issued', 'Ausgestellt')],
        rows: [...stats.types.entries()].map(([t, s]) => [html`<code>${t}</code>`, [...s.formats].map(formatLabel).join(', '), s.requested, s.provided]),
      })}
      ${providers.length
        ? html`<p>${L('Issued by', 'Ausgestellt von')} ${providers.map((p, i) => html`${i ? ', ' : ''}${rpLink(p)}`)}.</p>`
        : html`<p class="muted">${L('No registered party declares that it issues this credential.', 'Kein registrierter Beteiligter gibt an, diesen Nachweis auszustellen.')}</p>`}
    </section>
    ${uses.length === 0
      ? ''
      : html`<div class="grid-2">
          ${figure(
            L('Requested fields', 'Angefragte Felder'),
            L(`Relying parties asking for each field of the ${label}`, `Vertrauende Beteiligte, die das jeweilige Feld des Nachweises „${label}“ anfragen`),
            hbar(
              claims.slice(0, 25).map((c) => ({
                label: a.claimLabel(c.key),
                code: c.path,
                value: c.rps.size,
                href: claimHref(c.key),
                tip: L(
                  `${a.claimLabel(c.key)}: ${fmt(c.rps.size)} of ${fmt(stats.requestedBy.size)} parties, ${fmt(c.uses)} intended uses`,
                  `${a.claimLabel(c.key)}: ${fmt(c.rps.size)} von ${fmt(stats.requestedBy.size)} Beteiligten, ${fmt(c.uses)} beabsichtigte Verwendungen`,
                ),
              })),
              { max: stats.requestedBy.size },
            ),
            {
              head: [L('Field', 'Feld'), L('Parties', 'Beteiligte'), L('Intended uses', 'Beabsichtigte Verwendungen')],
              rows: claims.map((c) => [claimName(a, c.key), c.rps.size, c.uses]),
            },
          )}
          ${figure(
            L('Requested in the same intended use', 'In derselben beabsichtigten Verwendung angefragt'),
            L(
              'Parties that name another credential next to this one. The register cannot say whether they are needed together or are alternatives.',
              'Beteiligte, die daneben einen anderen Nachweis nennen. Das Register kann nicht ausdrücken, ob sie zusammen nötig sind oder Alternativen.',
            ),
            hbar(
              others.map((x) => ({
                label: x.label,
                value: x.n,
                href: familyHref(x.id),
                tip: L(
                  `${x.label}: named next to it by ${fmt(x.n)} of ${fmt(stats.requestedBy.size)} parties (${pct(x.n / stats.requestedBy.size)})`,
                  `${x.label}: daneben genannt von ${fmt(x.n)} von ${fmt(stats.requestedBy.size)} Beteiligten (${pct(x.n / stats.requestedBy.size)})`,
                ),
              })),
              { max: stats.requestedBy.size },
            ),
            { head: [L('Credential', 'Nachweis'), L('Parties', 'Beteiligte')], rows: others.map((x) => [x.label, x.n]) },
          )}
        </div>
        <section class="card">
          <h2>${L('Purposes', 'Zwecke')}</h2>
          <p class="muted">${L(
            'Grouped by keyword. A purpose that fits several groups is shown in each.',
            'Nach Stichwörtern gruppiert. Ein Zweck, der zu mehreren Gruppen passt, steht in jeder.',
          )}</p>
          ${byCategory.map(
            ({ id: cat, uses: list }) => html`<details class="card purpose-group" open>
              <summary><h3>${catLabel(cat)} <span class="count">${list.length}</span></h3></summary>
              <ul class="purpose-list">${list.map(
                (u) => html`<li>
                  <p><strong>${rpLink(u.rp)}</strong>: ${pick(u.use.purpose)}</p>
                  ${claimChips(a, u.use.credentials.filter((cr) => cr.family === id).flatMap((cr) => cr.claims.map((cl) => cl.key)))}
                </li>`,
              )}</ul>
            </details>`,
          )}
        </section>`}`;
}
