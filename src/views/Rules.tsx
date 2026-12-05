import type { FC } from 'hono/jsx';

const Example: FC<{ head: string[]; rows: string[][] }> = ({ head, rows }) => (
  <table class="mt-2 text-sm">
    <thead>
      <tr>
        {head.map((cell) => (
          <th>{cell}</th>
        ))}
      </tr>
    </thead>
    <tbody>
      {rows.map((row) => (
        <tr>
          {row.map((cell) => (
            <td>{cell}</td>
          ))}
        </tr>
      ))}
    </tbody>
  </table>
);

const weekRows = [
  ['Ravens', '3', 'Ravens gewinnen', '+3'],
  ['Ravens 🌟', '3', 'Ravens gewinnen', '+6'],
  ['Ravens', '3', 'Ravens verlieren', '-3'],
  ['Ravens 🌟', '3', 'Ravens verlieren', '-3'],
  ['Ravens', '3', 'Unentschieden', '0'],
  ['Ravens', '3', 'Ravens gewinnen, höchstens ein Drittel tippte so', '+4'],
  ['kein Tipp', '—', 'beliebig', '-1'],
];

const divisionRows = [
  ['Bills > Dolphins > Patriots > Jets', '7 + 1 + 1 + 1 + 5 = 15'],
  ['Bills > Patriots > Dolphins > Jets', '7 + 1 = 8'],
  ['Dolphins > Bills > Patriots > Jets', '1 + 1 = 2'],
  ['Jets > Patriots > Dolphins > Bills', '0'],
];

export const Rules: FC = () => (
  <article class="p-4">
    <h1 class="pb-4 text-xl font-bold">Regeln</h1>
    <p>
      Die Platzierung wird durch die erzielten Punkte bestimmt. Es gelten die
      folgenden Regeln bei der Punkteverteilung.
    </p>
    <section class="py-4 space-y-2">
      <h2 class="font-bold text-l">Reguläre Saison und Playoffs</h2>
      <p>Spiele müssen vor der offiziellen Startzeit getippt werden.</p>
      <ul class="pl-12 list-disc list-outside">
        <li>Pro Tipp können zwischen 1 und 5 Punkte gesetzt werden.</li>
        <li>Der Einsatz wird gutgeschrieben wenn das Team gewinnt.</li>
        <li>Der Einsatz wird abgezogen wenn das Team verliert.</li>
        <li>
          Bei Unentschieden werden Punkte weder abgezogen noch gutgeschrieben.
        </li>
        <li>
          Wird ein Spiel nicht getippt, wird ein Punkt abgezogen, unabhängig vom
          Ergebnis.
        </li>
        <li>
          Wenn ein Drittel oder weniger der Tipps korrekt waren, wird den
          richtigen Tipps ein Extrapunkt gutgeschrieben.
        </li>
        <li>
          Jeder Spieler kann wöchentlich einen Doppler (🌟) durch Klick auf das
          "@" setzen. Der Doppler verdoppelt gutgeschriebene Punkte bei einem
          korrekten Tipp.
        </li>
      </ul>
      <p>
        Tipps und Doppler werden erst mit dem OK-Button am Ende der Woche
        gespeichert. Solange etwas nicht gespeichert ist, steht neben dem
        OK-Button ein Hinweis.
      </p>
      <p>
        Es kann zu jeder Zeit die Anzahl der eingetragenen Tipps pro Team
        gesehen werden. Die Namen und der Einsatz der Spieler wird nach
        Spielbeginn angezeigt.
      </p>
      <details>
        <summary class="cursor-pointer">Beispiel</summary>
        <Example
          head={['Tipp', 'Einsatz', 'Ergebnis', 'Punkte']}
          rows={weekRows}
        />
      </details>
    </section>
    <section class="py-2">
      <h2 class="py-4 font-bold text-l">Divisions und Champion</h2>
      <p>
        Divisions und Champion müssen vor dem Start des ersten Saisonspiels
        getippt werden.
      </p>
      <ul class="py-2 pl-12 list-disc list-outside">
        <li>Ein korrekter Tipp auf den Sieger einer Division gibt 7 Punkte.</li>
        <li>
          Ein korrekter Tipp auf den zweiten, dritten und vierten Platz einer
          Division gibt jeweils 1 Punkt.
        </li>
        <li>
          Wenn eine Division komplett richtig getippt wurde, gibt es 5
          Extrapunkte.
        </li>
        <li>
          Ein korrekter Tipp vor der Saison auf den Champion gibt 20 Punkte.
        </li>
      </ul>
      <details>
        <summary class="cursor-pointer">Beispiel</summary>
        <p class="pt-2">
          Angenommen die Division endet mit Bills &gt; Dolphins &gt; Patriots
          &gt; Jets.
        </p>
        <Example head={['Tipp', 'Punkte']} rows={divisionRows} />
      </details>
    </section>
  </article>
);
