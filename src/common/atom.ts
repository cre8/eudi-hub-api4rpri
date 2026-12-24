/** Atom feeds (RFC 4287). */

/** Escapes text for XML and drops the characters XML 1.0 does not allow at all. */
export const xml = (s: string): string =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|\p{Surrogate}/gu, '').replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface AtomEntry {
  title: string;
  /** Permanent IRI of the entry. */
  id: string;
  updated: string;
  /** Page for people. */
  html: string;
  /** The same as JSON. */
  json: string;
  summary: string;
}

export interface AtomFeed {
  title: string;
  id: string;
  self: string;
  html: string;
  author: string;
  /** Newest first. */
  entries: AtomEntry[];
}

export function renderAtom(f: AtomFeed): string {
  const updated = f.entries[0]?.updated ?? new Date(0).toISOString();
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n` +
    `<title>${xml(f.title)}</title>\n<id>${xml(f.id)}</id>\n` +
    `<updated>${updated}</updated>\n<link rel="self" href="${xml(f.self)}"/>\n<link rel="alternate" type="text/html" href="${xml(f.html)}"/>\n` +
    `<author><name>${xml(f.author)}</name></author>\n` +
    f.entries
      .map(
        (e) =>
          `<entry>\n<title>${xml(e.title)}</title>\n<id>${xml(e.id)}</id>\n` +
          `<updated>${e.updated}</updated>\n` +
          `<link rel="alternate" type="text/html" href="${xml(e.html)}"/>\n` +
          `<link rel="related" type="application/json" href="${xml(e.json)}"/>\n` +
          `<summary>${xml(e.summary)}</summary>\n</entry>\n`,
      )
      .join('') +
    `</feed>\n`
  );
}
