import { test as base } from '@playwright/test';

/** Testlerin açtığı bağlamları test bitince kapatır; yoksa sayfalar birikir, tur ilerledikçe tarayıcı ağırlaşır. */
export const test = base.extend<{ closeContexts: void }>({
  closeContexts: [
    async ({ browser }, use) => {
      await use();
      await Promise.all(browser.contexts().map((c) => c.close()));
    },
    { auto: true },
  ],
});
