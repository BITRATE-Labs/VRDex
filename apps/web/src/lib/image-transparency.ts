export function hasVisibleTransparency(image: HTMLImageElement): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 32;
  const context = canvas.getContext("2d");
  if (!context) return false;

  try {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let transparent = 0;
    for (let alpha = 3; alpha < pixels.length; alpha += 4) {
      if (pixels[alpha]! < 240) transparent++;
    }
    return transparent >= canvas.width * canvas.height * 0.05;
  } catch {
    // Cross-origin images may be displayable without allowing pixel reads.
    return false;
  }
}
