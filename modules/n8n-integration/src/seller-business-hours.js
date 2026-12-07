// MIRROR silmer-web packages/ui/src/lib/business.ts (change both together):
// Monday to Friday 9h-18h, Saturday 9h-12h, Sunday closed, America/Sao_Paulo.
// Brazil has had no daylight saving time since 2019, so the zone is a fixed
// UTC-3 here and the Code nodes need no Intl time zone data. `days` is keyed by
// the local weekday (0 Sunday ... 6 Saturday), as [opening, closing) hours.
// VND-L03: the national holidays of Brazil in 2026 and 2027 (local dates),
// with the movable ones from Easter (5/4/2026 and 28/3/2027): Carnival Monday
// and Tuesday, Good Friday and Corpus Christi. A holiday is a closed day.
// LIMITATION: state (ES) and municipal holidays are not covered, and the list
// must be extended before 2028; until then a 2028 holiday counts as a working
// day.
/** @type {{utcOffsetHours:number, days:Record<number, [number,number] | undefined>, label:string, holidays:string[]}} */
export const SELLER_BUSINESS_HOURS = {
  utcOffsetHours: -3,
  days: {
    1: [9, 18],
    2: [9, 18],
    3: [9, 18],
    4: [9, 18],
    5: [9, 18],
    6: [9, 12],
  },
  label: 'de segunda a sexta, das 9h às 18h, e sábado, das 9h às 12h',
  holidays: [
    // 2026
    '2026-01-01', // Confraternização Universal
    '2026-02-16', // Carnaval (segunda-feira)
    '2026-02-17', // Carnaval (terça-feira)
    '2026-04-03', // Sexta-feira Santa
    '2026-04-21', // Tiradentes
    '2026-05-01', // Dia do Trabalho
    '2026-06-04', // Corpus Christi
    '2026-09-07', // Independência
    '2026-10-12', // Nossa Senhora Aparecida
    '2026-11-02', // Finados
    '2026-11-15', // Proclamação da República
    '2026-11-20', // Consciência Negra
    '2026-12-25', // Natal
    // 2027
    '2027-01-01', // Confraternização Universal
    '2027-02-08', // Carnaval (segunda-feira)
    '2027-02-09', // Carnaval (terça-feira)
    '2027-03-26', // Sexta-feira Santa
    '2027-04-21', // Tiradentes
    '2027-05-01', // Dia do Trabalho
    '2027-05-27', // Corpus Christi
    '2027-09-07', // Independência
    '2027-10-12', // Nossa Senhora Aparecida
    '2027-11-02', // Finados
    '2027-11-15', // Proclamação da República
    '2027-11-20', // Consciência Negra
    '2027-12-25', // Natal
  ],
};
