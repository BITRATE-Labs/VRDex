import { type Page } from "@playwright/test";
import { activateTimelineEventPreference } from "./home-timeline-fixture";

export async function saveInInspector(page: Page, title: string, performer?: string) {
  const opener = page
    .locator("[data-home-schedule]")
    .getByRole("button", { name: `Open ${title}`, exact: true })
    .first();
  await activateTimelineEventPreference(page, opener, `Interested: ${performer ?? title}`);
}
export async function toggleAuroraFavorite(page: Page, selected: boolean) {
  await page
    .locator("[data-home-schedule]")
    .getByRole("button", { name: "Open ORBIT: Interstellar Bassline Orchestra", exact: true })
    .first()
    .click();
  const panel = page.getByLabel("Event details", { exact: true });
  await panel
    .getByRole("button", { name: `${selected ? "Remove favorite" : "Favorite"}: Aurora`, exact: true })
    .first()
    .click();
  await panel.getByRole("button", { name: "Close", exact: true }).click();
}

export function seedSavedSet(page: Page, eventId: string, slotId: string) {
  return page.addInitScript(
    ({ eventId, slotId }) =>
      localStorage.setItem(
        "vrdex.timeline.preferences.v1",
        JSON.stringify({
          version: 1,
          plan: [{ kind: "set", eventId, slotId }],
          favoriteProfileIds: [],
        }),
      ),
    { eventId, slotId },
  );
}
