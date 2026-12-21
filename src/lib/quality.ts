import { MDOC_DOCTYPES } from './aliases.ts';
import type { QualityIssue, RelyingParty } from './types.ts';

export const QUALITY_RULES: Record<string, string> = {
  'type-cleaned': 'Credential type had stray quotes or whitespace',
  'claim-repaired': 'Field path had to be repaired to read it',
  'doctype-as-vct': 'SD-JWT request names an mdoc doctype as vct',
  'duplicate-credential': 'Same credential type requested more than once in one intended use',
  'no-claims': 'Credential requested without any field',
  'no-privacy-policy': 'Intended use without a privacy policy link',
  'nothing-declared': 'Registered without an intended use or a provided attestation',
  'entitled-not-issuing': 'Entitled to issue attestations but declares none',
  'issuing-not-entitled': 'Declares provided attestations without the issuer entitlement',
};

const ISSUER_ENTITLEMENTS = ['Non_Q_EAA_Provider', 'Q_EAA_Provider', 'PUB_EAA_Provider', 'PID_Provider'];

export function qualityIssues(rps: RelyingParty[]): QualityIssue[] {
  const issues: QualityIssue[] = [];
  for (const rp of rps) {
    const add = (rule: string, detail: string, useId?: string) =>
      issues.push({ rule, rpId: rp.id, rpName: rp.name, useId, detail });

    if (rp.uses.length === 0 && rp.provides.length === 0) add('nothing-declared', 'No intended use, no provided attestation');
    const entitled = rp.entitlements.some((e) => ISSUER_ENTITLEMENTS.includes(e));
    if (entitled && rp.provides.length === 0) add('entitled-not-issuing', rp.entitlements.join(', '));
    if (!entitled && rp.provides.length > 0) add('issuing-not-entitled', rp.entitlements.join(', ') || 'no entitlement');
    for (const a of rp.provides) {
      if (a.rawType !== a.type) add('type-cleaned', `${JSON.stringify(a.rawType)} read as ${a.type}`);
    }

    for (const u of rp.uses) {
      if (!u.privacyPolicy) add('no-privacy-policy', 'No privacy policy link', u.id);
      const seen = new Map<string, number>();
      for (const c of u.credentials) {
        seen.set(`${c.format} ${c.type}`, (seen.get(`${c.format} ${c.type}`) ?? 0) + 1);
        if (c.rawType !== c.type) add('type-cleaned', `${JSON.stringify(c.rawType)} read as ${c.type}`, u.id);
        if (c.format === 'dc+sd-jwt' && MDOC_DOCTYPES.has(c.type)) add('doctype-as-vct', `vct ${c.type}`, u.id);
        if (c.claims.length === 0) add('no-claims', `${c.format} ${c.type}`, u.id);
        const repaired = new Map<string, string[]>();
        for (const cl of c.claims) {
          if (!cl.repaired) continue;
          const raw = JSON.stringify(cl.raw.map((s) => s.replace(/\s+/g, ' ')));
          repaired.set(raw, [...(repaired.get(raw) ?? []), cl.path]);
        }
        for (const [raw, paths] of repaired) add('claim-repaired', `${raw} read as ${paths.join(', ')}`, u.id);
      }
      for (const [type, n] of seen) if (n > 1) add('duplicate-credential', `${type} × ${n}`, u.id);
    }
  }
  return issues;
}
