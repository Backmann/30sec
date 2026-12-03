/**
 * Thirty real questions for the rehearsal, with what players actually type.
 *
 * The rehearsal used to fill its tournament with "Вопрос номер 7" and have
 * the bots answer "неверно-7-3". That exercises the plumbing and nothing
 * else: every wrong answer was unique, so grouping had nothing to group;
 * every right answer was character-identical, so automatic acceptance never
 * had to decide anything; and the host's load was an artefact of the script
 * rather than a measurement of the game.
 *
 * Each question here carries two lists:
 *
 *   same  — answers that MEAN the correct one. Some of them normalise to it
 *           and are taken automatically (case, ё, spacing, digits); others
 *           do not and need the host ("Фёдор Достоевский" against
 *           "Достоевский", "двенадцать" against "12"). That split is the
 *           thing worth measuring, and it cannot be guessed from the code.
 *
 *   wrong — plausible wrong answers, deliberately REPEATED across players.
 *           Two people both answering "Сидней" is one group and one decision,
 *           which is what the grouping exists for and what the old filler
 *           made impossible to see.
 *
 * The questions are general knowledge with short, unambiguous answers —
 * ones where a reasonable host would not have to think about whether an
 * answer counts. Anything contested (the longest river, the saltiest sea)
 * is deliberately absent: the rehearsal measures the machinery, and a
 * question people argue about would measure the argument.
 *
 * These are scaffolding, not library material: the rehearsal creates them
 * with theme 'TEST' and removes them afterwards. They are not a question
 * bank for a real tournament, though they would survive being promoted to
 * one if anybody wanted that.
 */

export const QUESTIONS = [
  {
    q: 'Какая планета Солнечной системы самая большая?',
    a: 'Юпитер',
    same: ['юпитер', 'ЮПИТЕР'],
    wrong: ['Сатурн', 'Сатурн', 'Нептун'],
  },
  {
    q: 'Сколько сторон у додекагона?',
    a: '12',
    same: ['12', 'двенадцать'],
    wrong: ['10', '10', '20'],
  },
  {
    q: 'Столица Австралии?',
    a: 'Канберра',
    same: ['канберра', 'Канберра'],
    wrong: ['Сидней', 'Сидней', 'Мельбурн'],
  },
  {
    q: 'Кто написал роман «Преступление и наказание»?',
    a: 'Достоевский',
    same: ['достоевский', 'Фёдор Достоевский', 'Федор Достоевский'],
    wrong: ['Толстой', 'Толстой', 'Тургенев'],
  },
  {
    q: 'Каким символом обозначается золото в таблице Менделеева?',
    a: 'Au',
    same: ['au', 'AU'],
    wrong: ['Ag', 'Ag', 'Gd'],
  },
  {
    q: 'В каком году человек впервые полетел в космос?',
    a: '1961',
    same: ['1961'],
    wrong: ['1957', '1969', '1969'],
  },
  {
    q: 'Сколько костей в теле взрослого человека?',
    a: '206',
    same: ['206'],
    wrong: ['201', '300', '300'],
  },
  {
    q: 'Столица Канады?',
    a: 'Оттава',
    same: ['оттава'],
    wrong: ['Торонто', 'Торонто', 'Монреаль'],
  },
  {
    q: 'Кто написал роман «Война и мир»?',
    a: 'Толстой',
    same: ['толстой', 'Лев Толстой'],
    wrong: ['Достоевский', 'Достоевский', 'Чехов'],
  },
  {
    q: 'Сколько минут в сутках?',
    a: '1440',
    same: ['1440', '1 440'],
    wrong: ['1400', '2400', '2400'],
  },
  {
    q: 'Какой газ преобладает в атмосфере Земли?',
    a: 'Азот',
    same: ['азот', 'АЗОТ'],
    wrong: ['Кислород', 'Кислород', 'Углекислый газ'],
  },
  {
    q: 'Столица Японии?',
    a: 'Токио',
    same: ['токио'],
    wrong: ['Киото', 'Киото', 'Осака'],
  },
  {
    q: 'Кто сформулировал три закона движения?',
    a: 'Ньютон',
    same: ['ньютон', 'Исаак Ньютон'],
    wrong: ['Эйнштейн', 'Галилей', 'Галилей'],
  },
  {
    q: 'Сколько струн у классической гитары?',
    a: '6',
    same: ['6', 'шесть'],
    wrong: ['7', '12', '12'],
  },
  {
    q: 'Самая высокая гора мира?',
    a: 'Эверест',
    same: ['эверест', 'Джомолунгма'],
    wrong: ['К2', 'К2', 'Килиманджаро'],
  },
  {
    q: 'Какой металл остаётся жидким при комнатной температуре?',
    a: 'Ртуть',
    same: ['ртуть', 'РТУТЬ'],
    wrong: ['Свинец', 'Свинец', 'Олово'],
  },
  {
    q: 'В каком городе стоит Эйфелева башня?',
    a: 'Париж',
    same: ['париж', 'в Париже'],
    wrong: ['Лион', 'Марсель', 'Марсель'],
  },
  {
    q: 'Сколько дней в високосном году?',
    a: '366',
    same: ['366'],
    wrong: ['365', '365', '367'],
  },
  {
    q: 'Кто первым ступил на Луну?',
    a: 'Армстронг',
    same: ['армстронг', 'Нил Армстронг'],
    wrong: ['Гагарин', 'Гагарин', 'Олдрин'],
  },
  {
    q: 'Какая река протекает через Лондон?',
    a: 'Темза',
    same: ['темза'],
    wrong: ['Сена', 'Сена', 'Дунай'],
  },
  {
    q: 'Сколько зубов у взрослого человека вместе с зубами мудрости?',
    a: '32',
    same: ['32'],
    wrong: ['28', '28', '30'],
  },
  {
    q: 'Самое крупное животное на Земле?',
    a: 'Синий кит',
    same: ['синий кит', 'голубой кит'],
    wrong: ['Слон', 'Слон', 'Кашалот'],
  },
  {
    q: 'Столица Бразилии?',
    a: 'Бразилиа',
    same: ['бразилиа'],
    wrong: ['Рио-де-Жанейро', 'Рио-де-Жанейро', 'Сан-Паулу'],
  },
  {
    q: 'Сколько цветов принято считать в радуге?',
    a: '7',
    same: ['7', 'семь'],
    wrong: ['6', '9', '9'],
  },
  {
    q: 'Кто написал «Гамлета»?',
    a: 'Шекспир',
    same: ['шекспир', 'Уильям Шекспир'],
    wrong: ['Марло', 'Байрон', 'Байрон'],
  },
  {
    q: 'Какой элемент обозначается символом O?',
    a: 'Кислород',
    same: ['кислород'],
    wrong: ['Осмий', 'Осмий', 'Олово'],
  },
  {
    q: 'Сколько игроков одной футбольной команды находится на поле?',
    a: '11',
    same: ['11', 'одиннадцать'],
    wrong: ['10', '10', '12'],
  },
  {
    q: 'В каком году закончилась Вторая мировая война?',
    a: '1945',
    same: ['1945'],
    wrong: ['1944', '1946', '1946'],
  },
  {
    q: 'Самая маленькая планета Солнечной системы?',
    a: 'Меркурий',
    same: ['меркурий'],
    wrong: ['Марс', 'Марс', 'Плутон'],
  },
  {
    q: 'Сколько букв в русском алфавите?',
    a: '33',
    same: ['33'],
    wrong: ['32', '32', '34'],
  },
];
