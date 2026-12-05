import { describe, expect, it } from 'bun:test';
import { loadHTML, loadTXT } from './templates';

const link = 'https://nfl-tippspiel.de/tippspiel/verify?token=abc';

describe('the e-mail templates', () => {
  it('show a name as text, not as markup', async () => {
    const html = await loadHTML('verifyUser', {
      name: '<a href="https://phish.example">Konto sichern</a>',
      link,
    });

    expect(html).not.toContain('https://phish.example"');
    expect(html).toContain(
      'Hallo &lt;a href=&quot;https://phish.example&quot;&gt;Konto sichern&lt;/a&gt;,',
    );
  });

  it('keep a dollar sign in a name as written', async () => {
    const params = { name: "Kim $& $' $1", link };

    expect(await loadHTML('verifyUser', params)).toContain(
      'Hallo Kim $&amp; $&#x27; $1,',
    );
    expect(await loadTXT('verifyUser', params)).toContain(
      "Hallo Kim $& $' $1,",
    );
  });

  it('insert markup as given', async () => {
    const html = await loadHTML(
      'betReminder',
      { name: 'Kim', link, count: 'ein Spiel' },
      { list: '<li>DAL @ NYG</li>' },
    );

    expect(html).toContain('<li>DAL @ NYG</li>');
  });
});
