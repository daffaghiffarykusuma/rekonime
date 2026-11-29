import { test as base, expect } from '@playwright/test';

// The auto-hide sidebar slides over the page while the pointer hovers its
// full-height left-edge trigger or the sidebar itself, and it stays open while
// hovered. Playwright's pointer starts at (0, 0), on that edge. Park it at the
// viewport's top-right corner, which is empty page padding on the catalog and
// Watchlist pages, so hover state never depends on where a test left it.
const parkPointer = async (page) => {
  const width = page.viewportSize()?.width ?? 1280;
  await page.mouse.move(width - 1, 1);
};

// For contexts made with browser.newContext(). The `context` fixture below
// already covers the default context and its extra tabs.
const parkPointerOnNewPages = (context) => {
  context.on('page', (page) => {
    parkPointer(page).catch(() => {});
  });
};

const test = base.extend({
  context: async ({ context }, use) => {
    parkPointerOnNewPages(context);
    await use(context);
  },
  page: async ({ page }, use) => {
    await parkPointer(page);
    await use(page);
  }
});

export { expect, parkPointer, parkPointerOnNewPages, test };
