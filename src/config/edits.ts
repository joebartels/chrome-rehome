import { isRuleId, parseConfig, type Config } from './schema';

export type RuleList = 'groupingRules' | 'duplicateRules';
export type Feature = 'groupingEnabled' | 'deduplicationEnabled';
export type SavedRule = Config[RuleList][number];
export type SettingsEdit =
  | Readonly<{ kind: 'replace'; before: Config; after: Config }>
  | Readonly<{ kind: 'feature'; feature: Feature; before: boolean; after: boolean }>
  | Readonly<{ kind: 'insert'; list: RuleList; rule: SavedRule; beforeId: string | null }>
  | Readonly<{ kind: 'update'; list: RuleList; before: SavedRule; after: SavedRule }>
  | Readonly<{ kind: 'delete'; list: RuleList; rule: SavedRule }>
  | Readonly<{ kind: 'swap'; list: RuleList; first: string; second: string }>;

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseRow(list: RuleList, raw: unknown): SavedRule | undefined {
  const parsed = parseConfig({ schemaVersion: 5, enabled: false, groupingEnabled: true, deduplicationEnabled: true,
    groupingRules: [], duplicateRules: [], [list]: [raw] });
  return parsed.kind === 'ready' ? parsed.config[list][0] : undefined;
}

export function parseSettingsEdit(value: unknown): SettingsEdit | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const raw = value as Record<string, unknown>;
  if (raw.kind === 'replace') {
    if (!exact(raw, ['kind', 'before', 'after']) || raw.before === undefined || raw.after === undefined) return;
    const before = parseConfig(raw.before);
    const after = parseConfig(raw.after);
    if (before.kind === 'ready' && after.kind === 'ready') return { kind: 'replace', before: before.config, after: after.config };
    return;
  }
  if (raw.kind === 'feature') {
    if (!exact(raw, ['kind', 'feature', 'before', 'after']) ||
      (raw.feature !== 'groupingEnabled' && raw.feature !== 'deduplicationEnabled') ||
      typeof raw.before !== 'boolean' || typeof raw.after !== 'boolean') return;
    return { kind: 'feature', feature: raw.feature, before: raw.before, after: raw.after };
  }
  if (raw.list !== 'groupingRules' && raw.list !== 'duplicateRules') return;
  const list = raw.list;
  switch (raw.kind) {
    case 'insert': {
      if (!exact(raw, ['kind', 'list', 'rule', 'beforeId']) || !(raw.beforeId === null || isRuleId(raw.beforeId))) return;
      const rule = parseRow(list, raw.rule);
      if (rule && rule.id !== raw.beforeId) return { kind: 'insert', list, rule, beforeId: raw.beforeId };
      return;
    }
    case 'delete': {
      if (!exact(raw, ['kind', 'list', 'rule'])) return;
      const rule = parseRow(list, raw.rule);
      return rule && { kind: 'delete', list, rule };
    }
    case 'update': {
      if (!exact(raw, ['kind', 'list', 'before', 'after'])) return;
      const before = parseRow(list, raw.before);
      const after = parseRow(list, raw.after);
      if (before && after && before.id === after.id) return { kind: 'update', list, before, after };
      return;
    }
    case 'swap':
      if (exact(raw, ['kind', 'list', 'first', 'second']) && isRuleId(raw.first) && isRuleId(raw.second) && raw.first !== raw.second) {
        return { kind: 'swap', list, first: raw.first, second: raw.second };
      }
  }
}

export function sameRule(a: SavedRule | undefined, b: SavedRule | undefined): boolean {
  if (!a || !b) return a === b;
  if (a.id !== b.id || a.enabled !== b.enabled) return false;
  if ('group' in a || 'group' in b) return 'group' in a && 'group' in b && a.pattern === b.pattern &&
    a.group === b.group && (a.includeSubpages ?? false) === (b.includeSubpages ?? false);
  return a.match === b.match && a.scope === b.scope && a.action === b.action && a.ignoreFragment === b.ignoreFragment &&
    a.ignoreTrailingSlash === b.ignoreTrailingSlash && a.sortQueryParameters === b.sortQueryParameters &&
    (a.ignoreAllQueryParameters ?? false) === (b.ignoreAllQueryParameters ?? false) &&
    a.ignoreQueryParameters.length === b.ignoreQueryParameters.length &&
    a.ignoreQueryParameters.every((name, index) => name === b.ignoreQueryParameters[index]);
}

export function sameSettings(a: Config, b: Config): boolean {
  return a.schemaVersion === b.schemaVersion && a.enabled === b.enabled && a.groupingEnabled === b.groupingEnabled &&
    a.deduplicationEnabled === b.deduplicationEnabled &&
    (['groupingRules', 'duplicateRules'] as const).every(list =>
      a[list].length === b[list].length && a[list].every((rule, index) => sameRule(rule, b[list][index])));
}

type EditResult = { kind: 'ok'; config: Config } | { kind: 'conflict' | 'invalid' };

// Each operation carries its own precondition. Unrelated rows, feature switches and master pause survive.
export function applySettingsEdit(current: Config, edit: SettingsEdit): EditResult {
  if (edit.kind === 'replace') {
    // Processing belongs to the destination profile and its Pause/Resume control.
    const replacement = { ...edit.after, enabled: current.enabled };
    if (sameSettings(current, replacement)) return { kind: 'ok', config: current };
    if (!sameSettings(current, edit.before)) return { kind: 'conflict' };
    return { kind: 'ok', config: replacement };
  }
  if (edit.kind === 'feature') {
    if (current[edit.feature] === edit.after) return { kind: 'ok', config: current };
    if (current[edit.feature] !== edit.before) return { kind: 'conflict' };
    return { kind: 'ok', config: { ...current, [edit.feature]: edit.after } };
  }
  const rows: SavedRule[] = [...current[edit.list]];
  const find = (id: string) => rows.findIndex(row => row.id === id);
  switch (edit.kind) {
    case 'insert': {
      const existing = rows[find(edit.rule.id)];
      if (existing) return sameRule(existing, edit.rule) ? { kind: 'ok', config: current } : { kind: 'conflict' };
      const index = edit.beforeId === null ? rows.length : find(edit.beforeId);
      if (index < 0) return { kind: 'conflict' };
      rows.splice(index, 0, edit.rule);
      break;
    }
    case 'update': {
      const index = find(edit.before.id);
      if (sameRule(rows[index], edit.after)) return { kind: 'ok', config: current };
      if (!sameRule(rows[index], edit.before)) return { kind: 'conflict' };
      rows[index] = edit.after;
      break;
    }
    case 'delete': {
      const index = find(edit.rule.id);
      if (index < 0) return { kind: 'ok', config: current };
      if (!sameRule(rows[index], edit.rule)) return { kind: 'conflict' };
      rows.splice(index, 1);
      break;
    }
    case 'swap': {
      const first = find(edit.first);
      const second = find(edit.second);
      if (first >= 0 && second >= 0 && first === second + 1) return { kind: 'ok', config: current };
      if (first < 0 || second !== first + 1) return { kind: 'conflict' };
      [rows[first], rows[second]] = [rows[second]!, rows[first]!];
      break;
    }
  }
  const result = parseConfig({ ...current, [edit.list]: rows });
  return result.kind === 'ready' ? { kind: 'ok', config: result.config } : { kind: 'invalid' };
}
