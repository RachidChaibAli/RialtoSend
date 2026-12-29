/** Link that opens the app with the alias filled in: `Red Strawberry#022331` -> `<origin>/Red-Strawberry#022331`. */
export function buildAliasLink(origin: string, alias: string): string {
  return `${origin}/${alias.replace(' ', '-')}`;
}

/** Alias carried by a pairing link, or null when the URL is not one. A hand-written space arrives as `%20`. */
export function parseAliasLink(pathname: string, hash: string): string | null {
  const words = /^\/([a-z]+)(?:-|%20)([a-z]+)$/i.exec(pathname);
  if (!words || !/^#\d{6}$/.test(hash)) return null;
  return `${words[1]} ${words[2]}${hash}`;
}
