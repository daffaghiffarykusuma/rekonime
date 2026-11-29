import { test as base, expect } from '@playwright/test';

// The auto-hide sidebar slides over the page while the pointer hovers its
// full-height left-edge trigger. Playwright's pointer starts at (0, 0), on that
// edge. On the Linux CI runner the hover applies once the page lays out, so the
// sidebar covers the left of the grid and intercepts every click. (Chromium on
// Windows leaves hover alone until the pointer moves.) Moving the pointer
// off-page to (-1, -1) worked on Windows but not on CI, so park it inside the
// viewport instead, at the top-right corner. That spot is empty page padding
// on both the catalog and Watchlist pages.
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
