type SearchTarget = { name: string; description: string; code?: string; keywords?: string };

export function searchTargets<T extends SearchTarget>(entries: readonly T[], query: string): readonly T[] {
  const normalize = (text: string) => text.normalize('NFKC').toLowerCase().trim();
  const search = normalize(query);
  if (!search) return entries;
  const tokens = search.split(/\s+/);
  return entries.flatMap((entry, index) => {
    const name = normalize(entry.name);
    const code = normalize(entry.code ?? '');
    const text = [name, code, normalize(entry.description), normalize(entry.keywords ?? '')].join(' ');
    if (!tokens.every(token => text.includes(token))) return [];
    const rank = name === search || code === search ? 0
      : name.startsWith(search) || code.startsWith(search) ? 1
        : name.includes(search) || code.includes(search) ? 2 : 3;
    return [{ entry, index, rank }];
  }).sort((a, b) => a.rank - b.rank || a.index - b.index).map(({ entry }) => entry);
}
