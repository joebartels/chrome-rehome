import { compileDuplicateRules, type DuplicateRule } from '../rules/duplicates';
import { compileGroupingRules, type GroupingRule } from '../rules/grouping';

export type ConfigGroupingRule = GroupingRule & Readonly<{ id: string; enabled: boolean }>;
export type ConfigDuplicateRule = DuplicateRule & Readonly<{ id: string; enabled: boolean }>;
export type Config = Readonly<{
  schemaVersion: 5;
  enabled: boolean;
  groupingEnabled: boolean;
  deduplicationEnabled: boolean;
  groupingRules: readonly ConfigGroupingRule[];
  duplicateRules: readonly ConfigDuplicateRule[];
}>;

export type ConfigState =
  | { kind: 'ready'; config: Config }
  | { kind: 'unavailable'; reason: 'invalid' | 'future-version' | 'storage'; message: string };

function invalid(message = 'Stored configuration is invalid.'): ConfigState {
  return { kind: 'unavailable', reason: 'invalid', message };
}

function ready(enabled: boolean, groupingRules: readonly GroupingRule[], duplicateRules: readonly DuplicateRule[] = [],
  groupingEnabled = true, deduplicationEnabled = true): ConfigState {
  // Older formats had ordered rows without IDs. Their in-memory identities must be
  // identical across reads and editor instances until the first canonical write.
  return { kind: 'ready', config: Object.freeze({ schemaVersion: 5, enabled, groupingEnabled, deduplicationEnabled,
    groupingRules: Object.freeze(groupingRules.map((rule, i) => Object.freeze({ ...rule, id: rule.id ?? `group-${i + 1}`, enabled: rule.enabled ?? true }))),
    duplicateRules: Object.freeze(duplicateRules.map((rule, i) => Object.freeze({ ...rule, id: rule.id ?? `policy-${i + 1}`, enabled: rule.enabled ?? true }))) }) };
}

export function isRuleId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

function hasRowIdentities(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const ids = new Set<string>();
  for (const row of value) {
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, 'id') || !isRuleId(row.id) || ids.has(row.id) ||
      !Object.hasOwn(row, 'enabled') || typeof row.enabled !== 'boolean') return false;
    ids.add(row.id);
  }
  return true;
}

function parseCurrent(raw: Record<string, unknown>): ConfigState {
  const keys = ['schemaVersion', 'enabled', 'groupingEnabled', 'deduplicationEnabled', 'groupingRules', 'duplicateRules'];
  if (Reflect.ownKeys(raw).length !== keys.length || !keys.every(key => Object.hasOwn(raw, key)) ||
    typeof raw.enabled !== 'boolean' || typeof raw.groupingEnabled !== 'boolean' || typeof raw.deduplicationEnabled !== 'boolean' ||
    !hasRowIdentities(raw.groupingRules) || !hasRowIdentities(raw.duplicateRules)) return invalid();
  const groups = compileGroupingRules(raw.groupingRules);
  if (groups.kind === 'invalid') return invalid(groups.message);
  const policies = compileDuplicateRules(raw.duplicateRules);
  if (policies.kind === 'invalid') return invalid(policies.message);
  return ready(raw.enabled, groups.rules, policies.rules, raw.groupingEnabled, raw.deduplicationEnabled);
}

function parseVersion1(raw: Record<string, unknown>): ConfigState {
  if (
    Reflect.ownKeys(raw).length !== 2 ||
    !Object.hasOwn(raw, 'schemaVersion') ||
    !Object.hasOwn(raw, 'enabled') ||
    typeof raw.enabled !== 'boolean'
  ) return invalid();

  return ready(raw.enabled, Object.freeze([]));
}

function parseRulesVersion(raw: Record<string, unknown>, version: 2 | 3 | 4): ConfigState {
  if (Reflect.ownKeys(raw).length !== (version === 2 ? 3 : 4) || !Object.hasOwn(raw, 'schemaVersion') ||
    !Object.hasOwn(raw, 'enabled') || !Object.hasOwn(raw, 'groupingRules') || (version >= 3 && !Object.hasOwn(raw, 'duplicateRules')) || typeof raw.enabled !== 'boolean') return invalid();
  // Validate the stored shape before translating legacy origin policies.
  const legacyPolicies = version === 2 ? [] : raw.duplicateRules;
  if (!Array.isArray(legacyPolicies)) return invalid();
  for (const [list, keys] of [[raw.groupingRules, ['pattern', 'group']], [legacyPolicies, ['origin', 'ignoreQueryParameters', 'ignoreFragment', 'ignoreTrailingSlash', 'sortQueryParameters']]] as const) {
    if (!Array.isArray(list)) return invalid();
    const required = version === 4 ? [...keys, 'enabled'] : keys;
    if (!list.every((rule: unknown) => rule !== null && typeof rule === 'object' && !Array.isArray(rule) &&
      Reflect.ownKeys(rule).length === required.length && required.every(key => Object.hasOwn(rule, key)) &&
      (version !== 4 || typeof (rule as Record<string, unknown>).enabled === 'boolean'))) return invalid();
  }
  const compiled = compileGroupingRules(raw.groupingRules);
  if (compiled.kind === 'invalid') {
    const location = compiled.ruleIndex === undefined ? '' : ` at rule ${compiled.ruleIndex + 1}`;
    return invalid(`Stored configuration is invalid${location}: ${compiled.message}`);
  }
  const duplicates = compileDuplicateRules(legacyPolicies.map(({ origin, ...rest }) => ({ ...rest, match: origin })));
  if (duplicates.kind === 'invalid') {
    const location = duplicates.ruleIndex === undefined ? '' : ` at duplicate rule ${duplicates.ruleIndex + 1}`;
    return invalid(`Stored configuration is invalid${location}: ${duplicates.message}`);
  }
  return ready(raw.enabled, compiled.rules, duplicates.rules);
}

// Migrations are in memory only; the repository writes only on explicit save.
export function parseConfig(raw: unknown): ConfigState {
  if (raw === undefined) {
    return ready(false, Object.freeze([]));
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return invalid();

  const value = raw as Record<string, unknown>;
  const version = value.schemaVersion;
  if (typeof version !== 'number' || !Number.isSafeInteger(version)) return invalid();
  if (version > 5) {
    return { kind: 'unavailable', reason: 'future-version', message: 'Stored configuration requires a newer extension version.' };
  }
  switch (version) {
    case 1: return parseVersion1(value);
    case 2: return parseRulesVersion(value, 2);
    case 3: return parseRulesVersion(value, 3);
    case 4: return parseRulesVersion(value, 4);
    case 5: return parseCurrent(value);
    default: return invalid();
  }
}
