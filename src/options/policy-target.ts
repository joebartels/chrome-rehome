import { withDefaultHttps } from './address-input';
import { compileUrlPattern } from '../rules/url-pattern';
import { compileDuplicateTarget, type DuplicateRule, type DuplicateScope } from '../rules/duplicates';

type Target = Pick<DuplicateRule, 'scope' | 'match'>;

// Only infer the scope when someone edits the address. Rendering an existing
// policy uses its saved scope, including older literal-path patterns.
export function readPolicyTarget(input: string): { match: string; scope: DuplicateScope } {
  const value = withDefaultHttps(input);
  if (/^https?:\/\/[^/*?#]+\/\*$/i.test(value)) return { scope: 'origin', match: value.slice(0, -2) };
  const address = value.split(/[?#]/, 1)[0]!;
  if (address.includes('*')) return { scope: 'pattern', match: value };
  return { scope: 'url', match: value };
}

export function policyTargetText({ scope = 'origin', match }: Target): string {
  return scope === 'origin' ? match.replace(/\/$/, '') + '/*' : match;
}

type TargetDescription = { summary: string; wholeSite?: string };

// Describe the compiled pathname so normalization (for example /a/../b/)
// has the same effect here as in the matcher.
export function describePatternTarget(input: string): TargetDescription {
  const value = withDefaultHttps(input);
  try {
    const patterns = compileUrlPattern(value);
    const pattern = patterns[0]!;
    const [protocol, , authority] = value.split('/', 3);
    const origin = protocol + '//' + authority;
    const scheme = patterns.length === 2 ? 'HTTP and HTTPS' : pattern.protocol.toUpperCase();
    const path = pattern.pathname;
    if (path === '/' && authority?.includes('*')) return { summary: 'Homepages on hosts matching ' + authority };
    if (path === '/') return { summary: 'Homepage with any query or fragment', wholeSite: origin + '/*' };
    if (path === '/*') return { summary: 'All ' + scheme + ' pages on ' + authority };
    if (!path.includes('*')) return { summary: 'This path with any query or fragment' };
    if (path.endsWith('/*') && path.indexOf('*') === path.length - 1) {
      return { summary: 'Pages under ' + path.slice(0, -1) + ' on ' + authority };
    }
    return { summary: 'Pages matching this wildcard pattern' };
  } catch {
    return { summary: '' };
  }
}

export function describePolicyTarget({ scope = 'origin', match }: Target): TargetDescription {
  if (scope === 'pattern') return describePatternTarget(match);
  try {
    const target = compileDuplicateTarget(scope, match);
    if (!target) return { summary: '' };
    if (scope === 'host') return { summary: 'All HTTP and HTTPS pages on ' + target.key + ' (any port)' };
    if (scope === 'origin') {
      const url = new URL(target.key);
      return { summary: 'All ' + url.protocol.slice(0, -1).toUpperCase() + ' pages on ' + url.host };
    }
    const url = new URL(target.key);
    return url.href === url.origin + '/' ? { summary: 'This homepage only', wholeSite: url.origin + '/*' }
      : { summary: 'This exact URL only' };
  } catch {
    // Invalid drafts already have inline feedback from the rule validator.
    return { summary: '' };
  }
}
