// This is input shorthand for Settings. Browser navigation and stored rules
// continue to require the full addresses understood by the production matchers.
export function withDefaultHttps(value: string): string {
  if (!value || value.trim() !== value || value.startsWith('*://')) return value;
  // Some browsers percent-encode spaces in a host. Only infer HTTPS for a
  // single authority; spaces in a path or query are valid shorthand.
  if (/^(?:\/\/)?[^/?#]*\s/u.test(value)) return value;
  if (value.startsWith('//')) return 'https:' + value;
  if (/^(?:[/?#]|\.{1,2}(?:\/|$))/.test(value)) return value;

  // A dotted hostname or localhost followed by a numeric port is a common
  // address even though the text before the colon also resembles a scheme.
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(value);
  if (hasScheme && !/^(?:localhost|[\w.-]+\.[\w.-]+):\d+(?:[/?#]|$)/i.test(value)) return value;
  return 'https://' + value;
}
