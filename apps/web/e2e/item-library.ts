import { expect, type Page } from "@playwright/test";

const wait = { timeout: 30_000 };

const examples = [
  ["Linen jacket", "Outerwear"], ["Arc hoops", "Jewelry"], ["Lace boots", "Shoes"],
  ["Reading glasses", "Glasses"], ["Sunday dress", "Dresses"], ["Sun hat", "Hats"],
  ["Wrap skirt", "Skirts"], ["Studio headphones", "Accessories"], ["Denim shorts", "Bottoms"],
];

function sample(index: number) {
  const [name, category] = examples[index % examples.length];
  const number = Math.floor(index / examples.length);
  return {
    key: "example." + index,
    title: name + (number ? " " + (number + 1) : ""),
    creator: index % 2 ? "Cloud Studio" : "Thread Co.",
    category, sourceUrl: "https://example.com/item/" + index, stockVersion: "1.0", notes: "",
    fits: [{ base: index % 2 ? "Base B" : "Base A", revision: "2", status: "fitted", notes: "" }],
    thumbnail: "",
  };
}

async function chooseImport(page: Page) {
  const items = Array.from({ length: 31 }, (_, index) => sample(index));
  await page.getByLabel("Library file").setInputFiles({
    name: "items.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "vrdex.library/1", items })),
  });
}

async function addFit(page: Page) {
  await page.getByRole("button", { name: "Add item" }).click();
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Title", { exact: true }).fill("Sailor jacket");
  await editor.getByRole("combobox", { name: "Creator", exact: true }).fill("Thread Co.");
  await editor.getByLabel("Store link").fill("https://example.com/jacket");
  await editor.getByRole("combobox", { name: "Category" }).fill("Outerwear");
  await editor.getByRole("option", { name: /Outerwear/ }).first().click();
  await editor.getByRole("button", { name: "Add fit" }).click();
  await editor.getByRole("combobox", { name: "Avatar base" }).fill("Base A");
  await editor.getByRole("textbox", { name: "Fit revision", exact: true }).fill("3.1");
  await editor.getByRole("radio", { name: "Tested" }).check();
  await editor.locator("summary").filter({ hasText: "Fit notes" }).click();
  await editor.getByRole("textbox", { name: "Fit notes" }).fill("Shortened both cuffs.");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 200;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#2d6958";
    ctx.fillRect(40, 20, 560, 160);
    return canvas.toDataURL().split(",")[1];
  });
  await editor.getByLabel("Item image").setInputFiles({
    name: "sample.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
  });
  await expect(editor.getByLabel("Remove image")).toBeVisible();
  await editor.getByRole("button", { name: "Save item" }).click();
  await expect(editor).toHaveCount(0, wait);
  await page.reload();
  const privateCards = page.locator(".ph-no-capture[data-ph-no-capture]");
  await expect(privateCards.getByRole("button", { name: /Sailor jacket/ }).locator("img")).toBeVisible(wait);
}

async function editAndRemoveFit(page: Page) {
  const search = page.getByRole("searchbox", { name: "Search items" });
  await search.fill("shortened cuffs");
  await expect(page.getByText("1 of 32 items", { exact: true })).toBeVisible(wait);
  const card = page.getByRole("button", { name: /Sailor jacket/ });
  await card.click();
  const editor = page.getByRole("dialog");
  await expect(editor.getByRole("textbox", { name: "Fit revision", exact: true })).toHaveValue("3.1");
  await expect(editor.getByRole("radio", { name: "Tested" })).toBeChecked();
  await editor.getByRole("button", { name: "Remove fit 1" }).click();
  await editor.getByRole("button", { name: /Undo/ }).click();
  await expect(editor.getByRole("radio", { name: "Tested" })).toBeChecked();
  await editor.getByLabel("Title", { exact: true }).fill("Evening jacket");
  await editor.getByRole("button", { name: "Save changes" }).click();
  const updated = page.getByRole("button", { name: /Evening jacket/ });
  await expect(updated).toBeVisible(wait);
  await updated.click();
  await editor.getByRole("button", { name: "Delete item" }).click();
  await page.getByRole("dialog", { name: /Delete .*Evening jacket/ })
    .getByRole("button", { name: "Delete item" }).click();
  await expect(page.getByText("No matching items")).toBeVisible(wait);
  await page.getByRole("button", { name: "Clear filters" }).click();
}

async function verifyExport(page: Page) {
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const stream = await (await downloaded).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  expect(result.format).toBe("vrdex.library/1");
  expect(result.items).toHaveLength(32);
  expect(result.items).toContainEqual(sample(30));
  expect(result.items).toContainEqual(expect.objectContaining({
    title: "Sailor jacket", thumbnail: expect.stringMatching(/^data:image\/webp;base64,/),
  }));
}

async function setOutfitImage(page: Page) {
  const editor = page.getByRole("dialog");
  await editor.getByLabel("Outfit image", { exact: true }).setInputFiles({
    name: "outfit.webp", mimeType: "image/webp",
    buffer: Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvB0ACAAdQvs51sv+BiOh/AAA=", "base64"),
  });
  await editor.getByRole("button", { name: "Remove outfit image" }).click();
  await editor.getByRole("button", { name: "Undo image removal" }).click();
  await expect(editor.getByRole("button", { name: "Replace outfit image" })).toBeVisible();
}

async function groupSelection(page: Page, name: string, nested = false) {
  const kind = nested ? "group" : "outfit";
  await page.getByRole("button", { name: "New " + kind }).click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await editor.getByRole("searchbox").fill("Linen jacket");
  await editor.getByRole("checkbox", { name: /Linen jacket/ }).first().check();
  if (!nested) {
    await setOutfitImage(page);
    await editor.getByRole("searchbox").fill("Lace boots");
    await editor.getByRole("checkbox", { name: /Lace boots/ }).first().check();
  }
  await editor.getByRole("button", { name: "Create " + kind }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible(wait);
}

async function dissolve(page: Page, kind: string) {
  await page.getByRole("button", { name: "Edit " + kind }).click();
  const editor = page.getByRole("dialog", { name: "Edit " + kind });
  await editor.getByRole("button", { name: "Ungroup" }).click();
  await page.getByRole("dialog", { name: /Ungroup/ }).getByRole("button", { name: "Ungroup" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0, wait);
}

async function exerciseGroups(page: Page) {
  await groupSelection(page, "Late autumn");
  await groupSelection(page, "Jackets", true);
  await page.reload();
  const outfit = page.getByRole("button", { name: /Late autumn/ });
  await expect(outfit.locator("img")).toHaveCount(1, wait);
  await outfit.click();
  await page.getByRole("button", { name: "Enlarge Late autumn image" }).click();
  const preview = page.getByRole("dialog", { name: "Late autumn" });
  await expect(preview.locator("img")).toBeVisible();
  // Both the full-screen image and the underlying cards must stay inside
  // the account layout's replay block, even if a dialog moves into a portal.
  const privateContent = page.locator(".ph-no-capture[data-ph-no-capture]");
  await expect(privateContent.getByRole("dialog", { name: "Late autumn" }).locator("img")).toBeVisible();
  await preview.getByRole("button", { name: "Close image" }).click();
  await page.getByLabel("Show all pieces together").check();
  await expect(page.getByRole("button", { name: /Linen jacket/ })).toHaveCount(1);
  await page.getByLabel("Show all pieces together").uncheck();
  await page.getByRole("button", { name: /Jackets/ }).click();
  await dissolve(page, "group");
  await expect(page.getByRole("button", { name: /Linen jacket/ })).toHaveCount(1);
  await dissolve(page, "outfit");
  await expect(page.getByText("31 items", { exact: true })).toBeVisible(wait);
}

export async function exerciseLibrary(page: Page) {
  await expect(async () => {
    if (new URL(page.url()).pathname !== "/account/library") {
      await page.getByRole("link", { name: "Wardrobe", exact: true }).click({ timeout: 3000 });
    }
    await expect(page).toHaveURL(/\/account\/library$/, { timeout: 5000 });
  }).toPass(wait);
  await expect(page.getByText("No items yet")).toBeVisible(wait);
  await addFit(page);
  await chooseImport(page);
  await expect(page.getByText("31 new · 0 already in your library")).toBeVisible();
  await page.getByRole("button", { name: "Import new items" }).click();
  await expect(page.getByText("32 items", { exact: true })).toBeVisible(wait);
  await verifyExport(page);
  await chooseImport(page);
  await expect(page.getByText("0 new · 31 already in your library")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await editAndRemoveFit(page);
  await page.reload();
  await expect(page.getByText("31 items", { exact: true })).toBeVisible(wait);
  await expect(page.getByRole("button", { name: /Evening jacket/ })).toHaveCount(0);
  await exerciseGroups(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
