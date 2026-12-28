export function mcpEndpoint(rawUrl: string) {
  const url = new URL(rawUrl);
  const pathname = trimTrailingSlashes(url.pathname);
  url.pathname = pathname.endsWith("/mcp") ? pathname : `${pathname}/mcp`;
  return url;
}

export function trimTrailingSlashes(value: string) {
  let end = value.length;

  while (end > 0 && value.charCodeAt(end - 1) === 47) {
    end -= 1;
  }

  return value.slice(0, end);
}
