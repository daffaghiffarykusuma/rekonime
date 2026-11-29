import { test as base, expect } from '@playwright/test';

// The auto-hide sidebar slides over the page while the pointer hovers its
// full-height left-edge trigger. Playwright's pointer starts at (0, 0), on that
// edge. Chromium on the Linux CI runner applies that hover once the page lays
// out, so the sidebar covers the left of the grid and intercepts every click.
// (Chromium on Windows leaves hover alone until the pointer moves.)
// Park the pointer outside the viewport on every new page so runs match on
// every platform.
const parkPointer = (page) => page.mouse.move(-1, -1);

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
