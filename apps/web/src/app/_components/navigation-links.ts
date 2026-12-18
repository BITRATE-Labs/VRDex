type Click = Pick<MouseEvent, "defaultPrevented" | "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

export function isPlainNavigation(event: Click) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function isLocalNavigation(link: HTMLAnchorElement) {
  return (
    link.origin === location.origin &&
    (!link.target || link.target === "_self") &&
    !link.hasAttribute("download")
  );
}

export function clickedLocalLink(event: MouseEvent, selector: string, container?: HTMLElement) {
  if (!isPlainNavigation(event) || !(event.target instanceof Element)) return null;
  const link = event.target.closest<HTMLAnchorElement>(selector);
  if (!link || (container && !container.contains(link)) || !isLocalNavigation(link)) return null;
  return link;
}

export function updateHistoryEntry(state: Record<string, unknown>) {
  try {
    history.replaceState(state, "");
  } catch {
    // Native navigation still works when history state is unavailable.
  }
}
