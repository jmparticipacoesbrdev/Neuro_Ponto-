import { expect, test as setup } from '@playwright/test';
import { PASSWORD, USERS } from './support/users';

for (const [role, user] of Object.entries(USERS)) {
  setup(`login ${role}`, async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail').fill(user.email);
    await page.getByLabel('Senha').fill(PASSWORD);
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page).toHaveURL(role === 'hr' ? /\/painel$/ : /\/inicio$/);
    await page.context().storageState({ path: user.storage });
  });
}
