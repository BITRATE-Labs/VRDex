export function isLoopbackHostname(hostname: string) {
  const normalized = hostname.toLowerCase();

  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]" || normalized === "::1";
}

export function normalizeUrlString(value: string, options: { label: string; allowLoopbackHttp?: boolean }) {
  let url: URL;

  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${options.label} must be an absolute URL.`);
  }

  if (url.username || url.password) {
    throw new Error(`${options.label} must not contain credentials.`);
  }

  if (url.hash) {
    throw new Error(`${options.label} must not contain a fragment.`);
  }

  if (url.protocol === "https:") {
    return url.toString();
  }

  if (options.allowLoopbackHttp === true && url.protocol === "http:" && isLoopbackHostname(url.hostname)) {
    return url.toString();
  }

  throw new Error(`${options.label} must use HTTPS${options.allowLoopbackHttp ? " or loopback HTTP" : ""}.`);
}
