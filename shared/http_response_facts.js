export function responseMediaType(header) {
  const value = typeof header === 'string' ? header.split(';', 1)[0].trim().toLowerCase() : '';
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/u.test(value)
    ? value
    : undefined;
}

export function cloudflareRayId(header) {
  if (typeof header !== 'string') return undefined;
  const value = header.trim();
  return /^[a-f0-9]{16,32}(?:-[a-z0-9]{3})?$/iu.test(value) ? value : undefined;
}
