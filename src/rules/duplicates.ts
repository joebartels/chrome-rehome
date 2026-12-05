import { compileUrlPattern } from './url-pattern';

export type DuplicateScope = 'origin' | 'host' | 'url' | 'pattern';
export type DuplicateAction = 'allow' | 'deduplicate';

export type DuplicateRule = Readonly<{
  id?: string;
  enabled?: boolean;
  scope?: DuplicateScope;
  action?: DuplicateAction;
  match: string;
  ignoreQueryParameters: readonly string[];
  ignoreAllQueryParameters?: boolean;
  ignoreFragment: boolean;
  ignoreTrailingSlash: boolean;
  sortQueryParameters: boolean;
}>;

export type DuplicateCandidate = Readonly<{ url: string; incognito: boolean }>;

export type DuplicateComparison =
  | { kind: 'invalid' | 'allowed' }
  | { kind: 'equivalent' | 'distinct'; explanation: string };

type Compilation =
  | { kind: 'ready'; rules: readonly DuplicateRule[];
      match(candidate: DuplicateCandidate): DuplicateRule | undefined;
      allowsDuplicates(candidate: DuplicateCandidate): boolean;
      identify(candidate: DuplicateCandidate): string | undefined;
      compare(left: DuplicateCandidate, right: DuplicateCandidate): DuplicateComparison;
      equivalent(left: DuplicateCandidate, right: DuplicateCandidate): boolean }
  | { kind: 'invalid'; message: string; ruleIndex?: number; field?: 'match' | 'ignoreQueryParameters' };

function validText(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum &&
    value.trim() === value && !/\p{Cc}/u.test(value);
}

function parseCandidate(value: unknown): URL | undefined {
  if (typeof value !== 'string' || value.trim() !== value || /[\\\p{Cc}]/u.test(value) ||
    !/^https?:\/\/[^/]/i.test(value)) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return url;
  } catch { /* Malformed candidates have no identity. */ }
  return undefined;
}

// Native parsing supplies decoded names. Keep raw tokens separately because
// URLSearchParams serialization changes escapes, spaces and invalid UTF-8 bytes.
function normalizeQuery(url: URL, rule: DuplicateRule): void {
  if (rule.ignoreAllQueryParameters) {
    url.search = '';
    return;
  }
  if (!url.search || (!rule.ignoreQueryParameters.length && !rule.sortQueryParameters)) return;
  const names = [...url.searchParams.keys()];
  let nameIndex = 0;
  const retained = url.search.slice(1).split('&').flatMap<{ raw: string; name: string | undefined }>((raw) => {
    if (!raw) return [{ raw, name: undefined }];
    const name = names[nameIndex++]!;
    return rule.ignoreQueryParameters.includes(name) ? [] : [{ raw, name }];
  });
  if (rule.sortQueryParameters) {
    const order = new URLSearchParams();
    retained.forEach(({ name }, index) => { if (name !== undefined) order.append(name, String(index)); });
    order.sort(); // Native stable UTF-16 name ordering; equal-name values stay in order.
    const sorted = [...order.values()].map((index) => retained[Number(index)]!);
    let sortedIndex = 0;
    // Empty fields have no decoded name; preserve their retained positions.
    for (let index = 0; index < retained.length; index++) {
      if (retained[index]!.name !== undefined) retained[index] = sorted[sortedIndex++]!;
    }
  }
  // A retained empty field still owns a query marker. Removing every token does not.
  url.search = retained.length ? '?' + retained.map(({ raw }) => raw).join('&') : '';
}

function normalizeUrl(url: URL, rule: DuplicateRule | undefined): void {
  if (!rule) return;
  if (rule.ignoreFragment) url.hash = '';
  if (rule.ignoreTrailingSlash) url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  normalizeQuery(url, rule);
}

// The URL accessors return '' for both a missing and an empty ? or #. Keep markers
// significant here just as the runtime does when comparing serialized addresses.
function searchPart(url: URL): string {
  const withoutFragment = url.href.split('#', 1)[0]!;
  const start = withoutFragment.indexOf('?');
  return start < 0 ? '' : withoutFragment.slice(start);
}
function fragmentPart(url: URL): string {
  const start = url.href.indexOf('#');
  return start < 0 ? '' : url.href.slice(start);
}

type Target = { key: string; matches: (url: URL) => boolean };

export function compileDuplicateTarget(scope: DuplicateScope, text: string): Target | undefined {
  if (scope === 'pattern') {
    const patterns = compileUrlPattern(text);
    return { key: text, matches: url => patterns.some(pattern => pattern.test(url.href)) };
  }
  if (scope === 'host') {
    if (!/^(?:\[[0-9a-f:.]+\]|[^\s\\/:@?#*%]+)$/i.test(text)) return;
    const host = parseCandidate('https://' + text)?.hostname;
    return host ? { key: host, matches: url => url.hostname === host } : undefined;
  }
  const target = parseCandidate(text);
  if (!target || /\*|%2a/i.test(target.hostname) || /^https?:\/\/[^/?#]*@/i.test(text)) return;
  if (scope === 'url') {
    return { key: target.href, matches: url => url.href === target.href };
  }
  if (!/^https?:\/\/[^/?#]+\/?$/i.test(text)) return;
  return { key: target.origin, matches: url => url.origin === target.origin };
}

type Entry = { rule: DuplicateRule; index: number; target: Target };

export function compileDuplicateRules(raw: unknown): Compilation {
  if (!Array.isArray(raw) || raw.length > 100) {
    return { kind: 'invalid', message: 'Duplicate rules must be an array of at most 100 rules.' };
  }
  const exemptions: Entry[] = [];
  const comparisons: Entry[] = [];
  const targets = new Set<string>();
  const rules: DuplicateRule[] = [];
  const keys = ['match', 'ignoreQueryParameters', 'ignoreFragment', 'ignoreTrailingSlash', 'sortQueryParameters'];
  for (let ruleIndex = 0; ruleIndex < raw.length; ruleIndex++) {
    const value: unknown = raw[ruleIndex];
    const invalid = (message: string, field?: 'match' | 'ignoreQueryParameters'): Compilation =>
      ({ kind: 'invalid', ruleIndex, message, ...(field ? { field } : {}) });
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalid('Expected a duplicate policy.');
    const fields = value as Record<string, unknown>;
    const optional = ['id', 'enabled', 'scope', 'action', 'ignoreAllQueryParameters'];
    if (optional.some(key => key in fields && !Object.hasOwn(fields, key)) ||
      !keys.every(key => Object.hasOwn(fields, key)) || !Reflect.ownKeys(fields).every(key =>
      typeof key === 'string' && (keys.includes(key) || optional.includes(key)))) return invalid('Unexpected duplicate policy fields.');
    const { id, match, ignoreAllQueryParameters, ignoreQueryParameters, ignoreFragment, ignoreTrailingSlash, sortQueryParameters, enabled, scope, action } = fields;
    if (Object.hasOwn(fields, 'id') && !validText(id, 128)) return invalid('Invalid rule ID.');
    if (Object.hasOwn(fields, 'enabled') && typeof enabled !== 'boolean') return invalid('Enabled must be boolean.');
    if (Object.hasOwn(fields, 'scope') && scope !== 'origin' && scope !== 'host' && scope !== 'url' && scope !== 'pattern') {
      return invalid('Choose a host, URL, origin, or URL pattern.', 'match');
    }
    if (Object.hasOwn(fields, 'action') && action !== 'allow' && action !== 'deduplicate') {
      return invalid('Choose Allow duplicates or De-duplicate.');
    }
    if (match === '') return invalid('Enter a site or URL pattern.', 'match');
    if (!validText(match, 2048)) return invalid('Enter a match of 1–2048 characters without controls or surrounding whitespace.', 'match');
    const targetScope = (scope ?? 'origin') as DuplicateScope;
    let target: Target | undefined;
    try {
      target = compileDuplicateTarget(targetScope, match);
    } catch (error) {
      return invalid(error instanceof Error ? error.message : 'Invalid URL pattern.', 'match');
    }
    if (!target) return invalid(`Invalid ${targetScope} for this policy.`, 'match');
    const key = JSON.stringify([targetScope, target.key]);
    if (targets.has(key)) return invalid('Duplicate policy target.', 'match');
    targets.add(key);
    if (!Array.isArray(ignoreQueryParameters) || ignoreQueryParameters.length > 100 ||
      ![...ignoreQueryParameters].every((name: unknown) => validText(name, 256)) ||
      new Set(ignoreQueryParameters).size !== ignoreQueryParameters.length) {
      return invalid('Ignored query names must be at most 100 distinct names of 1–256 characters, without surrounding whitespace or controls.', 'ignoreQueryParameters');
    }
    if ((Object.hasOwn(fields, 'ignoreAllQueryParameters') && typeof ignoreAllQueryParameters !== 'boolean') ||
      typeof ignoreFragment !== 'boolean' || typeof ignoreTrailingSlash !== 'boolean' || typeof sortQueryParameters !== 'boolean') {
      return invalid('Duplicate normalization flags must be boolean.');
    }
    const rule = Object.freeze({ match, ignoreQueryParameters: Object.freeze([...ignoreQueryParameters] as string[]),
      ignoreFragment, ignoreTrailingSlash, sortQueryParameters,
      ...(typeof ignoreAllQueryParameters === 'boolean' ? { ignoreAllQueryParameters } : {}),
      ...(typeof id === 'string' ? { id } : {}),
      ...(enabled === undefined ? {} : { enabled: enabled as boolean }),
      ...(scope === undefined ? {} : { scope: targetScope }),
      ...(action === undefined ? {} : { action: action as DuplicateAction }),
    });
    rules.push(rule);
    if (rule.enabled !== false) {
      const entries = rule.action === 'allow' ? exemptions : comparisons;
      entries.push({ rule, target, index: ruleIndex });
    }
  }
  function policyFor(url: URL): Entry | undefined {
    return exemptions.find(entry => entry.target.matches(url)) ?? comparisons.find(entry => entry.target.matches(url));
  }
  function identify(candidate: DuplicateCandidate): string | undefined {
    if (!candidate || typeof candidate.incognito !== 'boolean') return undefined;
    const url = parseCandidate(candidate.url);
    if (!url) return undefined;
    const entry = policyFor(url);
    const rule = entry?.rule;
    if (rule?.action === 'allow') return undefined;
    normalizeUrl(url, rule);
    // Normalization must never erase the boundary between different policies.
    return JSON.stringify(['chromerehome:duplicate:v2', candidate.incognito, entry?.index ?? null, url.href]);
  }
  function match(candidate: DuplicateCandidate): DuplicateRule | undefined {
    if (!candidate || typeof candidate.incognito !== 'boolean') return undefined;
    const url = parseCandidate(candidate.url);
    return url ? policyFor(url)?.rule : undefined;
  }
  function compare(left: DuplicateCandidate, right: DuplicateCandidate): DuplicateComparison {
    const a = parseCandidate(left?.url);
    const b = parseCandidate(right?.url);
    if (!a || !b || typeof left.incognito !== 'boolean' || typeof right.incognito !== 'boolean') return { kind: 'invalid' };
    const entry = policyFor(a);
    const other = policyFor(b);
    if (entry?.rule.action === 'allow' || other?.rule.action === 'allow') return { kind: 'allowed' };
    if (left.incognito !== right.incognito) return { kind: 'distinct', explanation: 'The tabs are in different browsing contexts.' };
    if (a.origin !== b.origin) return { kind: 'distinct', explanation: 'The URLs have different origins (scheme, host, or port).' };
    if (entry !== other) return { kind: 'distinct', explanation: 'The URLs use different comparison policies.' };
    if (a.href === b.href) return { kind: 'equivalent', explanation: left.url === right.url
      ? 'The URLs match exactly.' : 'Both addresses resolve to the same URL.' };

    const differences: string[] = [];
    if (a.pathname !== b.pathname) differences.push('trailing slashes');
    if (searchPart(a) !== searchPart(b)) differences.push('query parameters');
    if (fragmentPart(a) !== fragmentPart(b)) differences.push('fragments');
    normalizeUrl(a, entry?.rule);
    normalizeUrl(b, entry?.rule);
    if (a.pathname !== b.pathname) return { kind: 'distinct', explanation: 'The paths differ.' };
    if (searchPart(a) !== searchPart(b)) return { kind: 'distinct', explanation: 'The query strings differ after comparison.' };
    if (fragmentPart(a) !== fragmentPart(b)) return { kind: 'distinct', explanation: 'The fragments differ.' };
    return { kind: 'equivalent', explanation: 'The policy ignores the differences in ' + new Intl.ListFormat('en').format(differences) + '.' };
  }
  return {
    kind: 'ready', rules: Object.freeze(rules), identify, match, compare,
    allowsDuplicates: candidate => match(candidate)?.action === 'allow',
    equivalent(left, right) {
      const key = identify(left);
      return key !== undefined && key === identify(right);
    },
  };
}
