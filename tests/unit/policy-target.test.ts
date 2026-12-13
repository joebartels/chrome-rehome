import { withDefaultHttps } from '../../src/options/address-input';
import { expect, test } from 'vitest';
import { describePatternTarget, describePolicyTarget, policyTargetText, readPolicyTarget } from '../../src/options/policy-target';
import { compileDuplicateRules, type DuplicateScope } from '../../src/rules/duplicates';

const cases: [string, DuplicateScope, string, string][] = [
  ['example.com', 'url', 'https://example.com/', 'https://example.com/docs'],
  ['example.com/thing', 'url', 'https://example.com/thing', 'http://example.com/thing'],
  ['example.com/docs/*', 'pattern', 'https://example.com/docs/a', 'http://example.com/docs/a'],
  ['example.com:8443/*', 'origin', 'https://example.com:8443/item', 'https://example.com/item'],
  ['http://example.com/thing', 'url', 'http://example.com/thing', 'https://example.com/thing'],
  ['https://example.com', 'url', 'https://example.com/', 'https://example.com/docs'],
  ['https://example.com:8443/*', 'origin', 'https://example.com:8443/docs?a#b', 'https://example.com/docs'],
  ['https://example.com/docs/*', 'pattern', 'https://example.com/docs/topic?a#b', 'https://example.com/other'],
  ['*://*.example.com/*', 'pattern', 'http://sub.example.com/a', 'http://example.com/a'],
  ['https://example.com/a?q=*#x', 'url', 'https://example.com/a?q=*#x', 'https://example.com/a?q=b#x'],
];

test.each(cases)('infers %s and applies its scope in the production matcher', (value, scope, inside, outside) => {
  const target = readPolicyTarget(value);
  expect(target.scope).toBe(scope);
  expect(policyTargetText(target)).toBe(withDefaultHttps(value));
  const compiled = compileDuplicateRules([{...target, action:'allow', ignoreQueryParameters:[], ignoreFragment:false,
    sortQueryParameters:false, ignoreTrailingSlash:false}]);
  expect(compiled.kind).toBe('ready');
  if (compiled.kind === 'ready') {
    expect(compiled.allowsDuplicates({url:inside, incognito:false})).toBe(true);
    expect(compiled.allowsDuplicates({url:outside, incognito:false})).toBe(false);
  }
});

test('existing origins display whole-site syntax and the homepage shortcut retains the port', () => {
  expect(policyTargetText({ match:'https://example.com/' })).toBe('https://example.com/*');
  expect(describePolicyTarget(readPolicyTarget('https://example.com:8443/'))).toEqual({
    summary:'This homepage only', wholeSite:'https://example.com:8443/*',
  });
  expect(describePolicyTarget(readPolicyTarget('https://example.com:8443/*')).summary).toBe('All HTTPS pages on example.com:8443');
  expect(describePolicyTarget(readPolicyTarget('https://example.com/?')).wholeSite).toBeUndefined();
  expect(describePolicyTarget(readPolicyTarget('https://example.com/*?id=x')).summary).toBe('');
  expect(describePolicyTarget({scope:'pattern', match:'https://example.com/a'}).summary).toBe('This path with any query or fragment');
});

test('grouping explains the saved pattern and offers an explicit whole-site shortcut', () => {
  expect(describePatternTarget('https://example.com:8443')).toEqual({
    summary:'Homepage with any query or fragment', wholeSite:'https://example.com:8443/*',
  });
  expect(describePatternTarget('example.com').wholeSite).toBe('https://example.com/*');
  expect(describePatternTarget('*://example.com/*').summary).toBe('All HTTP and HTTPS pages on example.com');
  expect(describePatternTarget('https://example.com/archive/../docs/*').summary).toBe('Pages under /docs/ on example.com');
  expect(describePatternTarget('https://example.com/a?query')).toEqual({summary:''});
});

test.each(['ftp://example.com/a', 'file:///tmp/a', 'mailto:user@example.com', 'data:text/plain,test',
  'chrome://settings', 'http:/example.com/a', '/relative', '../relative'])('keeps unsupported or malformed %s invalid', input => {
  expect(withDefaultHttps(input)).toBe(input);
  expect(describePatternTarget(input).summary).toBe('');
  expect(describePolicyTarget(readPolicyTarget(input)).summary).toBe('');
});

test.each(['localhost:3000/a', '[::1]:8443/path', '*.example.com/docs/*', 'example.com/a?return=http://other.test'])(
  'recognizes a scheme-less authority in %s', input => expect(withDefaultHttps(input)).toBe('https://' + input));

test('requires a single hostname in shorthand while accepting spaces in a page path', () => {
  expect(withDefaultHttps('bad url')).toBe('bad url');
  expect(withDefaultHttps('bad host/docs')).toBe('bad host/docs');
  expect(withDefaultHttps('//bad host/docs')).toBe('//bad host/docs');
  expect(withDefaultHttps('example.com/my docs')).toBe('https://example.com/my docs');
});

test('a hostname wildcard covers homepages and a site policy keeps different paths distinct', () => {
  const targets = ['https://example.com*','https://example.com/*'].map(readPolicyTarget);
  expect(describePolicyTarget(targets[0]!)).toEqual({summary:'Homepages on hosts matching example.com*'});
  const engine = compileDuplicateRules(targets.map(target => ({...target, ignoreFragment:false, ignoreQueryParameters:[],
    sortQueryParameters:false, ignoreTrailingSlash:false})));
  if (engine.kind !== 'ready') throw Error(engine.message);
  const page = (path:string) => ({url:'https://example.com'+path,incognito:false});
  expect(engine.match(page('/'))).toBe(engine.rules[0]);
  expect(engine.match(page('/support'))).toBe(engine.rules[1]);
  expect(engine.match(page('/careers'))).toBe(engine.rules[1]);
  expect(engine.compare(page('/support'),page('/careers'))).toEqual({kind:'distinct',explanation:'The paths differ.'});
});
