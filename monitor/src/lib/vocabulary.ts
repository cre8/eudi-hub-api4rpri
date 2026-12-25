import type { FamilyInfo, FieldGroup, FieldInfo, Label, ServiceLinks, Vocabulary as Data } from './contract.ts';

type Lang = 'en' | 'de';

const FIELD_GROUPS: readonly FieldGroup[] = ['name', 'birth', 'age', 'address', 'document', 'other'];

/** A label for a type that has no family: the last meaningful part of a URL or URN. */
function shortType(type: string): string {
  const parts = type.split(/[/:]/).filter(Boolean);
  return parts.slice(-2).join(' ') || type;
}

/**
 * Names for the ids in the answers. The rules behind them are the mirror's; see /x/vocabulary.
 * An answer can be newer than the vocabulary, so every method has an answer for an unknown id.
 * Field keys are `<family>|<path>`.
 */
export class Vocabulary {
  /** Language for labels; set before each render. */
  lang: Lang = 'en';
  /** Pages, feeds and files of the mirror itself. */
  readonly links: ServiceLinks;
  readonly families: FamilyInfo[];
  readonly categories: { id: string; label: Label }[];
  readonly qualityRules: { id: string; label: Label }[];
  /** `<family>|<registered name>` to the path it is counted under. */
  readonly claimAliases: Record<string, string>;
  private readonly fieldNames: Record<string, Label>;
  private readonly familyById: Map<string, FamilyInfo>;
  private readonly fieldByKey: Map<string, FieldInfo>;
  private readonly wholeByPart = new Map<string, string>();

  constructor(data: Data) {
    this.links = data.links;
    this.families = data.families;
    this.categories = data.categories;
    this.qualityRules = data.qualityRules;
    this.claimAliases = data.claimAliases;
    this.fieldNames = data.fieldNames;
    this.familyById = new Map(data.families.map((f) => [f.id, f]));
    this.fieldByKey = new Map(data.fields.map((f) => [f.key, f]));
    for (const f of data.fields) for (const part of f.parts ?? []) this.wholeByPart.set(part, f.key);
  }

  familyLabel(id: string, lang: Lang = this.lang): string {
    const f = this.familyById.get(id);
    if (f) return f.label[lang];
    return id.startsWith('type:') ? shortType(id.slice('type:'.length)) : id;
  }

  /** All technical names of the credential. */
  familyTypes(id: string): string[] {
    return this.familyById.get(id)?.types ?? [];
  }

  familyDescription(id: string, lang: Lang = this.lang): string | undefined {
    const d = this.familyById.get(id)?.description;
    return d?.[lang] ?? d?.en;
  }

  /** A plain name for the field; fields without one keep their registered path. */
  claimLabel(key: string, lang: Lang = this.lang): string {
    return (this.fieldByKey.get(key)?.label ?? this.nameOf(key))?.[lang] ?? this.claimPath(key);
  }

  /** The name of a field that nobody asks for (any more). */
  private nameOf(key: string): Label | undefined {
    const path = this.claimPath(key);
    return Object.hasOwn(this.fieldNames, path) ? this.fieldNames[path] : undefined;
  }

  /** The field's path as registered, after the mapping of spellings. */
  claimPath(key: string): string {
    return key.slice(key.indexOf('|') + 1);
  }

  claimFamily(key: string): string {
    return key.slice(0, key.indexOf('|'));
  }

  /** True when the field has a plain name, so the registered path is worth showing next to it. */
  hasFieldLabel(key: string): boolean {
    return this.fieldByKey.get(key)?.named ?? !!this.nameOf(key);
  }

  /** The keys of the fields a whole entry holds, or undefined for an ordinary field. */
  partsOf(key: string): string[] | undefined {
    return this.fieldByKey.get(key)?.parts;
  }

  /** The paths of the whole entries of a family, e.g. `address`. */
  wholesOf(family: string): string[] {
    return [...this.fieldByKey.values()].filter((f) => f.parts && this.claimFamily(f.key) === family).map((f) => this.claimPath(f.key));
  }

  /** The key of the whole entry that holds the field. */
  wholeOf(key: string): string | undefined {
    return this.wholeByPart.get(key);
  }

  /** A coarse topic, used to keep related fields next to each other. */
  fieldGroup(key: string): FieldGroup {
    return this.fieldByKey.get(key)?.group ?? 'other';
  }

  /** Orders fields by topic, keeping the given order within a topic. */
  byGroup(keys: Iterable<string>): string[] {
    const place = (key: string) => FIELD_GROUPS.indexOf(this.fieldGroup(key));
    return [...keys].sort((a, b) => place(a) - place(b));
  }

  /** An unknown category reads as "Other", the last one. */
  categoryLabel(id: string, lang: Lang = this.lang): string {
    const c = this.categories.find((x) => x.id === id) ?? this.categories.find((x) => x.id === 'other');
    return c?.label[lang] ?? id;
  }

  ruleLabel(id: string, lang: Lang = this.lang): string {
    return this.qualityRules.find((r) => r.id === id)?.label[lang] ?? id;
  }
}
