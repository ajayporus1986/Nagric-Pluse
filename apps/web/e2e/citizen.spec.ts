/**
 * Citizen web app, end to end at phone size: file without a name and track by
 * the one-time receipt; verify a mobile number by OTP, file under it, and see
 * it in "My complaints".
 */
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

/** The console SMS sender logs the code with the number masked to its last two digits. */
async function otpFor(mobile: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const hits = [...readFileSync(path.join(here, '.tmp/api.log'), 'utf8').matchAll(new RegExp(`x${mobile.slice(-2)} is (\\d{4,8})`, 'g'))];
    if (hits.length) return hits.at(-1)![1]!;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('no OTP logged');
}

async function pickArea(page: import('@playwright/test').Page): Promise<void> {
  const list = page.getByTestId('area-list');
  await list.getByRole('button', { name: /Uttar Pradesh/ }).click();
  await list.getByRole('button', { name: /Gautam Buddha Nagar/ }).click();
  // Dadri tehsil has a block below it; the block is the finest area.
  await list.getByRole('button', { name: /Dadri tehsil/ }).click();
  await list.getByRole('button', { name: /Dadri block/ }).click();
}

test('files anonymously, gets a one-time receipt, and tracks with it', async ({ page }) => {
  await page.goto('/citizen/');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByTestId('tab-file').click();
  await pickArea(page);
  await expect(page.getByTestId('anonymous')).toBeChecked();
  await page.fill('input[name=subject]', 'Handpump broken near the school');
  await page.fill('textarea[name=description]', 'No drinking water since Monday. Ring 98100 44455.');
  await page.getByRole('button', { name: 'Submit complaint' }).click();
  await expect(page.getByTestId('filed')).toBeVisible();
  await expect(page.getByTestId('reference')).toContainText(/NP-\S+-\d{6}/);
  await expect(page.getByText(/personal details \(PHONE\)/)).toBeVisible();
  const receipt = (await page.getByTestId('receipt').textContent())!.trim();
  expect(receipt).toMatch(/^[A-Za-z0-9_-]{43}$/);

  await page.goto('/citizen/#track');
  await page.getByRole('tab', { name: 'Secret receipt' }).click();
  await page.fill('#track input[name=track]', receipt);
  await page.locator('#track').getByRole('button', { name: 'Check status' }).click();
  await expect(page.locator('#track').getByTestId('status-card')).toContainText('Handpump broken near the school');
  await expect(page.locator('#track').getByTestId('status-card')).toContainText('Received');

  // A wrong receipt gets the same "not found" as a non-existent one.
  await page.fill('#track input[name=track]', 'A'.repeat(43));
  await page.locator('#track').getByRole('button', { name: 'Check status' }).click();
  await expect(page.locator('#track [data-code="NP-INTAKE-0008"]')).toBeVisible();
});

test('verifies a mobile number, files under it, and lists it under My complaints', async ({ page }) => {
  await page.goto('/citizen/#mine');
  await page.getByRole('button', { name: 'English' }).click();
  await pickArea(page);
  await page.fill('input[name=mobile]', '9810077701');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.fill('input[name=otp]', await otpFor('9810077701'));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('You have not filed any complaints yet.')).toBeVisible();

  await page.goto('/citizen/#file');
  await page.getByText('File with my mobile number').click();
  await page.fill('input[name=subject]', 'Ration card not issued');
  await page.fill('textarea[name=description]', 'Applied three months ago at the block office.');
  await page.getByRole('button', { name: 'Submit complaint' }).click();
  await expect(page.getByTestId('filed')).toBeVisible();
  await expect(page.getByTestId('receipt')).toHaveCount(0);

  await page.goto('/citizen/#mine');
  await expect(page.getByTestId('mine-list').locator('li')).toHaveCount(1);
  await page.getByTestId('mine-list').getByText('Ration card not issued').click();
  await expect(page.locator('#mine').getByTestId('status-card')).toContainText('Received');
});

test('Phase 5: a photo with the complaint, neighbours add their voice, privacy choices, feedback and the data charter', async ({ page, browser }) => {
  // A tiny valid JPEG with an EXIF segment (stripped by the server).
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x11]), Buffer.from("Exif\0\0GPS 28.4N", "latin1"),
    Buffer.from([0xff, 0xdb, 0x00, 0x43]), Buffer.alloc(65, 1), Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])
  ]);
  await page.goto('/citizen/#mine');
  await page.getByRole('button', { name: 'English' }).click();
  await pickArea(page);
  await page.fill('input[name=mobile]', '9810077702');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.fill('input[name=otp]', await otpFor('9810077702'));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('You have not filed any complaints yet.')).toBeVisible();

  await page.goto('/citizen/#file');
  await page.getByText('File with my mobile number').click();
  await page.fill('input[name=subject]', 'Broken streetlight near the temple');
  await page.fill('textarea[name=description]', 'Dark for two weeks.');
  await page.setInputFiles('input[name=files]', { name: 'light.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.check('input[name=shareable]');
  await page.getByRole('button', { name: 'Submit complaint' }).click();
  await expect(page.getByTestId('filed')).toBeVisible();

  await page.goto('/citizen/#mine');
  await page.getByTestId('mine-list').getByText('Broken streetlight near the temple').click();
  await expect(page.getByText('Files')).toBeVisible();
  await expect(page.getByRole('button', { name: /JPEG/ })).toBeVisible();
  await page.getByText('Who looked at my complaint').click();

  // A neighbour (another person) sees the shared problem and adds their voice.
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const p2 = await ctx2.newPage();
  await p2.goto('/citizen/#signin');
  await p2.getByRole('button', { name: 'English' }).click();
  await pickArea(p2);
  await p2.fill('input[name=mobile]', '9810077703');
  await p2.getByRole('button', { name: 'Send code' }).click();
  await p2.fill('input[name=otp]', await otpFor('9810077703'));
  await p2.getByRole('button', { name: 'Verify' }).click();
  await expect(p2.getByText('You have not filed any complaints yet.')).toBeVisible();
  await p2.goto('/citizen/#nearby');
  const item = p2.getByTestId('nearby-list').locator('li', { hasText: 'Broken streetlight near the temple' });
  await item.getByRole('button', { name: 'This affects me too' }).click();
  await expect(item.getByText('Your voice is added')).toBeVisible();
  await expect(item.getByText('1 people affected')).toBeVisible();
  await ctx2.close();

  // Privacy: consent choices save; SMS settings show.
  await page.goto('/citizen/#privacy');
  await expect(page.getByText('Privacy notice')).toBeVisible();
  await page.locator('#privacy').getByLabel('Party workers may contact me about problems in my area').check();
  await page.locator('#privacy').getByRole('button', { name: 'Save my choices' }).first().click();
  await expect(page.locator('#privacy').getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.locator('#privacy').getByLabel('Send me SMS updates')).toBeChecked();

  // Feedback about the platform, and the data trust charter.
  await page.locator('#feedback textarea').fill('The upload button is hard to find on small phones.');
  await page.locator('#feedback').getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('#feedback').getByText('Thank you. The platform team will reply here.')).toBeVisible();
  await expect(page.locator('#charter')).toContainText(/No sale/);
});

test('Phase 6+: receipt privacy export and crypto-shred erasure erase anonymous grievance text', async ({ page }) => {
  await page.goto('/citizen/');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByTestId('tab-file').click();
  await pickArea(page);
  await page.fill('input[name=subject]', 'Temporary drainage leak report');
  await page.fill('textarea[name=description]', 'Stagnant water behind dispensary.');
  await page.getByRole('button', { name: 'Submit complaint' }).click();
  await expect(page.getByTestId('filed')).toBeVisible();
  const receipt = (await page.getByTestId('receipt').textContent())!.trim();

  await page.goto('/citizen/#privacy');
  const receiptSection = page.locator('#privacy section.c-card', { hasText: 'Filed without your name?' });
  await receiptSection.locator('input').fill(receipt);
  await receiptSection.getByRole('button', { name: 'See what is held' }).click();
  await expect(receiptSection.locator('pre.c-pack')).toContainText('Stagnant water behind dispensary.');

  await receiptSection.getByRole('button', { name: 'Erase the complaint text and photos' }).click();
  await expect(receiptSection.locator('p.ok')).toContainText('Saved');

  await receiptSection.getByRole('button', { name: 'See what is held' }).click();
  await expect(receiptSection.locator('pre.c-pack')).toContainText('[erased at the request of the person who filed it]');
});

test('primary home page / serves tabbed public portal with departments/ministries, ground audit, transparency, emergency, whistleblower, privacy tabs, and staff console link', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('lang-toggle').click();

  for (const tid of [
    'tab-file', 'tab-mine', 'tab-forum', 'tab-polls', 'tab-ground', 'tab-works',
    'tab-accountability', 'tab-transparency', 'tab-emergency', 'tab-dropbox', 'tab-privacy'
  ]) {
    await expect(page.getByTestId(tid), `tab ${tid} visible on primary page`).toBeVisible();
  }

  // Theme switcher changes data-theme attribute dynamically
  await expect(page.getByTestId('theme-switcher')).toBeVisible();
  await page.getByTestId('theme-royal').click();
  await expect(page.locator('.c-page')).toHaveAttribute('data-theme', 'royal');
  await page.getByTestId('theme-midnight').click();
  await expect(page.locator('.c-page')).toHaveAttribute('data-theme', 'midnight');
  await page.getByTestId('theme-tricolor').click();
  await expect(page.locator('.c-page')).toHaveAttribute('data-theme', 'tricolor');

  // Default Complaints & Track tab
  await expect(page.locator('#area')).toBeVisible();
  await expect(page.locator('#file')).toBeVisible();
  await expect(page.locator('#track')).toBeVisible();
  await expect(page.getByTestId('entity-select')).toBeVisible();
  await expect(page.locator('select[name=subtype]')).toBeVisible();
  await expect(page.getByTestId('complainant-business')).toBeVisible();
  await expect(page.locator('input[name=frictionOccurred]')).toBeVisible();
  await expect(page.locator('footer a[href="/console/"]')).toBeVisible();

  // Switch across every top tab and verify panel content renders
  await page.getByTestId('tab-mine').click();
  await expect(page.locator('#mine')).toBeVisible();
  await expect(page.locator('#nearby')).toBeVisible();

  await page.getByTestId('tab-forum').click();
  await expect(page.locator('#forum')).toBeVisible();

  await page.getByTestId('tab-polls').click();
  await expect(page.locator('#polls')).toBeVisible();

  await page.getByTestId('tab-ground').click();
  await expect(page.locator('#ground')).toBeVisible();

  await page.getByTestId('tab-works').click();
  await expect(page.locator('#works')).toBeVisible();

  await page.getByTestId('tab-accountability').click();
  await expect(page.locator('#accountability')).toBeVisible();

  await page.getByTestId('tab-transparency').click();
  await expect(page.locator('#transparency h2')).toBeVisible();
  await expect(page.getByTestId('public-scorecard')).toBeVisible();

  await page.getByTestId('tab-emergency').click();
  await expect(page.locator('#emergency h2')).toBeVisible();

  await page.getByTestId('tab-dropbox').click();
  await expect(page.locator('#dropbox h2')).toBeVisible();

  await page.getByTestId('tab-privacy').click();
  await expect(page.locator('#privacy')).toBeVisible();
  await expect(page.locator('#feedback')).toBeVisible();
  await expect(page.locator('#charter')).toBeVisible();
});
