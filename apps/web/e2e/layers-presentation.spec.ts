/**
 * Layer 1 — Presentation Layer (Frontend) Testing:
 *   1. Component & UI state testing (loading, ErrorBox alert codes, dynamic AI output, XSS safety)
 *   2. Visual/layout stability under dynamic long text, Markdown tables, and unbroken tokens
 *   3. Responsive & cross-viewport geometry checks (desktop, tablet, phone)
 *   4. Accessibility (a11y): WCAG landmarks, <html lang>, role="alert", aria-live, Tab & dialog Escape
 *
 * Uses route interception for console UI component states so tests are order-independent
 * from E2E user credential mutations while running against the real built Vite React app.
 */
import { expect, test, type Page } from '@playwright/test';

const MOCK_SESSION = {
  user: { id: '00000000-0000-4000-8000-000000000099', username: 'ui_tester', displayName: 'UI Reviewer', locale: 'en' },
  nextStep: null,
  csrfToken: 'mock-csrf-token-layer1',
  areas: [
    { id: 'D144', nameEn: 'Gautam Buddha Nagar', nameHi: 'गौतम बुद्ध नगर', level: 'DISTRICT', isDefault: true, path: ['IN', 'UP', 'D144'] }
  ],
  capabilities: {
    'platform.modules': { view: true },
    'ai.use': { view: true, create: true },
    'ai.admin': { view: true },
    'iam.users': { view: true, create: true }
  },
  roles: [{ role: 'DISTRICT_MAGISTRATE', nodeId: 'D144' }]
};

async function mountMockedConsole(page: Page, opts: { delayModulesMs?: number; aiAnswer?: string; failInvokeCode?: string } = {}) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const pathname = url.pathname;

    if (pathname === '/api/v1/session') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOCK_SESSION) });
    }
    if (pathname === '/api/v1/modules') {
      if (opts.delayModulesMs) await new Promise((r) => setTimeout(r, opts.delayModulesMs));
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          modules: [
            {
              id: 'ai',
              name: { en: 'AI Gateway', hi: 'एआई गेटवे' },
              version: '1.0.0',
              realm: 'PLATFORM',
              invariant: false,
              state: 'ENABLED',
              features: [
                {
                  code: 'intake.classify',
                  name: { en: 'Classify Complaint', hi: 'शिकायत वर्गीकरण' },
                  enabled: true,
                  actions: ['view', 'create'],
                  effectiveActions: ['view', 'create'],
                  trace: [{ nodeId: 'D144', rule: 'DEFAULT', detail: 'enabled' }]
                }
              ]
            }
          ]
        })
      });
    }
    if (pathname === '/api/v1/ai/features') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          features: [
            {
              code: 'intake.classify',
              module: 'intake',
              name: { en: 'Suggest the complaint category', hi: 'शिकायत की श्रेणी सुझाएँ' },
              input: 'TEXT',
              modelClasses: ['LLM', 'SLM'],
              enabled: true,
              provider: { code: 'local_rules', name: 'Built-in rules', modelClass: 'SLM', hostedInIndia: true },
              boundAt: 'D144'
            }
          ]
        })
      });
    }
    if (pathname === '/api/v1/ai/providers') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ providers: [], allowedHosts: [] }) });
    }
    if (pathname === '/api/v1/ai/usage') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ days: 30, usage: [] }) });
    }
    if (pathname === '/api/v1/ai/invoke') {
      if (opts.failInvokeCode) {
        return route.fulfill({
          status: 429,
          contentType: 'application/json',
          headers: { 'x-request-id': 'req-layer1-429' },
          body: JSON.stringify({
            error: { code: opts.failInvokeCode, message: 'Too many AI calls; try later.', requestId: 'req-layer1-429' }
          })
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          feature: 'intake.classify',
          answer: opts.aiAnswer ?? 'WATER',
          suggestion: true,
          provider: { code: 'local_rules', name: 'Built-in rules' },
          outcome: 'OK',
          latencyMs: 14,
          scrubbed: ['PHONE']
        })
      });
    }
    if (pathname === '/api/v1/users') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ users: [], assignableRoles: [] })
      });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function auditAccessibility(page: Page, contextLabel: string) {
  const report = await page.evaluate(() => {
    const htmlLang = document.documentElement.getAttribute('lang');
    const buttonsWithoutName = [...document.querySelectorAll('button, [role="button"], a')]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .filter((el) => {
        const text = (el.textContent ?? '').trim();
        const aria = (el.getAttribute('aria-label') ?? '').trim();
        const title = (el.getAttribute('title') ?? '').trim();
        return !text && !aria && !title;
      })
      .map((el) => el.outerHTML.slice(0, 120));

    const inputsWithoutLabel = [...document.querySelectorAll('input, select, textarea')]
      .filter((el) => (el as HTMLElement).offsetParent !== null && (el as HTMLInputElement).type !== 'hidden')
      .filter((el) => {
        const hasWrappingLabel = Boolean(el.closest('label'));
        const id = el.getAttribute('id');
        const hasForLabel = Boolean(id && document.querySelector(`label[for="${CSS.escape(id)}"]`));
        const aria = (el.getAttribute('aria-label') ?? '').trim();
        return !hasWrappingLabel && !hasForLabel && !aria;
      })
      .map((el) => el.outerHTML.slice(0, 120));

    const horizontalOverflow = document.documentElement.scrollWidth - window.innerWidth;
    return { htmlLang, buttonsWithoutName, inputsWithoutLabel, horizontalOverflow };
  });

  expect(['hi', 'en'], `${contextLabel}: html[lang]`).toContain(report.htmlLang);
  expect(report.buttonsWithoutName, `${contextLabel}: unnamed interactive controls`).toEqual([]);
  expect(report.inputsWithoutLabel, `${contextLabel}: unlabelled form controls`).toEqual([]);
  expect(report.horizontalOverflow, `${contextLabel}: horizontal overflow`).toBeLessThanOrEqual(1);
}

test('component states: network abort maps to NP-CLIENT-0001 ErrorBox and loading indicator renders cleanly', async ({ page }) => {
  await page.route('**/api/v1/session', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NP-AUTH-0001', message: 'Not signed in', requestId: 'r-1' } }) }));
  await page.route('**/api/v1/auth/login', (route) => route.abort('failed'));

  await page.goto('/console/');
  await page.fill('input[name=username]', 'anyuser');
  await page.fill('input[name=password]', 'some-password-1234');
  await page.click('button[type=submit]');

  const alert = page.locator('.error[role="alert"][data-code="NP-CLIENT-0001"]');
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText('Error: ');
  await auditAccessibility(page, 'SignIn Error State');

  // Verify loading state while /api/v1/modules is delayed
  await page.unrouteAll();
  await mountMockedConsole(page, { delayModulesMs: 450 });
  await page.goto('/console/#/modules');
  await expect(page.locator('main')).toContainText(/Loading|लोड हो रहा है/);
  await expect(page.locator('tr[data-feature="intake.classify"]')).toBeVisible();
});

test('visual stability & XSS safety: long Markdown tables and unbroken LLM outputs do not overflow or execute scripts', async ({ page }) => {
  const dynamicAnswer =
    '| Area | Open | Overdue | Notes |\n|---|---|---|---|\n' +
    '| D144_WARD_ONE | 42 | 12 | http://example.invalid/' + 'x'.repeat(220) + ' |\n' +
    '<script>window.__xssExecuted = true;</script><img src="invalid" onerror="window.__xssExecuted=true">';

  await mountMockedConsole(page, { aiAnswer: dynamicAnswer });
  await page.goto('/console/#/ai');

  // Measure header height stability before and after long LLM response renders
  const beforeHeader = await page.locator('header').boundingBox();
  const form = page.locator('form', { has: page.locator('button', { hasText: /Run|चलाएँ/ }) });
  await form.locator('textarea').fill('Drainage blocked near 9876543210');
  await form.locator('button[type=submit]').click();

  const answerBox = page.locator('.ai-answer[aria-live="polite"]');
  await expect(answerBox).toBeVisible();
  await expect(answerBox).toContainText('D144_WARD_ONE');
  await expect(answerBox).toContainText('<script>window.__xssExecuted = true;</script>');
  expect(await page.evaluate(() => (window as unknown as { __xssExecuted?: boolean }).__xssExecuted)).toBeUndefined();

  const afterHeader = await page.locator('header').boundingBox();
  expect(Math.abs((afterHeader?.height ?? 0) - (beforeHeader?.height ?? 0))).toBeLessThanOrEqual(2);

  // Verify responsive multi-viewport containment with long dynamic LLM output (Desktop, Tablet, Mobile)
  for (const vp of [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'mobile', width: 390, height: 844 }
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await auditAccessibility(page, `Console AI (${vp.name})`);
    const answerOverflow = await answerBox.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth + 1);
    expect(answerOverflow, `AI answer right bound on ${vp.name}`).toBe(true);
  }
});

test('a11y keyboard & dialog interactions and rate-limit ErrorBox on AI invoke', async ({ page }) => {
  await mountMockedConsole(page, { failInvokeCode: 'NP-RATE-0001' });
  await page.goto('/console/#/ai');

  const form = page.locator('form', { has: page.locator('button', { hasText: /Run|चलाएँ/ }) });
  await form.locator('textarea').fill('Broken tap water line');
  await form.locator('button[type=submit]').click();
  await expect(page.locator('.error[role="alert"][data-code="NP-RATE-0001"]')).toBeVisible();
  await expect(page.locator('.error-ref')).toContainText('req-layer1-429');

  // Keyboard dialog Escape test on Users page
  await page.goto('/console/#/users');
  await page.getByTestId('create-user').click();
  await expect(page.locator('dialog[open]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  // Keyboard Tab traversal reaches interactive elements
  await page.keyboard.press('Tab');
  const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
  expect(['A', 'BUTTON', 'INPUT', 'SELECT']).toContain(activeTag);
});

test('responsive & accessibility audit across Citizen PWA mobile and tablet viewports', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();

  for (const hash of ['', '#forum', '#polls', '#ground', '#works', '#accountability', '#transparency', '#emergency', '#dropbox']) {
    await page.goto(`/${hash}`);
    await auditAccessibility(page, `Public Home Mobile (${hash || 'home'})`);
  }

  for (const hash of ['', '#file', '#track', '#privacy', '#charter']) {
    await page.goto(`/citizen/${hash}`);
    await auditAccessibility(page, `Citizen Mobile (${hash || 'home'})`);
  }

  // Verify touch target height >= 36px on top navigation tabs
  await page.goto('/');
  const minTileHeight = await page.locator('[data-testid^="tab-"]').evaluateAll((els) =>
    Math.min(...els.map((el) => el.getBoundingClientRect().height))
  );
  expect(minTileHeight).toBeGreaterThanOrEqual(36);

  await page.setViewportSize({ width: 768, height: 1024 });
  await auditAccessibility(page, 'Public Home Tablet');
  await ctx.close();
});
