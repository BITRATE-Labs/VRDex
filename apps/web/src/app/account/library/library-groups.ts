import { readGroups, type LibraryCover, type LibraryGroup, type LibraryItem, type LibraryLayout } from "./library-data";

export function withCovers(layout: LibraryLayout, images: LibraryCover[]): LibraryLayout {
  const index = new Map(images.map(({ key, cover }) => [key, cover]));
  const groups = layout.groups.map(group => {
    const cover = index.get(group.key);
    return cover ? { ...group, cover } : group;
  });
  return { ...layout, groups };
}

export function layoutChanges(layout: LibraryLayout, next: LibraryLayout): LibraryLayout {
  const index = new Map(layout.groups.map(({ key, cover }) => [key, cover]));
  const groups = next.groups.map(({ cover, ...group }) => {
    if (index.get(group.key) === cover) return group;
    return { ...group, cover: cover ?? "" };
  });
  return { ...next, groups };
}

export function groupItemKeys(groups: LibraryGroup[], key: string): string[] {
  const byKey = new Map(groups.map(g => [g.key, g]));
  const seen = new Set<string>();
  const keys = new Set<string>();
  function visit(id: string) {
    const group = byKey.get(id);
    if (!group || seen.has(id)) return;
    seen.add(id);
    for (const item of group.items) keys.add(item);
    for (const child of group.groups) visit(child);
  }
  visit(key);
  return [...keys];
}

export function groupAncestors(groups: LibraryGroup[], key: string): Set<string> {
  const ancestors = new Set<string>();
  const parents = new Map<string, string[]>();
  for (const group of groups) {
    for (const child of group.groups) {
      const list = parents.get(child) ?? [];
      list.push(group.key);
      parents.set(child, list);
    }
  }
  function visit(id: string) {
    for (const parent of parents.get(id) ?? []) {
      if (ancestors.has(parent)) continue;
      ancestors.add(parent);
      visit(parent);
    }
  }
  visit(key);
  return ancestors;
}

export function groupRoots(groups: LibraryGroup[]) {
  const children = new Set(groups.flatMap(group => group.groups));
  return groups.filter(group => !children.has(group.key));
}

// Creating a subgroup moves selected direct members one level down, without
// changing other outfits that use the same pieces or nested groups.
export function saveGroup(groups: LibraryGroup[], next: LibraryGroup, parent?: string) {
  if (groups.some(g => g.key === next.key)) return groups.map(g => g.key === next.key ? next : g);
  const updated = groups.map(g => g.key !== parent ? g : {
    ...g,
    items: g.items.filter(id => !next.items.includes(id)),
    groups: [...g.groups.filter(id => !next.groups.includes(id)), next.key],
  });
  return [...updated, next];
}

export function ungroup(groups: LibraryGroup[], key: string) {
  const removed = groups.find(g => g.key === key);
  if (!removed) return groups;
  return groups.filter(g => g.key !== key).map(g => !g.groups.includes(key) ? g : {
    ...g,
    items: [...new Set([...g.items, ...removed.items])],
    groups: [...new Set(g.groups.flatMap(k => k === key ? removed.groups : [k]))],
  });
}

export function groupViews(groups: LibraryGroup[], items: LibraryItem[]) {
  const index = new Map(items.map(item => [item.entry.key, item]));
  const members = (key: string) => groupItemKeys(groups, key).flatMap(id => index.get(id) ?? []);
  return new Map(groups.map(g => [g.key, members(g.key)]));
}

export function mergeGroups(current: LibraryGroup[], incoming: LibraryGroup[], pieceKeys: string[]) {
  const known = new Set(current.map(group => group.key));
  const missing = incoming.filter(group => !known.has(group.key));
  return readGroups([...current, ...missing], pieceKeys);
}
