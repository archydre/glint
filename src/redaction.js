// Traverse values rather than rewriting JSON syntax (a secret may be a number or quote).
export function mapStrings(value, sanitize) {
  if (typeof value === 'string') return sanitize(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, sanitize));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, sanitize)]));
  return value;
}
