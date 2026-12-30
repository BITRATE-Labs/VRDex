const sections: Record<string, string[]> = {
  Clothing: ["Bottoms", "Dresses", "Feet", "Footwear", "Layers", "Sets", "Suits", "Tops", "Underlayers"],
  Accessories: ["Accessories", "Ears & tails", "Flow toys", "Glasses", "Hats", "Jewelry", "Props"],
  Avatars: ["Animations", "Appearance", "Avatar systems", "Avatars", "Bodies", "Hair", "Heads"],
  Worlds: ["Architecture", "Environments", "Furniture", "Games", "Lighting", "Nature", "Stage & DJ",
    "Video & audio", "World props", "World systems", "Worlds"],
  Resources: ["Effects", "Icons", "Materials", "Other", "Packages", "Shaders", "Textures", "Tools"],
};

export const categories = Object.values(sections).flat();
const index = new Map(Object.entries(sections).flatMap(([section, names]) =>
  names.map(name => [name.toLowerCase(), section] as const)));

export function sectionOf(category: string) {
  return index.get(category.trim().toLowerCase()) ?? "Custom";
}

export function categoryOptions(values: string[]) {
  const names = [...new Set(values.filter(Boolean))];
  return [...Object.keys(sections), "Custom"].map(section => ({
    section, names: names.filter(value => sectionOf(value) === section),
  })).filter(group => group.names.length);
}

export function categoryMatches(category: string, filter: string) {
  return !filter || category === filter || filter === sectionValue(sectionOf(category));
}

// A filter value longer than the maximum category name cannot collide with a custom category.
export function sectionValue(section: string) {
  return "section:".padEnd(61, ".") + section;
}
