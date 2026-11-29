import { test as base, expect } from '@playwright/test';

// At desktop widths the auto-hide sidebar slides over the page while the pointer
// hovers its left-edge trigger or the sidebar itself. Where the browser thinks
// the pointer is differs by platform: on the Linux CI runner, Chromium hovered
// the left edge after each navigation even with Playwright's pointer parked
// elsewhere. The sidebar then covered the grid, Playwright's click moved the
// pointer onto it, and :hover kept it open until the test timed out.
// No test exercises the hover reveal, so turn it off in e2e browsers. Focus still
// reveals the sidebar, so keyboard navigation is unchanged.
const NO_SIDEBAR_HOVER_REVEAL_CSS = `
@media (min-width: 761px) {
  html[data-sidebar-mode="auto-hide"] .sidebar-edge-trigger:hover:not(:focus) + .app-sidebar:not(:focus-within),
  html[data-sidebar-mode="auto-hide"] .app-sidebar:hover:not(:focus-within) {
    transform: translateX(-100%);
    box-shadow: none;
  }
}`;

const disableSidebarHoverReveal = (context) => context.addInitScript((css) => {
  const inject = () => {
    if (document.querySelector('style[data-e2e="no-sidebar-hover-reveal"]')) return;
    const style = document.createElement('style');
    style.dataset.e2e = 'no-sidebar-hover-reveal';
    style.textContent = css;
    (document.head || document.documentElement).appendChild(style);
  };
  if (document.documentElement) inject();
  else document.addEventListener('readystatechange', inject, { once: true });
}, NO_SIDEBAR_HOVER_REVEAL_CSS);

const test = base.extend({
  // Covers the default page and extra tabs. Call disableSidebarHoverReveal()
  // yourself for contexts made with browser.newContext().
  context: async ({ context }, use) => {
    await disableSidebarHoverReveal(context);
    await use(context);
  }
});

export { disableSidebarHoverReveal, expect, test };
