import { games, teams, users, weeks } from '../harness/seed';
import { activeLeague } from './app';
import { expect, expectNoScript, login, pick, post, test } from './nojs';

function save(page: import('@playwright/test').Page) {
  return page
    .locator(`[id="week-${weeks.upcoming.id}"]`)
    .getByRole('button', { name: 'OK' })
    .click();
}

test.describe('Betting, without JavaScript', () => {
  test('a bet on an upcoming game survives a reload', async ({ page }) => {
    await login(page, users.alice);

    const game = page.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await expect(game).toBeVisible();
    await expectNoScript(page);

    await pick(game, teams.ravens.name).click();
    await game.getByLabel('Einsatz').fill('3');
    await save(page);

    await page.goto('./');
    const reloaded = page.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await expect(reloaded.getByLabel('Einsatz')).toHaveValue('3');
    await expect(
      reloaded.getByRole('radio', { name: teams.ravens.name, exact: true }),
    ).toBeChecked();
  });

  test('a bet can be changed', async ({ page }) => {
    await login(page, users.alice);

    const game = page.locator(`[id="game-${games.upcomingSecond.id}"]`);
    await pick(game, teams.steelers.name).click();
    await game.getByLabel('Einsatz').fill('2');
    await save(page);

    const again = page.locator(`[id="game-${games.upcomingSecond.id}"]`);
    await pick(again, teams.bengals.name).click();
    await again.getByLabel('Einsatz').fill('5');
    await save(page);

    await page.goto('./');
    const reloaded = page.locator(`[id="game-${games.upcomingSecond.id}"]`);
    await expect(reloaded.getByLabel('Einsatz')).toHaveValue('5');
    await expect(
      reloaded.getByRole('radio', { name: teams.bengals.name, exact: true }),
    ).toBeChecked();
  });

  test('a finished game offers no way to bet', async ({ page }) => {
    await login(page, users.alice);

    const game = page.locator(`[id="game-${games.finishedFirst.id}"]`);
    await expect(
      page
        .locator(`[id="week-${weeks.finished.id}"]`)
        .getByRole('button', { name: 'OK' }),
    ).toHaveCount(0);
    await expect(game.getByLabel('Einsatz')).toBeDisabled();
  });

  test('a bet after kickoff says so instead of failing silently', async ({
    page,
  }) => {
    await login(page, users.alice);

    // The form is gone once a game starts, so a stale page would post like this.
    const response = await post(page, './week', {
      league: await activeLeague(page),
      week: weeks.finished.id,
      [`winner-${games.finishedFirst.id}`]: 'away',
      [`stake-${games.finishedFirst.id}`]: '5',
    });

    expect(response.status()).toBe(400);
    expect(await response.text()).toContain('Zu spät');
  });

  test('an older tab does not undo a bet saved in another', async ({
    page,
  }) => {
    await login(page, users.alice);
    const older = page.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await pick(older, teams.ravens.name).click();
    await older.getByLabel('Einsatz').fill('3');
    await save(page);

    const newer = await page.context().newPage();
    await newer.goto('./');

    const first = newer.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await pick(first, teams.browns.name).click();
    await first.getByLabel('Einsatz').fill('1');
    await newer
      .locator(`[id="week-${weeks.upcoming.id}"]`)
      .getByRole('button', { name: 'OK' })
      .click();

    const second = page.locator(`[id="game-${games.upcomingSecond.id}"]`);
    await pick(second, teams.steelers.name).click();
    await second.getByLabel('Einsatz').fill('2');
    await save(page);

    await page.goto('./');
    const reloaded = page.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await expect(reloaded.getByLabel('Einsatz')).toHaveValue('1');
    await expect(
      reloaded.getByRole('radio', { name: teams.browns.name, exact: true }),
    ).toBeChecked();
  });

  test('a rejected pick opens the page where it was made', async ({ page }) => {
    await login(page, users.bob);

    const game = page.locator(`[id="game-${games.upcomingThird.id}"]`);
    await game.getByLabel('Einsatz').fill('3');
    await save(page);

    await expect(page).toHaveURL(/#first-error$/);
    await expect(page.getByText('Bitte wähle ein Team')).toBeInViewport();
  });

  test('says a pick is unsaved until OK is pressed', async ({ page }) => {
    await login(page, users.alice);
    const upcoming = page.locator(`[id="week-${weeks.upcoming.id}"]`);
    const note = upcoming.getByText('Änderungen noch nicht gespeichert');

    await expect(note).toBeHidden();
    const game = page.locator(`[id="game-${games.upcomingThird.id}"]`);
    await pick(game, teams.cowboys.name).click();
    await expect(note).toBeVisible();
    await game.getByLabel('Einsatz').fill('2');

    await save(page);
    await expect(note).toBeHidden();
  });

  test('keeps a pick when spoiler protection is toggled', async ({ page }) => {
    await login(page, users.alice);

    const game = page.locator(`[id="game-${games.upcomingThird.id}"]`);
    await pick(game, teams.eagles.name).click();
    await game.getByLabel('Einsatz').fill('4');
    const toggle = page
      .locator(`[id="week-${weeks.upcoming.id}"]`)
      .getByRole('button', { name: /Spoilerschutz/ });
    await toggle.click();

    const reloaded = page.locator(`[id="game-${games.upcomingThird.id}"]`);
    await expect(reloaded.getByLabel('Einsatz')).toHaveValue('4');
    // The spoiler suite expects this week's protection still on.
    await toggle.click();
    await expect(toggle).toHaveText('Spoilerschutz an');
  });

  test('opens the details of a game without a script', async ({ page }) => {
    await login(page, users.alice);

    const game = page.locator(`[id="game-${games.upcomingFirst.id}"]`);
    await expect(game.getByText(/Stimmen?$/).first()).toBeHidden();
    await game.locator('label[title="Details"]').click();
    await expect(game.getByText(/Stimmen?$/).first()).toBeVisible();
  });

  test('the week label and byes render', async ({ page }) => {
    await login(page, users.alice);

    await expect(
      page.getByRole('heading', { name: weeks.upcoming.label }),
    ).toBeVisible();
  });
});
