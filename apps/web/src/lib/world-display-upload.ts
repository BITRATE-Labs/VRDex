// Leave room for metadata within the website request limit. Larger originals
// are downscaled in the browser before they reach this route.
export const displayUploadBytes = 4 * 1024 * 1024;
export const displayImageTypes = ["image/jpeg", "image/png", "image/webp"];
