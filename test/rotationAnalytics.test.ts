import test from 'node:test';
import assert from 'node:assert/strict';
import {
    spanSeconds, rotationHour, weekdayOf, weekOf, listMonths, OPERATIONAL_HOURS, describe, createRotationAnalytics,
    forecastDaily, backtestForecast, projectMonth, forecastReport, forecastHistoryStart, hourProfile, peakHoursOf,
    reportDay, countOf, monthlyFromReports, monthlyFromRotations, combineMonthly, alertsBreakdown, reportDays, reportVolume,
    queryProblem, createQuery, MAX_SERIES, OTHER_KEY, listDays, addDays,
} from '../src/apiServises/rotationAnalytics/rotationAnalytics.lib.js';
import { analyticsQueryValidate, customQueryValidate, historyQueryValidate, forecastQueryValidate, MAX_ANALYTICS_DAYS } from '../src/apiServises/rotationAnalytics/rotationAnalytics.schema.js';

// ══════════════════════════════════════════════════════════════════════
// LA ANALÍTICA DE LAS ROTACIONES: qué se cuenta, qué se predice y qué se puede preguntar
// ══════════════════════════════════════════════════════════════════════
// Lo que se prueba es lo que un dueño no podría comprobar a ojo: que un pedido para llevar no infle las rotaciones,
// que una mesa de las 02:00 caiga en el día operativo de antes, que la predicción reproduzca la semana tal cual cuando
// la semana se repite, y que los informes rehechos no cuenten dos veces.

const OPC = { abortEarly: false, stripUnknown: true };
const LOCAL_A = '507f1f77bcf86cd799439011';
const LOCAL_B = '507f1f77bcf86cd799439012';

// rotation = «una rotación como la devuelve el cursor (lean)», con lo mínimo y lo que se le cambie
const rotation = (overrides: Record<string, unknown> = {}) => ({
    _id: Math.random().toString(16).slice(2),
    establishment: LOCAL_A,
    operationalDate: new Date('2026-11-30T00:00:00.000Z'),   // lunes
    date: new Date('2026-11-30T16:00:00.000Z'),
    tableNumber: '12',
    takeOut: false,
    status: 'closed',
    shift: 'day',
    hourOccupies: '12:00:00',
    hourFirstAttention: '12:02:00',
    breakUp: '13:00:00',
    tableCleaning: '13:03:00',
    process: [],
    touch: [],
    ...overrides,
});


test('una duración que pasa de medianoche da la vuelta, y una absurda se descarta', () => {
    assert.equal(spanSeconds('23:58:00', '00:03:00'), 300);
    assert.equal(spanSeconds('12:00:00', '12:00:30'), 30);
    assert.equal(spanSeconds('', '12:00:00'), null);
    assert.equal(spanSeconds('10:00:00', '17:00:01'), null, 'más de seis horas es una hora mal anotada');
});

test('la hora de una rotación: su Ocupa, o la toma de su primer pedido, o cuándo empezó (en Caracas)', () => {
    assert.equal(rotationHour({ hourOccupies: '21:15:00' }), 21);
    assert.equal(rotationHour({ hourOccupies: '', process: [{ orderTaking: '09:40:00' }] }), 9);
    // 16:00 UTC son las 12:00 en Caracas (UTC−4)
    assert.equal(rotationHour({ hourOccupies: '', process: [], date: '2026-11-30T16:00:00.000Z' }), 12);
});

test('los días de la semana empiezan el lunes, y las horas siguen el día operativo', () => {
    assert.equal(weekdayOf('2026-11-30'), 0);
    assert.equal(weekdayOf('2026-12-06'), 6);
    assert.equal(weekOf('2026-12-03'), '2026-11-30');
    assert.deepEqual(listMonths('2026-11-15', '2027-02-01'), ['2026-11', '2026-12', '2027-01', '2027-02']);
    assert.equal(OPERATIONAL_HOURS[0], 8);
    assert.equal(OPERATIONAL_HOURS[23], 7);
    assert.equal(OPERATIONAL_HOURS.length, 24);
});

test('describe da mediana y p90, no solo el promedio', () => {
    const summary = describe([60, 120, 180, 240, 3000]);
    assert.equal(summary.n, 5);
    assert.equal(summary.median, 180);
    assert.equal(summary.avg, 720);
    assert.equal(summary.max, 3000);
    assert.deepEqual(describe([]), { n: 0, avg: null, median: null, p90: null, min: null, max: null });
});


test('el tablero: un pedido para llevar no es una rotación, pero sus pedidos sí cuentan', () => {
    const analytics = createRotationAnalytics({ from: '2026-11-30', to: '2026-12-06' });
    analytics.add(rotation({ process: [{ dishType: 'PF', orderTaking: '12:05:00', markedReadyOnTablet: '12:20:00' }] }));
    analytics.add(rotation({ tableNumber: '#110', takeOut: true, hourOccupies: '', process: [{ dishType: 'PF', orderTaking: '12:10:00', markedReadyOnTablet: '12:22:00' }] }));
    const result = analytics.result();
    assert.equal(result.totals.rotations, 1);
    assert.equal(result.totals.takeOut, 1);
    assert.equal(result.totals.processes, 2);
    assert.equal(result.dishes[0].dishType, 'PF');
    assert.equal(result.dishes[0].processes, 2);
    assert.equal(result.dishes[0].preparation.median, 810);
    assert.equal(result.daily.length, 7, 'todos los días del rango, también los vacíos');
    assert.equal(result.daily[0].rotations, 1);
    assert.equal(result.daily[0].takeOut, 1);
});

test('el tablero: el mapa de calor va por día operativo y hora, y lo de fuera del rango no entra', () => {
    const analytics = createRotationAnalytics({ from: '2026-11-30', to: '2026-12-06' });
    // Una mesa de las 02:00 de la madrugada del sábado es del viernes (su operationalDate ya lo dice)
    analytics.add(rotation({ operationalDate: new Date('2026-12-04T00:00:00.000Z'), hourOccupies: '02:10:00' }));
    analytics.add(rotation({ operationalDate: new Date('2026-12-04T00:00:00.000Z'), hourOccupies: '02:40:00' }));
    analytics.add(rotation({ operationalDate: new Date('2026-12-05T00:00:00.000Z'), hourOccupies: '20:00:00' }));
    analytics.add(rotation({ operationalDate: new Date('2026-12-09T00:00:00.000Z') }));
    const result = analytics.result();
    assert.equal(result.totals.rotations, 3);
    assert.equal(result.heatmap[4][2], 2, 'viernes a las 02');
    assert.equal(result.heatmap[5][20], 1, 'sábado a las 20');
    assert.equal(result.peak.hour, 2);
    assert.equal(result.peak.weekday, 4);
    assert.equal(result.peak.day.day, '2026-12-04');
    assert.equal(result.weekdayAverage[4], 2, 'un solo viernes en el rango');
});

test('el tablero: primeros toques sobre las rotaciones, otros sobre los primeros, y demoras reportadas', () => {
    const analytics = createRotationAnalytics({ from: '2026-11-30', to: '2026-11-30' });
    analytics.add(rotation({ touch: [{ name: 'G1', hourTouch: '12:03:00' }, { name: 'G1', hourTouch: '12:30:00' }, { name: 'A2', hourTouch: '12:40:00' }], firstAttentionDelay: 'n1' }));
    analytics.add(rotation({ cleaningWarning: 'n2' }));
    analytics.add(rotation({ establishment: LOCAL_B, abandoned: { daysLate: 1 }, recovered: true }));
    const result = analytics.result();
    assert.equal(result.totals.firstTouches, 1);
    assert.equal(result.totals.otherTouches, 2);
    assert.equal(result.totals.firstTouchRate, 33.3);
    assert.equal(result.totals.otherTouchRate, 200, 'otros sobre los primeros: puede pasar del 100 %');
    assert.equal(result.incidents.totals.firstAttention, 1);
    assert.equal(result.incidents.totals.cleaningWarning, 1);
    assert.equal(result.incidents.totals.abandoned, 1);
    assert.equal(result.incidents.totals.recovered, 1);
    assert.equal(result.totals.delayRate, 33.3);
    assert.equal(result.managers[0].name, 'G1');
    assert.equal(result.managers[0].touches, 2);
    assert.equal(result.managers[0].rotations, 1);
    const [first, second] = result.establishments;
    assert.equal(first._id, LOCAL_A);
    assert.equal(first.rotations, 2);
    assert.equal(first.delayRate, 50);
    assert.equal(second._id, LOCAL_B);
    assert.equal(first.firstAttention.median, 120);
});


// weeklySeries = «una serie que repite la misma semana», empezando un lunes
const weeklySeries = (from: string, days: number, week: number[], growth = 0) =>
    listDays(from, addDays(from, days - 1)).map((day, index) => ({ day, value: week[weekdayOf(day)] + growth * index }));

test('la predicción necesita al menos dos semanas desde el primer día con algo', () => {
    const zeros = listDays('2026-10-01', '2026-11-30').map((day, index) => ({ day, value: index > 50 ? 10 : 0 }));
    const forecast = forecastDaily(zeros);
    assert.equal(forecast.available, false);
    assert.equal(forecast.reason, 'history');
    assert.equal(forecastDaily([{ day: '2026-11-30', value: 0 }]).reason, 'empty');
});

test('la predicción no se inventa nada si el local lleva dos semanas sin anotar', () => {
    const series = listDays('2026-09-01', '2026-11-30').map(day => ({ day, value: day < '2026-11-10' ? 30 : 0 }));
    const forecast = forecastDaily(series);
    assert.equal(forecast.available, false);
    assert.equal(forecast.reason, 'stale');
});

test('la predicción reproduce una semana que se repite, con el día cerrado en cero', () => {
    const week = [40, 42, 45, 50, 80, 120, 0];   // el domingo cierra
    const series = weeklySeries('2026-09-07', 84, week);
    const forecast = forecastDaily(series, { horizon: 7 });
    assert.equal(forecast.available, true);
    assert.equal(forecast.points.length, 7);
    assert.equal(forecast.points[0].day, addDays(series[series.length - 1].day, 1));
    for (const point of forecast.points) {
        const expected = week[weekdayOf(point.day)];
        assert.ok(Math.abs(point.value - expected) < 1, `${point.day}: ${point.value} ≈ ${expected}`);
        assert.ok(point.low <= point.value && point.value <= point.high);
    }
    const sunday = forecast.points.find(point => weekdayOf(point.day) === 6);
    assert.equal(sunday?.value, 0);
    assert.equal(sunday?.high, 0, 'un día que siempre cierra no tiene banda');
});

test('la predicción sigue una tendencia, amortiguada', () => {
    const series = weeklySeries('2026-09-07', 56, [50, 50, 50, 50, 50, 50, 50], 1);
    const forecast = forecastDaily(series, { horizon: 30 });
    assert.ok(forecast.trendPerWeek > 6 && forecast.trendPerWeek < 8, `tendencia ${forecast.trendPerWeek}`);
    const last = series[series.length - 1].value;
    assert.ok(forecast.points[0].value > last);
    // Amortiguada: a 30 días no sube 30, sube como mucho lo que suman 0,9 + 0,9² + …
    assert.ok(forecast.points[29].value < last + 10);
});

test('la prueba hacia atrás dice qué tal habría acertado', () => {
    const series = weeklySeries('2026-09-07', 84, [40, 42, 45, 50, 80, 120, 30]);
    const backtest = backtestForecast(series);
    assert.ok(backtest);
    assert.ok(backtest.accuracy > 98);
    assert.equal(backtest.days, 14);
    assert.equal(backtestForecast(series.slice(0, 20)), null, 'sin historia para esconder dos semanas');
});

test('el mes proyectado: lo pasado, hoy lo que más tenga, y lo que falta predicho', () => {
    const points = listDays('2026-12-04', '2026-12-31').map(day => ({ day, value: 10, low: 8, high: 12 }));
    const actual = new Map([['2026-12-01', 20], ['2026-12-02', 20], ['2026-12-03', 20], ['2026-12-04', 4]]);
    const month = projectMonth({ month: '2026-12', today: '2026-12-04', actual, points });
    assert.equal(month.actual, 64);
    assert.equal(month.elapsed, 3);
    assert.equal(month.projected, 60 + 10 + 27 * 10);
    assert.ok(month.low >= month.actual);
    assert.ok(month.high > month.projected);
});

test('el informe de predicción trae el mes en curso, el siguiente y el anterior', () => {
    const today = '2026-12-04';
    const start = forecastHistoryStart(today);
    assert.equal(start, '2026-09-11', 'doce semanas atrás, antes que el 1 de noviembre');
    const counts = new Map(listDays(start, today).map(day => [day, [40, 42, 45, 50, 80, 120, 30][weekdayOf(day)]]));
    const report = forecastReport({ today, start, counts, horizon: 14 });
    assert.equal(report.available, true);
    assert.equal(report.model.points.length, 14);
    assert.equal(report.model.points[0].day, today);
    assert.equal(report.month.month, '2026-12');
    assert.equal(report.nextMonth.month, '2027-01');
    assert.equal(report.previousMonth.month, '2026-11');
    assert.ok(report.nextMonth.projected > 1000);
    assert.equal(report.history[report.history.length - 1].partial, true);
});

test('las horas pico esperadas salen del reparto de ese día de la semana', () => {
    const counts = Array.from({ length: 7 }, () => new Array(24).fill(0));
    counts[5][13] = 30; counts[5][20] = 50; counts[5][21] = 20;
    const profile = hourProfile(counts);
    const peaks = peakHoursOf(profile[5], 100);
    assert.deepEqual(peaks.map(peak => peak.hour), [20, 13, 21]);
    assert.equal(peaks[0].expected, 50);
    assert.deepEqual(peakHoursOf(profile[0], 100), [], 'un día sin datos no tiene picos');
});


test('los informes: las dos formas de fecha, números en texto y el informe rehecho cuenta una vez', () => {
    assert.equal(reportDay('2026-03-05'), '2026-03-05');
    assert.equal(reportDay('03-05-2026'), '2026-03-05');
    assert.equal(reportDay('5/3/2026'), null);
    assert.equal(countOf('1,200'), 1200);
    assert.equal(countOf(null), 0);
    const entries = monthlyFromReports([
        { establishment: LOCAL_A, date: '2026-03-05', shift: 'day', salon: '40', bar: 3 },
        { establishment: LOCAL_A, date: '03-05-2026', shift: 'day', salon: 10, bar: 0 },    // el rehecho a medias
        { establishment: LOCAL_A, date: '2026-03-05', shift: 'night', salon: 20, bar: 0 },
        { establishment: LOCAL_B, date: '2025-12-31', shift: 'all', salon: 7, bar: 0 },
    ]);
    const combined = combineMonthly(entries);
    assert.deepEqual(combined.years, ['2025', '2026']);
    assert.equal(combined.total['2026'][2], 63);
    assert.equal(combined.reports['2026'][2], 2);
    assert.equal(combined.total['2025'][11], 7);
    assert.equal(combined.byEstablishment.length, 2);
});

test('el tablero cuenta las rotaciones de cada día desde el resumen de los informes', () => {
    const entries = reportDays([
        { establishment: LOCAL_A, date: '2026-12-01', shift: 'day', salon: '40', bar: 2 },
        { establishment: LOCAL_A, date: '12-01-2026', shift: 'day', salon: 9, bar: 0 },     // el rehecho a medias
        { establishment: LOCAL_A, date: '2026-12-01', shift: 'night', salon: 30, bar: 0 },
        { establishment: LOCAL_B, date: '2026-12-01', shift: 'all', salon: 10, bar: 0 },
        { establishment: LOCAL_A, date: '2026-12-03', shift: 'day', salon: 0, bar: 0 },     // informe sin mesas
        { establishment: LOCAL_A, date: '2026-11-29', shift: 'day', salon: 25, bar: 0 },    // periodo anterior
        { establishment: LOCAL_A, date: '2026-11-27', shift: 'day', salon: 99, bar: 0 },    // fuera de los dos
        { establishment: null, date: '2026-12-02', shift: 'day', salon: 50, bar: 0 },       // sin local
    ]);
    assert.equal(entries.length, 6, 'el rehecho cuenta una vez y el que no tiene local no cuenta');

    const days = ['2026-12-01', '2026-12-02', '2026-12-03'];
    const volume = reportVolume(entries, { days, previousFrom: '2026-11-28', previousTo: '2026-11-30' });
    assert.deepEqual(volume.daily, [82, null, 0], 'sin informe es null; un informe sin mesas es 0');
    assert.deepEqual(volume.reports, [3, 0, 1]);
    assert.equal(volume.rotations, 82);
    assert.equal(volume.activeDays, 1);
    assert.equal(volume.perActiveDay, 82);
    assert.deepEqual(volume.peakDay, { day: '2026-12-01', rotations: 82 });
    assert.deepEqual(volume.previous, { rotations: 25, activeDays: 1 });

    const day = reportVolume(entries, { days, previousFrom: '2026-11-28', previousTo: '2026-11-30', shift: 'day' });
    assert.deepEqual(day.daily, [42, null, 0], 'con turno no entra el nocturno ni el de turno único');
    assert.deepEqual(day.previous, { rotations: 25, activeDays: 1 });

    const empty = reportVolume([], { days });
    assert.deepEqual(empty.daily, [null, null, null]);
    assert.equal(empty.peakDay, null);
    assert.equal(empty.perActiveDay, null);
});

test('las rotaciones por mes se combinan igual que los informes', () => {
    const combined = combineMonthly(monthlyFromRotations([
        { establishment: LOCAL_A, year: 2026, month: 11, n: 300 },
        { establishment: LOCAL_B, year: 2026, month: 11, n: 100 },
        { establishment: LOCAL_B, year: 2026, month: 13, n: 999 },
    ]));
    assert.equal(combined.total['2026'][10], 400);
    assert.equal(combined.total['2026'].reduce((a: number, b: number) => a + b, 0), 400, 'un mes 13 no existe');
    assert.deepEqual(combined.reports, {});
});

test('las alertas se cuentan por categoría, alerta, local, día y hora', () => {
    const catalog = new Map([['m1', { name: 'Demora de primera atención', nameEn: 'First attention delay', category: 'delay' }]]);
    const breakdown = alertsBreakdown([
        { establishment: LOCAL_A, menuRef: 'm1', day: '2026-12-01', hour: 13, n: 3 },
        { establishment: LOCAL_B, menuRef: null, day: '2026-12-02', hour: 2, n: 1 },
        { establishment: LOCAL_B, menuRef: 'm1', day: '2026-12-20', hour: 2, n: 50 },   // fuera del rango
    ], catalog, { from: '2026-12-01', to: '2026-12-07' });
    assert.equal(breakdown.total, 4);
    assert.deepEqual(breakdown.categories, [{ category: 'delay', n: 3 }, { category: 'none', n: 1 }]);
    assert.equal(breakdown.alerts[0].nameEn, 'First attention delay');
    assert.equal(breakdown.hourly[13], 3);
    assert.equal(breakdown.daily.length, 7);
    assert.equal(breakdown.establishments[0]._id, LOCAL_A);
});


test('las consultas: combinaciones que no tienen sentido se rechazan con el porqué', () => {
    assert.equal(queryProblem({ metric: 'rotations', groupBy: 'weekday' }), null);
    assert.match(queryProblem({ metric: 'firstAttention', groupBy: 'dishType' }) ?? '', /plato/);
    assert.match(queryProblem({ metric: 'rotations', groupBy: 'manager' }) ?? '', /gerente/);
    assert.equal(queryProblem({ metric: 'touches', groupBy: 'manager' }), null);
    assert.match(queryProblem({ metric: 'rotations', groupBy: 'hour', splitBy: 'hour' }) ?? '', /lo mismo/);
    assert.match(queryProblem({ metric: 'rotations', groupBy: 'hour', stat: 'median' }) ?? '', /estadística/);
    assert.match(queryProblem({ metric: 'nada', groupBy: 'hour' }) ?? '', /medida/);
});

test('una consulta por día de la semana cuenta el total y el promedio por día con actividad', () => {
    const context = { from: '2026-11-30', to: '2026-12-13' };
    const query = createQuery({ metric: 'rotations', groupBy: 'weekday', stat: 'perDay' }, context);
    // Dos lunes: 3 mesas el primero, 1 el segundo; un pedido para llevar no cuenta
    query.add(rotation());
    query.add(rotation());
    query.add(rotation());
    query.add(rotation({ operationalDate: new Date('2026-12-07T00:00:00.000Z') }));
    query.add(rotation({ tableNumber: '#5', takeOut: true }));
    const result = query.result();
    assert.equal(result.rows.length, 7, 'los siete días, también los vacíos');
    assert.equal(result.rows[0].key, '0');
    assert.equal(result.rows[0].value, 2);
    assert.equal(result.rows[0].n, 4);
    assert.equal(result.rows[1].value, 0);
    assert.equal(result.takeOut, 'exclude');
});

test('una consulta de duraciones por local usa la mediana y pone los nombres', () => {
    const names = new Map([[LOCAL_A, 'Charlatam'], [LOCAL_B, 'Hummus Santiago']]);
    const query = createQuery({ metric: 'firstAttention', groupBy: 'establishment' }, { from: '2026-11-30', to: '2026-11-30', nameOf: (id: string) => names.get(id) ?? '' });
    query.add(rotation({ hourFirstAttention: '12:01:00' }));
    query.add(rotation({ hourFirstAttention: '12:03:00' }));
    query.add(rotation({ hourFirstAttention: '12:30:00' }));
    query.add(rotation({ establishment: LOCAL_B, hourFirstAttention: '' }));
    const result = query.result();
    assert.equal(result.stat, 'median');
    assert.equal(result.rows[0].label, 'Charlatam');
    assert.equal(result.rows[0].value, 180);
    assert.equal(result.rows[0].n, 3);
    assert.equal(result.rows[1].value, null, 'sin primera atención anotada no hay duración');
    assert.equal(result.rows[1].n, 0);
});

test('una consulta partida guarda las series más grandes y suma el resto en «Otros»', () => {
    const query = createQuery({ metric: 'processes', groupBy: 'shift', splitBy: 'dishType' }, { from: '2026-11-30', to: '2026-11-30' });
    const dishes = Array.from({ length: MAX_SERIES + 2 }, (_, index) => `Plato ${index}`);
    dishes.forEach((dishType, index) => {
        for (let count = 0; count <= dishes.length - index; count += 1) query.add(rotation({ process: [{ dishType, orderTaking: '12:00:00' }] }));
    });
    // Un pedido para llevar sí cuenta en los pedidos (takeOut automático)
    query.add(rotation({ tableNumber: '#9', takeOut: true, process: [{ dishType: 'Plato 0', orderTaking: '12:00:00' }] }));
    const result = query.result();
    assert.equal(result.takeOut, 'include');
    assert.equal(result.series.length, MAX_SERIES + 1);
    assert.equal(result.series[0].key, 'Plato 0');
    assert.equal(result.series[MAX_SERIES].key, OTHER_KEY);
    assert.equal(result.truncated.series, true);
    const total = result.series.reduce((sum: number, series: { values: number[] }) => sum + series.values[0], 0);
    assert.equal(total, result.rows[0].value, 'las series suman lo mismo que la fila');
});

test('partida por día de la semana trae los siete, también los que no tienen datos', () => {
    // 2026-11-30 es lunes y 2026-12-02 miércoles: el martes no tiene nada
    const query = createQuery({ metric: 'rotations', groupBy: 'hour', splitBy: 'weekday' }, { from: '2026-11-30', to: '2026-12-06' });
    query.add(rotation({ operationalDate: new Date('2026-11-30T00:00:00Z') }));
    query.add(rotation({ operationalDate: new Date('2026-12-02T00:00:00Z') }));
    const result = query.result();
    assert.deepEqual(result.series.map((series: { key: string }) => series.key), ['0', '1', '2', '3', '4', '5', '6']);
    assert.equal(result.series[1].n, 0);
    assert.equal(result.series[1].values.reduce((sum: number, value: number) => sum + value, 0), 0);
    assert.equal(result.truncated.series, false);
});

test('partida por hora, si no caben, se queda con las horas más fuertes en el orden del día', () => {
    const query = createQuery({ metric: 'rotations', groupBy: 'weekday', splitBy: 'hour' }, { from: '2026-11-30', to: '2026-11-30' });
    // Diez horas con algo; las de la noche (20 a 03) son las fuertes
    const hours: [string, number][] = [['09', 1], ['10', 1], ['20', 5], ['21', 6], ['22', 7], ['23', 6], ['00', 5], ['01', 4], ['02', 3], ['03', 2]];
    for (const [hour, count] of hours) for (let index = 0; index < count; index += 1) query.add(rotation({ hourOccupies: `${hour}:15:00` }));
    const result = query.result();
    assert.deepEqual(result.series.slice(0, MAX_SERIES).map((series: { key: string }) => series.key), ['20', '21', '22', '23', '0', '1', '2', '3']);
    assert.equal(result.series[MAX_SERIES].key, OTHER_KEY, 'las de la mañana van sumadas en «Otros»');
    assert.equal(result.series[MAX_SERIES].values[0], 2);
});

test('el filtro de horas da la vuelta a medianoche', () => {
    const query = createQuery({ metric: 'rotations', groupBy: 'hour', hourFrom: 22, hourTo: 2 }, { from: '2026-11-30', to: '2026-11-30' });
    for (const hourOccupies of ['21:59:00', '22:00:00', '23:30:00', '01:00:00', '02:59:00', '03:00:00']) query.add(rotation({ hourOccupies }));
    const result = query.result();
    assert.equal(result.total.value, 4);
    assert.equal(result.rows[0].key, '8', 'las horas van en el orden del día operativo');
});


test('la validación: rango en orden y con tope, y listas separadas por comas', async () => {
    const valid = await analyticsQueryValidate.validate({ establishments: `${LOCAL_A},${LOCAL_B}`, from: '2026-11-01', to: '2026-11-30' }, OPC);
    assert.deepEqual(valid.establishments, [LOCAL_A, LOCAL_B]);
    await assert.rejects(analyticsQueryValidate.validate({ from: '2026-11-30', to: '2026-11-01' }, OPC), /anterior/);
    await assert.rejects(analyticsQueryValidate.validate({ from: '2025-01-01', to: '2026-11-30' }, OPC), new RegExp(String(MAX_ANALYTICS_DAYS)));
    await assert.rejects(analyticsQueryValidate.validate({ establishments: 'nada' }, OPC), /ObjectId/);
    await assert.rejects(analyticsQueryValidate.validate({ from: '2026-02-30' }, OPC), /no existe/);
    const history = await historyQueryValidate.validate({ years: '2024,2025' }, OPC);
    assert.deepEqual(history.years, [2024, 2025]);
    const forecast = await forecastQueryValidate.validate({}, OPC);
    assert.equal(forecast.horizon, 14);
});

test('la validación de una consulta: piezas cerradas y sus valores por defecto', async () => {
    const valid = await customQueryValidate.validate({ metric: 'rotations', groupBy: 'hour', weekdays: '5,6', hourFrom: '12' }, OPC);
    assert.deepEqual(valid.weekdays, [5, 6]);
    assert.equal(valid.hourFrom, 12);
    assert.equal(valid.takeOut, 'auto');
    assert.equal(valid.limit, 25);
    await assert.rejects(customQueryValidate.validate({ metric: '$where', groupBy: 'hour' }, OPC), /medida/);
    await assert.rejects(customQueryValidate.validate({ metric: 'rotations', groupBy: 'hour', hourTo: '24' }, OPC), /0 a 23/);
});


test('los toques por turno: cada toque con el suyo (lo pone el servidor por su hora); sin él, el de su rotación', () => {
    const query = createQuery({ metric: 'touches', groupBy: 'shift' }, { from: '2026-11-30', to: '2026-11-30' });
    //  Una mesa diurna con un toque de antes del corte, uno de después y uno de antes de existir el campo
    query.add(rotation({ shift: 'day', touch: [{ name: 'G1', hourTouch: '16:55:00', shift: 'day' }, { name: 'A2', hourTouch: '17:10:00', shift: 'night' }, { name: 'G1', hourTouch: '16:40:00' }] }));
    query.add(rotation({ shift: 'night', hourOccupies: '19:00:00', touch: [{ name: 'G1', hourTouch: '19:05:00', shift: 'night' }] }));
    const result = query.result();
    const byKey = Object.fromEntries(result.rows.map((row: { key: string; value: number }) => [row.key, row.value]));
    assert.equal(byKey.day, 2, 'el de las 16:55 y el viejo, que toma el de su mesa');
    assert.equal(byKey.night, 2, 'el de las 17:10 cuenta de noche aunque su mesa sea diurna');

    //  Las rotaciones por turno siguen con el de la rotación
    const rotations = createQuery({ metric: 'rotations', groupBy: 'shift' }, { from: '2026-11-30', to: '2026-11-30' });
    rotations.add(rotation({ shift: 'day', touch: [{ name: 'A2', hourTouch: '17:10:00', shift: 'night' }] }));
    assert.deepEqual(rotations.result().rows.map((row: { key: string }) => row.key), ['day']);
});
