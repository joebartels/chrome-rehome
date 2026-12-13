import { describe, expect, it } from 'vitest';
import { compileGroupingRules } from '../../src/rules/grouping';
import { groupingCases } from '../fixtures/grouping-cases';

function ready(raw: unknown) {
  const result = compileGroupingRules(raw);
  expect(result.kind).toBe('ready');
  if (result.kind !== 'ready') throw new Error(result.message);
  return result;
}

describe('grouping rules', () => {
  it.each(['project', 'project/'])('includes the page and its descendants for %s when opted in', path => {
    const origin = 'https://example.com:8443';
    const rule = { pattern: origin + '/team/' + path, group: 'Project', includeSubpages: true };
    const compiled = ready([rule, { pattern: origin + '/team/*', group: 'Other' }]);
    for (const suffix of ['', '/', '?sort=new#top', '/issues/42?q=a#b']) {
      expect(compiled.match(origin + '/team/project' + suffix)?.group).toBe('Project');
    }
    for (const suffix of ['-tools', '%2Fissues', '/../other']) {
      expect(compiled.match(origin + '/team/project' + suffix)?.group).toBe('Other');
    }
    expect(compiled.match('https://example.com/team/project/issues')).toBeUndefined();
    expect(compiled.match('http://example.com:8443/team/project/issues')).toBeUndefined();
  });

  it('preserves literal path components when including subpages', () => {
    const rule = { pattern: 'https://example.com/archive/../:name/%2A', group: 'Literal', includeSubpages: true };
    const compiled = ready([rule]);
    expect(compiled.match('https://example.com/:name/%2A/child')?.group).toBe('Literal');
    expect(compiled.match('https://example.com/other/%2A/child')).toBeUndefined();
    expect(compiled.match('https://example.com/:name/another/child')).toBeUndefined();
  });

  it.each([
    { pattern: 'https://example.com/docs', includeSubpages: 'true' },
    { pattern: 'https://example.com/', includeSubpages: true },
    { pattern: 'https://example.com/docs/*', includeSubpages: true },
    { pattern: 'https://*.example.com/docs', includeSubpages: true },
  ])('rejects an invalid subpage setting %j', rule => {
    expect(compileGroupingRules([{ ...rule, group: 'Project' }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
  });

  it.each(groupingCases)('pattern %s against %s matches=%s', (pattern, url, matches) => {
    expect(ready([{ pattern, group: 'BarTab' }]).match(url)?.group).toBe(matches ? 'BarTab' : undefined);
  });

  it('returns the first matching configured rule without sorting or deduplication', () => {
    const compiled = ready([
      { pattern: 'https://example.com/*', group: 'First' },
      { pattern: 'https://example.com/projects/sample/*', group: 'BarTab' },
      { pattern: 'https://example.com/*', group: 'Duplicate' },
    ]);
    expect(compiled.match('https://example.com/projects/sample/issues')).toBe(compiled.rules[0]);
    expect(compiled.rules.map((rule) => rule.group)).toEqual(['First', 'BarTab', 'Duplicate']);
  });

  it('copies and freezes the rule list and each rule', () => {
    const input = [{ pattern: 'https://github.com/*', group: 'BarTab' }];
    const compiled = ready(input);
    input[0]!.group = 'Changed';
    input[0]!.pattern = 'https://elsewhere.com/*';
    input.push({ pattern: 'https://example.com/*', group: 'Added' });
    expect(compiled.rules).toEqual([{ pattern: 'https://github.com/*', group: 'BarTab' }]);
    expect(Object.isFrozen(compiled.rules)).toBe(true);
    expect(Object.isFrozen(compiled.rules[0])).toBe(true);
    expect(compiled.match('https://github.com/a')).toBe(compiled.rules[0]);
    expect(compiled.match('https://elsewhere.com/a')).toBeUndefined();
  });

  it('accepts no rules and never matches', () => {
    expect(ready([]).match('https://example.com/')).toBeUndefined();
  });

  it.each([undefined, null, {}, 'rules', 1, true])('rejects non-array input %j', (raw) => {
    expect(compileGroupingRules(raw)).toMatchObject({ kind: 'invalid', message: expect.any(String) });
  });

  it.each([
    null, [], {}, { pattern: 'https://example.com/' }, { pattern: 2, group: 'Work' },
    { pattern: 'https://example.com/', group: true }, { pattern: 'https://example.com/', group: 'Work', extra: true },
  ])('rejects malformed rules atomically with their index %j', (rule) => {
    const result = compileGroupingRules([{ pattern: 'https://example.com/', group: 'Good' }, rule]);
    expect(result).toMatchObject({ kind: 'invalid', ruleIndex: 1, message: expect.any(String) });
    expect(result).not.toHaveProperty('rules');
    expect(result).not.toHaveProperty('match');
  });

  it.each([
    '', ' https://example.com/', 'https://example.com/ ', 'https://example.com/\n',
    'https://example.com/\u007f', 'https://example.com/\u0085', '/relative', '//example.com/a',
    'file://example.com/a', 'ftp://example.com/a', 'http:/example.com/a', 'https:///a',
    'https://user:password@example.com/a', 'https://@example.com/a', 'https://example.com\\a',
    'https://example.com/a?query', 'https://example.com/a#fragment', 'https://example.com:*/a',
    'https://example.com:/a', 'https://example.com:65536/a', 'https://example.com:abc/a',
    'https://[bad]/a', 'https://exa%mple.com/a',
  ])('rejects invalid pattern %j', (pattern) => {
    expect(compileGroupingRules([{ pattern, group: 'Work' }])).toMatchObject({
      kind: 'invalid', ruleIndex: 0, message: expect.any(String),
    });
  });

  it('explains that query and fragment pattern syntax is unsupported', () => {
    for (const pattern of ['https://example.com/?x', 'https://example.com/#x']) {
      expect(compileGroupingRules([{ pattern, group: 'Work' }])).toMatchObject({
        kind: 'invalid', message: expect.stringMatching(/query|fragment/i),
      });
    }
  });

  it.each(['', ' Work', 'Work ', 'Work\n', 'Work\u0000', 'Work\u0085', 'x'.repeat(81)])('rejects invalid group titles %j', (group) => {
    expect(compileGroupingRules([{ pattern: 'https://example.com/', group }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
  });

  it('enforces rule count, pattern length and group length boundaries', () => {
    const pattern = `https://example.com/${'x'.repeat(2028)}`;
    expect(pattern).toHaveLength(2048);
    const rule = { pattern, group: 'x'.repeat(80) };
    expect(ready(Array.from({ length: 100 }, () => rule)).rules).toHaveLength(100);
    expect(compileGroupingRules(Array.from({ length: 101 }, () => rule))).toMatchObject({ kind: 'invalid' });
    expect(compileGroupingRules([{ ...rule, pattern: `${pattern}x` }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
  });

  it.each(['', 'not a URL', '/relative', 'ftp://example.com/a', 'chrome://extensions',
    'https://[bad]/a', 'https://example.com:65536/a', ' https://example.com/a',
    'https://example.com/\n', 'https://example.com\\a', 'https:example.com/a'])('ignores malformed or unsupported candidates %j', (url) => {
    expect(ready([{ pattern: '*://*/*', group: 'All' }]).match(url)).toBeUndefined();
  });
});


it('keeps disabled rules validated and listed while active order determines matching', () => {
  const first = { enabled: false, pattern: 'https://example.test/*', group: 'Broad' };
  const second = { enabled: true, pattern: 'https://example.test/a', group: 'Specific' };
  const engine = ready([first, second]);
  expect(engine.rules).toEqual([first, second]);
  expect(engine.match('https://example.test/a')).toBe(engine.rules[1]);
  const restored = ready([{ ...first, enabled: true }, second]);
  expect(restored.match('https://example.test/a')).toBe(restored.rules[0]);
  expect(compileGroupingRules([{ ...first, pattern: 'invalid' }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
});
it.each([undefined, 'false', 0])('rejects explicit nonboolean grouping enabled %j', enabled => {
  expect(compileGroupingRules([{ pattern: 'https://example.test/*', group: 'Work', enabled }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
});

it('preserves a stable grouping rule ID and rejects malformed IDs', () => {
  const rule = { id: 'docs', pattern: 'https://example.test/*', group: 'Reference' };
  expect(ready([rule]).match('https://example.test/a')?.id).toBe('docs');
  for (const id of ['', ' docs', 3, undefined]) {
    expect(compileGroupingRules([{ ...rule, id }])).toMatchObject({ kind: 'invalid', ruleIndex: 0 });
  }
});
