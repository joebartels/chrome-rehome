import { describe, expect, it } from 'vitest';
import { compileDuplicateRules, type DuplicateCandidate } from '../../src/rules/duplicates';
import { duplicateCases, duplicateCompilationCases, invalidCandidates, policy } from '../fixtures/duplicate-cases';

function compile(raw: unknown = []) {
  const result = compileDuplicateRules(raw);
  if (result.kind !== 'ready') throw new Error(result.message);
  return result;
}
const candidate = (url: string, incognito = false) => ({ url, incognito });

describe('duplicate identity', () => {
  it.each(duplicateCases)('%s', (_name, rules, left, right, expected) => {
    const engine = compile(rules);
    const a = Object.freeze(candidate(left));
    const b = Object.freeze(candidate(right));
    expect(engine.identify(a)).toBeTypeOf('string');
    expect(engine.equivalent(a, b)).toBe(expected);
    expect(engine.equivalent(b, a)).toBe(expected);
    expect(engine.compare(a,b).kind).toBe(expected ? 'equivalent' : 'distinct');
    expect(a.url).toBe(left);
  });
  it('requires explicit browsing context and separates normal from incognito', () => {
    const engine = compile();
    const url = 'https://example.test/a';
    expect(engine.identify(candidate(url))).not.toBe(engine.identify(candidate(url, true)));
    expect(engine.equivalent(candidate(url), candidate(url, true))).toBe(false);
    for (const raw of [null, undefined, {}, {url}, {url, incognito: 'false'}, {url: 3, incognito: false}]) {
      const invalid = raw as DuplicateCandidate;
      expect(engine.identify(invalid)).toBeUndefined();
      expect(engine.equivalent(invalid, invalid)).toBe(false);
    }
  });
  it.each(invalidCandidates)('rejects unsupported/malformed candidate %j without matching itself', (url) => {
    const engine = compile();
    expect(engine.identify(candidate(url))).toBeUndefined();
    expect(engine.equivalent(candidate(url), candidate(url))).toBe(false);
  });
  it('copies and freezes rules and never changes behavior when input changes', () => {
    const raw = [{...policy, ignoreQueryParameters: ['utm_source']}];
    const engine = compile(raw);
    raw[0]!.ignoreQueryParameters[0] = 'id';
    raw[0]!.match = 'https://other.test';
    raw.push({...policy, ignoreQueryParameters: []});
    expect(engine.rules).toEqual([policy]);
    expect(Object.isFrozen(engine.rules)).toBe(true);
    expect(Object.isFrozen(engine.rules[0])).toBe(true);
    expect(Object.isFrozen(engine.rules[0]!.ignoreQueryParameters)).toBe(true);
    expect(engine.equivalent(candidate('https://example.test/a?utm_source=x'), candidate('https://example.test/a'))).toBe(true);
  });
  it('preserves entered origin text and uses canonical origins for policy lookup', () => {
    const rule = {...policy, match: 'HTTPS://EXAMPLE.test:443/'};
    const engine = compile([rule]);
    expect(engine.rules).toEqual([rule]);
    expect(engine.equivalent(candidate('https://example.test/a?utm_source=x'), candidate('https://example.test/a'))).toBe(true);
  });
});

describe('duplicate rule compilation', () => {
  it.each(duplicateCompilationCases)('shares native compilation behavior: %s', (_name, rules, kind, ruleIndex) => {
    const result = compileDuplicateRules(rules);
    expect(result.kind).toBe(kind);
    if (result.kind === 'ready') {
      expect(result.rules).toEqual(rules);
    } else {
      expect(result.ruleIndex).toBe(ruleIndex);
      expect(result.message.length).toBeGreaterThan(0);
      expect(result).not.toHaveProperty('identify');
      expect(result).not.toHaveProperty('equivalent');
    }
  });
  it.each([null, {}, 'rules', Array.from({length: 101}, () => policy)])('rejects invalid rule collections', (raw) => {
    expect(compileDuplicateRules(raw)).toMatchObject({kind:'invalid', message: expect.any(String)});
  });
  it.each([
    null, [], {}, {...policy, extra: true}, {...policy, match: 3},
    ...['', ' https://example.test', 'https://example.test ', 'https://exam\nple.test', 'https://example.test/a', 'https://example.test/?', 'https://example.test/#', 'https://u@example.test', 'https://*.example.test', 'https://%2A.example.test', 'https:example.test', 'https:///example.test', 'https://example.test/../', 'ftp://example.test', 'https://example.test\\', 'https://'+'x'.repeat(2048)].map(match => ({...policy, match})),
    ...[undefined, 0, 'false'].flatMap(value => ['ignoreFragment','ignoreTrailingSlash','sortQueryParameters','ignoreAllQueryParameters'].map(key => ({...policy,[key]:value}))),
    ...[null, 'x', Array(1), [''], [' x'], ['x '], ['x\n'], [3], ['x'.repeat(257)], ['x','x'], Array.from({length:101},(_,i)=>String(i))].map(ignoreQueryParameters => ({...policy,ignoreQueryParameters})),
  ])('atomically rejects indexed invalid rule %j', (raw) => {
    const result = compileDuplicateRules([{...policy,match:'https://valid.test'}, raw]);
    expect(result).toMatchObject({kind:'invalid', ruleIndex:1, message:expect.any(String)});
    expect(result).not.toHaveProperty('identify');
  });
  it('rejects duplicate canonical origins', () => {
    expect(compileDuplicateRules([policy,{...policy,match:'HTTPS://EXAMPLE.test:443/'}])).toMatchObject({kind:'invalid',ruleIndex:1});
  });
  it('accepts boundary lengths, counts and distinct case-sensitive ignore names', () => {
    const origin = 'https://'+('x'.repeat(63)+'.').repeat(31)+'x'.repeat(56);
    expect(origin.length).toBe(2048);
    expect(compileDuplicateRules([{...policy,match:origin,ignoreQueryParameters:['x'.repeat(256)]}]).kind).toBe('ready');
    expect(compileDuplicateRules(Array.from({length:100},(_,i)=>({...policy,match:'https://example'+i+'.test',ignoreQueryParameters:Array.from({length:100},(_,j)=>String(j))}))).kind).toBe('ready');
    expect(compileDuplicateRules([{...policy,ignoreQueryParameters:['x','X']}]).kind).toBe('ready');
  });
});


it('reports the active compiled policy and disabling restores conservative identity', () => {
  const active = compile([{ ...policy, enabled: true }]);
  expect(active.match(candidate('https://example.test/a'))).toBe(active.rules[0]);
  const disabled = compile([{ ...policy, enabled: false }]);
  expect(disabled.rules).toEqual([{ ...policy, enabled: false }]);
  expect(disabled.match(candidate('https://example.test/a'))).toBeUndefined();
  expect(disabled.equivalent(candidate('https://example.test/a?utm_source=x'), candidate('https://example.test/a'))).toBe(false);
  expect(active.equivalent(candidate('https://example.test/a?utm_source=x'), candidate('https://example.test/a'))).toBe(true);
  expect(compileDuplicateRules([{ ...policy, enabled: false, match: 'invalid' }])).toMatchObject({ kind: 'invalid' });
  expect(compileDuplicateRules([{ ...policy, enabled: false }, { ...policy, enabled: true, match: 'HTTPS://EXAMPLE.test:443/' }])).toMatchObject({ kind: 'invalid', ruleIndex: 1 });
});
it('duplicate policy match rejects the same malformed URLs and contexts as identity', () => {
  const engine = compile([{ ...policy, enabled: true }]);
  for (const invalid of [{ url: 'https://example.test/', incognito: 'false' }, ...invalidCandidates.map(url => candidate(url))]) {
    expect(engine.match(invalid as DuplicateCandidate)).toBeUndefined();
  }
});
it.each([undefined, 'false', 0])('rejects explicit nonboolean duplicate enabled %j', enabled => {
  expect(compileDuplicateRules([{ ...policy, enabled }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
});

describe('scoped duplicate policies', () => {
  const page = candidate('https://example.test/drafts/1?utm_source=a#notes');
  const broad = { ...policy, scope: 'host', match: 'example.test', action: 'deduplicate' };
  const exemption = { ...policy, scope: 'pattern', match: '*://example.test/drafts/*', action: 'allow' };

  it('gives allowed duplicates precedence regardless of position and never gives them a duplicate identity', () => {
    for (const rules of [[broad, exemption], [exemption, broad]]) {
      const engine = compile(rules);
      expect(engine.match(page)?.action).toBe('allow');
      expect(engine.identify(page)).toBeUndefined();
      expect(engine.equivalent(page, page)).toBe(false);
      const other = candidate('https://example.test/articles/1');
      expect(engine.match(other)?.action).toBe('deduplicate');
      expect(engine.equivalent(other, other)).toBe(true);
    }
    expect(compile([broad, { ...exemption, enabled: false }]).match(page)?.action).toBe('deduplicate');
  });

  it('selects the first matching comparison without combining its options with later policies', () => {
    const stripFragment = { ...exemption, action: 'deduplicate', ignoreFragment: true, ignoreQueryParameters: [] };
    const withoutFragment = candidate('https://example.test/drafts/1?utm_source=a');
    const withoutTracking = candidate('https://example.test/drafts/1#notes');
    const hostFirst = compile([broad, stripFragment]);
    const patternFirst = compile([stripFragment, broad]);
    expect(hostFirst.equivalent(page, withoutTracking)).toBe(true);
    expect(hostFirst.equivalent(page, withoutFragment)).toBe(false);
    expect(patternFirst.equivalent(page, withoutTracking)).toBe(false);
    expect(patternFirst.equivalent(page, withoutFragment)).toBe(true);
  });

  it('matches an exact URL including the query and fragment before normalization', () => {
    const engine = compile([{ ...exemption, scope: 'url', match: 'HTTPS://EXAMPLE.TEST:443/drafts/1?utm_source=a#notes' }]);
    expect(engine.match(page)?.action).toBe('allow');
    expect(engine.match(candidate('https://example.test/drafts/1?utm_source=b#notes'))).toBeUndefined();
    expect(engine.match(candidate('https://example.test/drafts/1?utm_source=a'))).toBeUndefined();
  });

  it('matches exact hostnames across ports and schemes without treating different origins as duplicates', () => {
    const engine = compile([{ ...broad, match: 'EXAMPLE.test' }]);
    const other = candidate('http://example.test:8000/drafts/1?utm_source=a#notes');
    expect(engine.match(other)).toBe(engine.rules[0]);
    expect(engine.match(candidate('https://sub.example.test/'))).toBeUndefined();
    expect(engine.equivalent(page, other)).toBe(false);
  });

  it('never normalizes a URL across a policy boundary', () => {
    const left = candidate('https://example.test/x/');
    const right = candidate('https://example.test/x');
    const slashRule = { ...policy, scope: 'pattern', match: 'https://example.test/x/', ignoreTrailingSlash: true };
    for (const rules of [[slashRule], [slashRule, broad]]) {
      const engine = compile(rules);
      expect(engine.equivalent(left, right)).toBe(false);
      expect(engine.equivalent(right, left)).toBe(false);
    }
  });

  it.each([
    {scope:'host', match:'example.test:123'}, {scope:'host', match:'*.example.test'},
    {scope:'host', match:'https://example.test'}, {scope:'url', match:'https://user@example.test/path'},
    {scope:'pattern', match:'https://example.test/*?key=*'}, {scope:undefined}, {action:undefined},
    {scope:'other'}, {action:'other'}, {id:''},
  ])('rejects malformed targets and optional fields %j', fields => {
    expect(compileDuplicateRules([{ ...policy, ...fields }])).toMatchObject({kind:'invalid', ruleIndex:0});
  });

  it('preserves the stable ID for edits and reorder operations', () => {
    expect(compile([{ ...broad, id:'example-policy' }]).match(page)?.id).toBe('example-policy');
  });
});

describe('comparison explanations', () => {
  it.each([
    ['https://example.test/a', 'https://example.test/a', 'exactly'],
    ['https://example.test/a', 'HTTPS://EXAMPLE.TEST:443/a', 'same URL'],
    ['https://example.test/a', 'https://other.test/a', 'origins'],
    ['https://example.test/a', 'https://example.test/b', 'paths'],
    ['https://example.test/a', 'https://example.test/a?', 'query'],
    ['https://example.test/a', 'https://example.test/a#', 'fragments'],
  ])('accounts for the comparison of %s and %s', (left, right, expected) => {
    const result = compile().compare(candidate(left), candidate(right));
    expect(result).toHaveProperty('explanation', expect.stringContaining(expected));
  });

  it('identifies a policy boundary and never exposes either input', () => {
    const left = candidate('https://example.test/private?private_key=secret');
    const right = candidate('https://example.test/private');
    const policyForLeft = { ...policy, scope: 'url', match: left.url, ignoreQueryParameters: ['private_key'] };
    expect(compile([policyForLeft]).compare(left, right)).toEqual({ kind: 'distinct', explanation: 'The URLs use different comparison policies.' });
    expect(compile().compare(left, right)).toEqual({ kind: 'distinct', explanation: 'The query strings differ after comparison.' });
  });

  it('reports allowances and malformed input without a comparison explanation', () => {
    const engine = compile([{...policy, action:'allow'}]);
    const a = candidate('https://example.test/a');
    expect(engine.compare(a, a)).toEqual({kind:'allowed'});
    expect(engine.compare(a, candidate('invalid'))).toEqual({kind:'invalid'});
  });
});
