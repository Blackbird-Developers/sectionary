// Host lists (config/blocklist.txt, config/own-sites.txt): how they are read and matched.
// No dependencies, so the platform can apply the block list too (platform/src/ab-import.ts)
// without installing the crawler's packages. src/polite.ts uses the same two functions.

/** Parse a hosts file: one host per line, # comments, www. stripped. */
export function parseHostList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim().toLowerCase())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, ''));
}

/** True when the host, or a domain it belongs to, is in the list: a listed host covers its subdomains. */
export function hostListed(list: ReadonlySet<string>, host: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, '');
  const parts = h.split('.');
  for (let i = 0; i < parts.length - 1; i++) if (list.has(parts.slice(i).join('.'))) return true;
  return false;
}
