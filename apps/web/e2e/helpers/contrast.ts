function luminance(color: string) {
  const channels = color.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  if (!channels) throw new Error(`Expected an opaque RGB color, got ${color}`);
  const [red, green, blue] = channels.slice(1).map((channel) => {
    const value = Number(channel) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(color: string, backdrop: string) {
  const foreground = luminance(color);
  const background = luminance(backdrop);
  return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
}
