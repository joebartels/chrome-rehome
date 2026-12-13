// URLPattern syntax is richer than our language: only stars reach it unescaped.
// These regexes adapt syntax; native URLPattern owns all URL matching.
function literalComponent(value: string): string {
  return value.replace(/[+?:{}()\\]/g, '\\$&').replace(/\*+/g, '*');
}

// For a literal page address, preserve the canonical path and its segment boundary.
export function subpageDirectory(pattern: string): string | undefined {
  if (/[*?#]/.test(pattern) || !URL.canParse(pattern)) return;
  const url = new URL(pattern);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.pathname === '/') return;
  return url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
}

export function compileUrlPattern(pattern: string, includeSubpages = false): URLPattern[] {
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
  const directory = includeSubpages ? subpageDirectory(pattern) : undefined;
  if (includeSubpages && !directory) throw new Error('Include subpages requires a page path without wildcards.');
  try {
    return schemes.map((scheme) => {
      // Parse each scheme separately: :80 and :443 have different default semantics.
      const url = new URL(`${scheme}://${authority}${parts[3] ?? '/'}`);
      let pathname = literalComponent(url.pathname);
      if (directory) {
        // The slash and the descendant path are optional together. Repeated
        // trailing slashes identify empty path segments and stay literal.
        pathname = directory.endsWith('//') ? literalComponent(directory) + '*' :
          literalComponent(directory.slice(0, -1)) + '{/*}?';
      }
      return new URLPattern({
        protocol: scheme,
        hostname: literalComponent(hostname),
        port: url.port,
        pathname,
        search: '*',
        hash: '*',
      });
    });
  } catch {
    throw new Error('Pattern must be a valid HTTP(S) URL with a hostname and optional numeric port.');
  }
}
