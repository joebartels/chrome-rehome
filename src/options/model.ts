import { withDefaultHttps } from './address-input';
import { subpageDirectory } from '../rules/url-pattern';
import { policyTargetText } from './policy-target';
import { parseConfig, type Config } from '../config/schema';
import { compileGroupingRules, groupNameError, parseGroupingCandidate } from '../rules/grouping';
import { compileDuplicateRules, type DuplicateScope, type DuplicateAction } from '../rules/duplicates';

export type EditorDraft = {
  enabled: boolean;
  groupingEnabled: boolean;
  deduplicationEnabled: boolean;
  groupingRules: { id: string; enabled: boolean; pattern: string; group: string; includeSubpages?: boolean }[];
  duplicateRules: { id: string; scope?: DuplicateScope; action?: DuplicateAction; enabled: boolean; match: string; ignoredQueryNames: string;
    ignoreAllQueryParameters?: boolean; ignoreFragment: boolean; ignoreTrailingSlash: boolean; sortQueryParameters: boolean }[];
};

export type DraftError = Readonly<{
  list: 'groupingRules' | 'duplicateRules'; ruleIndex?: number; field?: 'pattern' | 'group' | 'match' | 'ignoreQueryParameters'; message: string;
}>;
export type DraftValidation =
  | { kind: 'ready'; config: Config }
  | { kind: 'invalid'; errors: readonly DraftError[] };
export type GroupingPreview =
  | { kind: 'empty' | 'invalid' | 'unmatched' | 'disabled' }
  | { kind: 'matched'; ruleIndex: number; group: string };
export type DuplicatePreview =
  | { kind: 'empty' | 'invalid' | 'conservative' | 'disabled' }
  | { kind: 'policy' | 'allowed'; ruleIndex: number; match: string };
export type ComparisonPreview = { kind: 'incomplete' | 'invalid' | 'equivalent' | 'distinct' | 'allowed' | 'disabled'; explanation?: string };
export type PreviewResult =
  | { kind: 'invalid'; errors: readonly DraftError[] }
  | { kind: 'ready'; grouping: GroupingPreview; duplicate: { left: DuplicatePreview; right: DuplicatePreview };
      comparison: ComparisonPreview };

export function createDraft(config: Config): EditorDraft {
  return {
    enabled: config.enabled,
    groupingEnabled: config.groupingEnabled,
    deduplicationEnabled: config.deduplicationEnabled,
    groupingRules: config.groupingRules.map(rule => ({ ...rule })),
    duplicateRules: config.duplicateRules.map(({ ignoreQueryParameters, ...rule }) => ({
      ...rule, ignoredQueryNames: ignoreQueryParameters.join('\n'),
    })),
  };
}

export function validateDraft(draft: EditorDraft): DraftValidation {
  const groupingRules = draft.groupingRules.map(({ includeSubpages, ...rule }) =>
    includeSubpages && subpageDirectory(rule.pattern) ? { ...rule, includeSubpages } : rule);
  const duplicateRules = draft.duplicateRules.map(({ ignoredQueryNames, ...rule }) => ({
    ...rule, ignoreQueryParameters: ignoredQueryNames === '' ? [] : ignoredQueryNames.split(/\r\n|\r|\n/),
  }));
  const state = parseConfig({ schemaVersion: 5, enabled: draft.enabled, groupingEnabled: draft.groupingEnabled, deduplicationEnabled: draft.deduplicationEnabled, groupingRules, duplicateRules });
  if (state.kind === 'ready') return { kind: 'ready', config: state.config };

  // Only expand invalid input into per-field feedback. The canonical parser has
  // already validated every row on the normal editing and preview paths.
  const errors: DraftError[] = [];
  for (const [list, rules, compile] of [
    ['groupingRules', groupingRules, compileGroupingRules],
    ['duplicateRules', duplicateRules, compileDuplicateRules],
  ] as const) {
    rules.forEach((rule, ruleIndex) => {
      const result = compile([rule]);
      if (result.kind !== 'invalid') return;
      errors.push({ list, ruleIndex, message: result.message, ...(result.field ? { field: result.field } : {}) });
      if (result.field === 'pattern' && 'group' in rule) {
        const message = groupNameError(rule.group);
        if (message) errors.push({ list, ruleIndex, field: 'group', message });
      }
    });
    const result = compile(rules);
    if (result.kind === 'invalid' && !errors.some(error => error.list === list && error.ruleIndex === result.ruleIndex)) {
      errors.push({ list, message: result.message, ...(result.field ? { field: result.field } : {}),
        ...(result.ruleIndex !== undefined ? { ruleIndex: result.ruleIndex } : {}) });
    }
  }
  if (errors.length) return { kind: 'invalid', errors };
  return { kind: 'invalid', errors: [{ list: 'groupingRules', message: state.message }] };
}

export function previewDraft(draft: EditorDraft, address: string, compareAddress: string): PreviewResult {
  const url = withDefaultHttps(address);
  const compareUrl = withDefaultHttps(compareAddress);
  const validation = validateDraft(draft);
  if (validation.kind === 'invalid') return validation;
  const grouping = compileGroupingRules(validation.config.groupingRules);
  const duplicates = compileDuplicateRules(validation.config.duplicateRules);
  if (grouping.kind !== 'ready' || duplicates.kind !== 'ready') {
    throw new Error('Validated draft did not compile.');
  }
  const matchedGroup = grouping.match(url);
  const groupResult: GroupingPreview = !draft.groupingEnabled ? { kind: 'disabled' } : url === '' ? { kind: 'empty' }
    : matchedGroup ? { kind: 'matched', ruleIndex: grouping.rules.indexOf(matchedGroup), group: matchedGroup.group }
    : parseGroupingCandidate(url) ? { kind: 'unmatched' } : { kind: 'invalid' };
  function duplicateResult(value: string): DuplicatePreview {
    if (!draft.deduplicationEnabled) return { kind: 'disabled' };
    if (value === '') return { kind: 'empty' };
    const candidate = { url: value, incognito: false };
    if (duplicates.kind !== 'ready') return { kind: 'invalid' };
    const rule = duplicates.match(candidate);
    if (rule?.action === 'allow') return { kind: 'allowed', ruleIndex: duplicates.rules.indexOf(rule), match: policyTargetText(rule) };
    if (duplicates.identify(candidate) === undefined) return { kind: 'invalid' };
    return rule ? { kind: 'policy', ruleIndex: duplicates.rules.indexOf(rule), match: policyTargetText(rule) } : { kind: 'conservative' };
  }
  const left = duplicateResult(url);
  const right = duplicateResult(compareUrl);
  const comparison: ComparisonPreview = !draft.deduplicationEnabled ? { kind: 'disabled' }
    : left.kind === 'empty' || right.kind === 'empty' ? { kind: 'incomplete' }
    : left.kind === 'invalid' || right.kind === 'invalid' ? { kind: 'invalid' }
    : left.kind === 'allowed' || right.kind === 'allowed' ? { kind: 'allowed' }
    : duplicates.compare({ url, incognito: false }, { url: compareUrl, incognito: false });
  return { kind: 'ready', grouping: groupResult, duplicate: { left, right }, comparison };
}
