// URLPattern syntax is richer than our language: only stars reach it unescaped.
// These regexes adapt syntax; native URLPattern owns all URL matching.
function literalComponent(value: string): string {
  return value.replace(/[+?:{}()\\]/g, '\\$&').replace(/\*+/g, '*');
}

export function compileUrlPattern(pattern: string): URLPattern[] {
  if (!pattern) throw new Error('Enter a site or URL pattern.');
  if (pattern.length > 2048 || pattern.trim() !== pattern || /[\\\p{Cc}]/u.test(pattern)) {
    throw new Error('Pattern must be 1–2048 characters without surrounding whitespace, controls or backslashes.');
  }
  if (/[?#]/.test(pattern)) throw new Error('Query and fragment syntax is unsupported in URL patterns.');
  const parts = /^(https?|\*):\/\/([^/]+)(\/.*)?$/i.exec(pattern);
  const authority = parts?.[2];
  if (!parts || !authority || !/^(?:\[[^\]]+\]|[^:@]+)(?::[0-9]+)?$/.test(authority)) {
    throw new Error('Use an HTTP(S) URL with a hostname and optional numeric port.');
  }
  // URL serialization can encode raw hostname stars (Chromium) or decode %2A
  // (Node). Preserve syntax here; URLPattern canonicalizes the literal hostname.
  const hostname = authority.startsWith('[')
    ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.split(':')[0]!;
  const schemes = parts[1] === '*' ? ['http', 'https'] : [parts[1]!.toLowerCase()];
  try {
    return schemes.map((scheme) => {
      // Parse each scheme separately: :80 and :443 have different default semantics.
      const url = new URL(`${scheme}://${authority}${parts[3] ?? '/'}`);
      return new URLPattern({
        protocol: scheme,
        hostname: literalComponent(hostname),
        port: url.port,
        pathname: literalComponent(url.pathname),
        search: '*',
        hash: '*',
      });
    });
  } catch {
    throw new Error('Pattern must be a valid HTTP(S) URL with a hostname and optional numeric port.');
  }
}
