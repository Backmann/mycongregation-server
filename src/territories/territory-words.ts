import { SupportedLanguage } from '../common/i18n/supported-languages';

/**
 * The words of the territory notices, in the reader's language
 * (11 November 2026). A notice on a locked screen names the territory and
 * the day, never a person.
 */

/** «11 марта» */
export function dayMonth(dateISO: string, lang: SupportedLanguage): string {
  try {
    return new Intl.DateTimeFormat(lang, {
      day: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    }).format(new Date(`${dateISO}T12:00:00Z`));
  } catch {
    return dateISO;
  }
}

type Words = { title: string; body: string };

/** «11 марта 2025 г.» — a day of another year than this one. */
function dayMonthYear(dateISO: string, lang: SupportedLanguage): string {
  try {
    return new Intl.DateTimeFormat(lang, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${dateISO}T12:00:00Z`));
  } catch {
    return dateISO;
  }
}

/**
 * «Вам выдан участок T07 · вернуть до 11 марта». Given out on an earlier day
 * (4 December 2026): «У вас с 12 августа» first — the day the record keeps,
 * not the day it was written down.
 */
export function assignedWords(
  number: string,
  dueOn: string | null,
  lang: SupportedLanguage,
  since: { on: string; withYear: boolean } | null = null,
  /**
   * The day to return it is already behind (a correction of who holds it,
   * 7 December 2026): said so, not a day long gone.
   */
  overdue = false,
): Words {
  const due = dueOn ? dayMonth(dueOn, lang) : null;
  const from = since
    ? since.withYear
      ? dayMonthYear(since.on, lang)
      : dayMonth(since.on, lang)
    : null;
  switch (lang) {
    case 'en': {
      const rest = due
        ? `Return by ${due}. The map is under «Ministry → Territories».`
        : overdue
          ? 'The day to return it has passed — talk to the territory servant. The map is under «Ministry → Territories».'
          : 'The map is under «Ministry → Territories».';
      return {
        title: `Territory ${number} is yours`,
        body: from ? `Yours since ${from}. ${rest}` : rest,
      };
    }
    case 'de': {
      const rest = due
        ? `Zurück bis ${due}. Die Karte steht unter «Dienst → Gebiete».`
        : overdue
          ? 'Der Rückgabetermin ist vorbei — sprechen Sie mit dem Gebietsdiener. Die Karte steht unter «Dienst → Gebiete».'
          : 'Die Karte steht unter «Dienst → Gebiete».';
      return {
        title: `Gebiet ${number} ist Ihnen zugeteilt`,
        body: from ? `Bei Ihnen seit ${from}. ${rest}` : rest,
      };
    }
    default: {
      const rest = due
        ? `Вернуть до ${due}. Карта — в «Служение → Участки».`
        : overdue
          ? 'Срок возврата прошёл — договоритесь с ответственным за участки. Карта — в «Служение → Участки».'
          : 'Карта — в «Служение → Участки».';
      return {
        title: `Вам выдан участок ${number}`,
        body: from ? `У вас с ${from}. ${rest}` : rest,
      };
    }
  }
}

/**
 * The day to return a territory he holds came sooner (4 December 2026): the
 * territory servant moved the day it was given out back, and the term with
 * it.
 */
export function dueSoonerWords(
  number: string,
  dueOn: string,
  lang: SupportedLanguage,
): Words {
  const due = dayMonth(dueOn, lang);
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number}: an earlier day`,
        body: `Return by ${due}. The territory servant corrected the day it was given out.`,
      };
    case 'de':
      return {
        title: `Gebiet ${number}: früherer Termin`,
        body: `Zurück bis ${due}. Der Gebietsdiener hat das Ausgabedatum berichtigt.`,
      };
    default:
      return {
        title: `Участок ${number}: срок раньше`,
        body: `Вернуть до ${due}. Ответственный за участки исправил дату выдачи.`,
      };
  }
}

/**
 * The border of a territory he holds moved (13 November 2026): the map in
 * the app follows by itself, a paper map does not.
 */
export function outlineChangedWords(
  number: string,
  lang: SupportedLanguage,
): Words {
  switch (lang) {
    case 'en':
      return {
        title: `The boundary of territory ${number} changed`,
        body: 'The map in the app is already the new one. If you have a paper map, ask the territory servant for a new one.',
      };
    case 'de':
      return {
        title: `Die Grenze von Gebiet ${number} wurde geändert`,
        body: 'Die Karte in der App ist schon die neue. Wenn Sie eine Papierkarte haben, holen Sie sich beim Gebietsdiener eine neue.',
      };
    default:
      return {
        title: `Граница участка ${number} изменилась`,
        body: 'Карта в приложении уже новая. Если у вас бумажная карта — возьмите новую у ответственного за участки.',
      };
  }
}

/**
 * A publisher asks for a territory (17 November 2026) — to the territory
 * servant, his assistant and the service overseer. Names nobody on a locked
 * screen.
 */
export function askedWords(lang: SupportedLanguage): Words {
  switch (lang) {
    case 'en':
      return {
        title: 'A publisher asks for a territory',
        body: 'See «To do» in the territory desk.',
      };
    case 'de':
      return {
        title: 'Ein Verkündiger bittet um ein Gebiet',
        body: 'Siehe «Zu erledigen» bei Ausgabe und Rückgabe.',
      };
    default:
      return {
        title: 'Возвещатель просит участок',
        body: 'Смотрите «Нужно сделать» в «Выдаче и приёме».',
      };
  }
}

/** The keeper's «not now» to a request (17 November 2026). */
export function notNowWords(lang: SupportedLanguage): Words {
  switch (lang) {
    case 'en':
      return {
        title: 'No territory for now',
        body: 'The territory servant has no free personal territory at the moment. You can ask again later.',
      };
    case 'de':
      return {
        title: 'Zurzeit kein Gebiet',
        body: 'Der Gebietsdiener hat im Moment kein freies persönliches Gebiet. Sie können später wieder fragen.',
      };
    default:
      return {
        title: 'Пока нет свободного участка',
        body: 'У ответственного за участки сейчас нет свободного личного участка. Попросите позже ещё раз.',
      };
  }
}

/**
 * The territory he held was handed on to someone else (17 November 2026):
 * nothing more to do with it — the paper map goes back to the territory
 * servant. Names nobody.
 */
export function handedOnWords(number: string, lang: SupportedLanguage): Words {
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number} was handed on`,
        body: 'The territory servant gave it to another publisher. If you have its paper map, please give it back.',
      };
    case 'de':
      return {
        title: `Gebiet ${number} wurde weitergegeben`,
        body: 'Der Gebietsdiener hat es einem anderen Verkündiger gegeben. Wenn Sie die Papierkarte haben, geben Sie sie bitte zurück.',
      };
    default:
      return {
        title: `Участок ${number} передан другому`,
        body: 'Ответственный за участки передал его другому возвещателю. Если у вас бумажная карта, верните её, пожалуйста.',
      };
  }
}

/**
 * The day itself (13 November 2026): worked through — mark it; more time —
 * the holder may extend once, after that he asks the territory servant.
 */
export function dueTodayWords(
  number: string,
  extended: boolean,
  lang: SupportedLanguage,
): Words {
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number}: due today`,
        body: extended
          ? 'Worked through — mark it. Need more time — ask the territory servant.'
          : 'Worked through — mark it. Need more time — extend it once in the app.',
      };
    case 'de':
      return {
        title: `Gebiet ${number}: heute fällig`,
        body: extended
          ? 'Bearbeitet — bitte markieren. Mehr Zeit nötig — beim Gebietsdiener melden.'
          : 'Bearbeitet — bitte markieren. Mehr Zeit nötig — einmal in der App verlängern.',
      };
    default:
      return {
        title: `Участок ${number}: сегодня срок`,
        body: extended
          ? 'Пройден — отметьте. Нужно ещё время — скажите ответственному за участки.'
          : 'Пройден — отметьте. Нужно ещё время — продлите один раз в приложении.',
      };
  }
}

/** Two weeks before the day. */
export function dueSoonWords(
  number: string,
  dueOn: string,
  lang: SupportedLanguage,
): Words {
  const due = dayMonth(dueOn, lang);
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number}: two weeks left`,
        body: `Return by ${due}. Worked through — mark it; need more time — ask once in the app.`,
      };
    case 'de':
      return {
        title: `Gebiet ${number}: noch zwei Wochen`,
        body: `Zurück bis ${due}. Bearbeitet — bitte markieren; mehr Zeit nötig — einmal in der App verlängern.`,
      };
    default:
      return {
        title: `Участок ${number}: осталось две недели`,
        body: `Вернуть до ${due}. Пройден — отметьте; нужно ещё время — продлите один раз в приложении.`,
      };
  }
}

/**
 * For the territory servant: a holder who has left the congregation still
 * holds a territory. Says nothing of why.
 */
export function takeBackWords(number: string, lang: SupportedLanguage): Words {
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number}: take it back`,
        body: 'Its holder is no longer in the congregation. Mark the return under «Territories».',
      };
    case 'de':
      return {
        title: `Gebiet ${number}: zurücknehmen`,
        body: 'Der Inhaber ist nicht mehr in der Versammlung. Rückgabe unter «Gebiete» eintragen.',
      };
    default:
      return {
        title: `Участок ${number}: принять обратно`,
        body: 'Держатель больше не в собрании. Отметьте возврат в разделе «Участки».',
      };
  }
}

/**
 * Monday's word to the territory servant and his assistant (4 December 2026):
 * only what waits, each a count; never a name.
 */
export function weekWords(
  c: { overdue: number; left: number; reconcile: number; asking: number },
  lang: SupportedLanguage,
): Words {
  const parts = (labels: [string, string, string, string]): string =>
    [
      [c.overdue, labels[0]],
      [c.left, labels[1]],
      [c.reconcile, labels[2]],
      [c.asking, labels[3]],
    ]
      .filter(([n]) => (n as number) > 0)
      .map(([n, l]) => `${l as string} — ${n as number}`)
      .join(' · ');
  switch (lang) {
    case 'en':
      return {
        title: 'Territories this week',
        body: parts([
          'past their day',
          'holder has left',
          'to reconcile',
          'asking for one',
        ]),
      };
    case 'de':
      return {
        title: 'Gebiete diese Woche',
        body: parts([
          'Frist vorbei',
          'Inhaber weggezogen',
          'abzugleichen',
          'bitten um ein Gebiet',
        ]),
      };
    default:
      return {
        title: 'Участки на этой неделе',
        body: parts([
          'срок прошёл',
          'держатель выбыл',
          'ждут сверки',
          'просят участок',
        ]),
      };
  }
}

/** For the territory servant: a group's overseer changed. */
export function handOnWords(number: string, lang: SupportedLanguage): Words {
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number}: the group has a new overseer`,
        body: 'Hand the group territory on to him under «Territories».',
      };
    case 'de':
      return {
        title: `Gebiet ${number}: neuer Gruppenaufseher`,
        body: 'Das Gruppengebiet unter «Gebiete» an ihn weitergeben.',
      };
    default:
      return {
        title: `Участок ${number}: у группы новый ответственный`,
        body: 'Передайте ему участок группы в разделе «Участки».',
      };
  }
}

/** For the keepers and the service committee: addresses up for review. */
export function noCallReviewWords(
  count: number,
  lang: SupportedLanguage,
): Words {
  switch (lang) {
    case 'en':
      return {
        title: `«Do not call» addresses to review: ${count}`,
        body: 'Two years have passed. Keep them or remove them under «Territories».',
      };
    case 'de':
      return {
        title: `«Nicht besuchen»-Adressen zur Prüfung: ${count}`,
        body: 'Zwei Jahre sind vorbei. Unter «Gebiete» behalten oder entfernen.',
      };
    default:
      return {
        title: `Адреса «не посещать» на пересмотр: ${count}`,
        body: 'Прошло два года. Оставьте или снимите их в разделе «Участки».',
      };
  }
}

/**
 * A meeting the conductor had sent to a territory that is no longer his or
 * his group's (12 November 2026): it goes out without one until he picks
 * another.
 */
export function meetingDroppedWords(
  number: string,
  dateISO: string,
  lang: SupportedLanguage,
): Words {
  const day = dayMonth(dateISO, lang);
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number} taken off your meeting`,
        body: `It is no longer yours or your group's. Choose another for ${day} under «Ministry → Territories».`,
      };
    case 'de':
      return {
        title: `Gebiet ${number} vom Treffpunkt genommen`,
        body: `Es ist nicht mehr Ihres oder das Ihrer Gruppe. Wählen Sie für den ${day} ein anderes unter «Dienst → Gebiete».`,
      };
    default:
      return {
        title: `Участок ${number} снят со встречи`,
        body: `Он больше не у вас и не у вашей группы. Выберите другой на ${day} в «Служение → Участки».`,
      };
  }
}

/**
 * A removal undone (2 December 2026): the territory taken off a meeting a
 * moment ago is on it again. The conductor was told it was taken off.
 */
export function meetingBackWords(
  number: string,
  dateISO: string,
  lang: SupportedLanguage,
): Words {
  const day = dayMonth(dateISO, lang);
  switch (lang) {
    case 'en':
      return {
        title: `Territory ${number} is on your meeting again`,
        body: `The change was undone: ${day} goes to territory ${number} as before.`,
      };
    case 'de':
      return {
        title: `Gebiet ${number} wieder am Treffpunkt`,
        body: `Die Änderung wurde zurückgenommen: Am ${day} geht es wie vorher in Gebiet ${number}.`,
      };
    default:
      return {
        title: `Участок ${number} снова на встрече`,
        body: `Изменение отменили: ${day} — снова участок ${number}, как и было.`,
      };
  }
}
