import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { GEO, USERS } from './support/users';

// Joao (Matriz, cerca STRICT). Tentativas recusadas nao geram NSR, entao
// nao disparam o debounce de 60s da batida valida que vem depois.
test.describe.configure({ mode: 'serial' });

let joaoPunchId = '';

test.describe('Batida web com cerca eletronica', () => {
  test.use({
    storageState: USERS.joao.storage,
    permissions: ['geolocation'],
  });

  test.describe('fora da cerca', () => {
    test.use({ geolocation: GEO.foraDaCerca });

    test('cerca STRICT recusa a batida no servidor', async ({ page }) => {
      await page.goto('/ponto');
      await expect(page.getByText(/Localização disponível/)).toBeVisible();
      await page.getByRole('button', { name: 'Registrar ponto', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Ver comprovante/ })).toHaveCount(0);
    });
  });

  test.describe('saiu da cerca com a tela aberta', () => {
    test.use({ geolocation: GEO.matriz });

    test('a batida usa a posição de agora, não a da abertura da tela', async ({ page, context }) => {
      await page.goto('/ponto');
      await expect(page.getByText(/Localização disponível/)).toBeVisible();
      await context.setGeolocation(GEO.foraDaCerca);
      // A tela aceita uma posição de até 15 s (maximumAge).
      await page.waitForTimeout(16_000);
      await page.getByRole('button', { name: 'Registrar ponto', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toContainText('Fora da cerca');
    });
  });

  test.describe('dentro da cerca', () => {
    test.use({ geolocation: GEO.matriz });

    test('registra batida com NSR e baixa o PDF oficial', async ({ page }) => {
      await page.goto('/ponto');
      await expect(page.getByText(/Localização disponível/)).toBeVisible();

      const punchResponse = page.waitForResponse(
        (r) => r.url().endsWith('/api/punches') && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Registrar ponto', exact: true }).click();
      const response = await punchResponse;
      expect(response.status()).toBeLessThan(300);
      const { receipt } = (await response.json()) as { receipt: { id: string; nsr: number; geofence_status: string } };
      expect(receipt.geofence_status).toBe('INSIDE');
      joaoPunchId = receipt.id;

      const nsrLabel = `NSR #${String(receipt.nsr).padStart(9, '0')}`;
      await expect(page.getByRole('heading', { name: nsrLabel })).toBeVisible();
      await expect(page.getByText('Dentro da área')).toBeVisible();

      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('link', { name: 'Baixar PDF oficial' }).click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toBe(
        `comprovante-ponto-nsr-${String(receipt.nsr).padStart(9, '0')}.pdf`,
      );
      const bytes = readFileSync(await download.path());
      expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(bytes.length).toBeGreaterThan(1000);
    });

    test('batida repetida em menos de 60s e recusada (debounce)', async ({ page }) => {
      await page.goto('/ponto');
      await expect(page.getByText(/Localização disponível/)).toBeVisible();
      await page.getByRole('button', { name: 'Registrar ponto', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
    });
  });
});

test.describe('Isolamento do comprovante', () => {
  test.use({ storageState: USERS.maria.storage });

  test('outro colaborador nao baixa o PDF da batida do Joao', async ({ page }) => {
    expect(joaoPunchId).not.toBe('');
    const res = await page.request.get(`/api/pdf/punch/${joaoPunchId}`);
    expect([403, 404]).toContain(res.status());
  });
});
