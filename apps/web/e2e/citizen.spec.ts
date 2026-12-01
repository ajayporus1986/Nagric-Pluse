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
  await page.getByTestId('tile-file').click();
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
  await page.fill('input[name=track]', receipt);
  await page.getByRole('button', { name: 'Check status' }).click();
  await expect(page.getByTestId('status-card')).toContainText('Handpump broken near the school');
  await expect(page.getByTestId('status-card')).toContainText('Received');

  // A wrong receipt gets the same "not found" as a non-existent one.
  await page.fill('input[name=track]', 'A'.repeat(43));
  await page.getByRole('button', { name: 'Check status' }).click();
  await expect(page.locator('[data-code="NP-INTAKE-0008"]')).toBeVisible();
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
  await expect(page.getByTestId('status-card')).toContainText('Received');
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
  await page.getByLabel('Party workers may contact me about problems in my area').check();
  await page.getByRole('button', { name: 'Save my choices' }).first().click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Send me SMS updates')).toBeChecked();

  // Feedback about the platform, and the data trust charter.
  await page.goto('/citizen/#feedback');
  await page.locator('textarea').fill('The upload button is hard to find on small phones.');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText('Thank you. The platform team will reply here.')).toBeVisible();
  await page.goto('/citizen/#charter');
  await expect(page.getByText(/No sale/)).toBeVisible();
});
