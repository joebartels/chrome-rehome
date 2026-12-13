import { compileUrlPattern } from './url-pattern';

export type GroupingRule = Readonly<{ id?: string; pattern: string; group: string; enabled?: boolean; includeSubpages?: boolean }>;

type Compilation =
  | { kind: 'ready'; rules: readonly GroupingRule[]; match(url: string): GroupingRule | undefined }
  | { kind: 'invalid'; message: string; ruleIndex?: number; field?: 'pattern' | 'group' };

function validText(value: string, maximum: number): boolean {
  return value.length > 0 && value.length <= maximum && value.trim() === value && !/\p{Cc}/u.test(value);
}

export function groupNameError(value: string): string | undefined {
  if (value === '') return 'Enter a group name.';
  if (!validText(value, 80)) return 'Use 1–80 characters without outer spaces or control characters.';
}

// Shared by matching and preview so unsupported input is distinct from no match.
export function parseGroupingCandidate(candidate: string): URL | undefined {
  if (candidate.trim() !== candidate || /[\\\p{Cc}]/u.test(candidate) || !/^https?:\/\/[^/]/i.test(candidate)) return undefined;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

export function compileGroupingRules(raw: unknown): Compilation {
  if (!Array.isArray(raw) || raw.length > 100) {
    return { kind: 'invalid', message: 'Grouping rules must be an array of at most 100 rules.' };
  }
  const entries: { rule: GroupingRule; patterns: URLPattern[] }[] = [];
  for (let ruleIndex = 0; ruleIndex < raw.length; ruleIndex++) {
    const value: unknown = raw[ruleIndex];
    if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      !Object.hasOwn(value, 'pattern') || !Object.hasOwn(value, 'group') ||
      Reflect.ownKeys(value).some(key => !['pattern', 'group', 'id', 'enabled', 'includeSubpages'].includes(String(key))) ||
      (Object.hasOwn(value, 'enabled') && typeof (value as Record<string, unknown>).enabled !== 'boolean')) {
      return { kind: 'invalid', ruleIndex, message: 'A grouping rule requires a pattern and group, with an optional ID and enabled flag.' };
    }
    const { id, pattern, group, enabled } = value as Record<string, unknown>;
    const includeSubpages = Object.hasOwn(value, 'includeSubpages') && (value as Record<string, unknown>).includeSubpages;
    if (typeof includeSubpages !== 'boolean') {
      return { kind: 'invalid', ruleIndex, field: 'pattern', message: 'Include subpages must be a boolean.' };
    }
    if (Object.hasOwn(value, 'id') && (typeof id !== 'string' || !validText(id, 128))) {
      return { kind: 'invalid', ruleIndex, message: 'Invalid rule ID.' };
    }
    if (typeof pattern !== 'string') return { kind: 'invalid', ruleIndex, field: 'pattern', message: 'Pattern must be text.' };
    try {
      const patterns = compileUrlPattern(pattern, includeSubpages);
      if (typeof group !== 'string') return { kind: 'invalid', ruleIndex, field: 'group', message: 'Group name must be text.' };
      const error = groupNameError(group);
      if (error) return { kind: 'invalid', ruleIndex, field: 'group', message: error };
      entries.push({ rule: Object.freeze({ pattern, group,
        ...(Object.hasOwn(value, 'id') ? { id: id as string } : {}),
        ...(Object.hasOwn(value, 'enabled') ? { enabled: enabled as boolean } : {}),
        ...(includeSubpages ? { includeSubpages } : {}),
      }), patterns });
    } catch (error) {
      return { kind: 'invalid', ruleIndex, field: 'pattern', message: error instanceof Error ? error.message : 'Invalid URL pattern.' };
    }
  }
  const rules = Object.freeze(entries.map(({ rule }) => rule));
  return {
    kind: 'ready', rules,
    match(candidate: string): GroupingRule | undefined {
      const url = parseGroupingCandidate(candidate);
      return url ? entries.find(({ rule, patterns }) => rule.enabled !== false && patterns.some((pattern) => pattern.test(url.href)))?.rule : undefined;
    },
  };
}
