import { isTakeOutTable } from '../rotation/rotation.lib.js';
import { secondsOfClock, elapsedBetween } from '../shiftVerification/shiftVerification.lib.js';



// ══════════════════════════════════════════════════════════════════════
// LA ANALÍTICA DE LAS ROTACIONES — lo que no toca la base
// ══════════════════════════════════════════════════════════════════════
// La pestaña «Analítica» de insights365 (pedido del usuario, 2026-12-04): mapa de calor, horas pico, meses y años,
// comparativa entre locales, procesos, incidencias, predicciones y consultas a medida. El controlador recorre las
// rotaciones con un cursor y se las pasa una a una a estos acumuladores; aquí se cuenta todo, puro, para probarlo
// sin Mongo (test/rotationAnalytics.test.ts).
//
// LAS REGLAS DE CONTEO SON LAS DEL RESUMEN DEL LOBBY Y DEL INFORME (summaryOfRotations, en rotation.lib.js):
//   - un pedido para llevar (mesa '#110') no es una rotación: se cuenta aparte, como `takeOut`;
//   - primer toque = rotación con algún toque; otros = los que vienen después del primero (se miden sobre los primeros);
//   - demoras = las REPORTADAS (la novedad apuntada en la rotación o en el pedido), no las calculadas.
//
// LAS DURACIONES salen de restar dos horas 'HH:MM:SS' (elapsedBetween): una que pasa de medianoche da la vuelta. Una
// de más de MAX_SPAN_SECONDS es una hora mal anotada, no una mesa de siete horas, y se descarta en vez de arrastrar
// el promedio.
//
// LOS DÍAS son días operativos (08:00 a 07:00 en America/Caracas), guardados como medianoche UTC en
// `operationalDate`: una mesa de las 02:00 del sábado es del viernes. Las semanas empiezan el lunes y el día de la
// semana va de 0 (lunes) a 6 (domingo).



// ── DÍAS, SEMANAS Y MESES ─────────────────────────────────────────────

const DAY_MS = 86_400_000;

// REPORT_TZ = «la zona de los días operativos», la de dvrFailure.lib.ts
export const REPORT_TZ = 'America/Caracas';

// dayKey = «el día AAAA-MM-DD de una fecha guardada como medianoche UTC» (operationalDate), o null si no es fecha
export const dayKey = (value) => {
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const dayDate = (day) => new Date(`${day}T00:00:00.000Z`);

// addDays = «el día que queda n días después» (n negativo: antes)
export const addDays = (day, n) => dayKey(new Date(dayDate(day).getTime() + n * DAY_MS));

// listDays = «todos los días de from a to», los dos incluidos
export function listDays(from, to) {
    const days = [];
    for (let time = dayDate(from).getTime(), end = dayDate(to).getTime(); time <= end; time += DAY_MS) days.push(dayKey(new Date(time)));
    return days;
}

// weekdayOf = «el día de la semana», 0 lunes … 6 domingo
export const weekdayOf = (day) => (dayDate(day).getUTCDay() + 6) % 7;

// weekOf = «el lunes de su semana»: la clave de la semana
export const weekOf = (day) => addDays(day, -weekdayOf(day));

// monthOf = «el mes AAAA-MM»
export const monthOf = (day) => day.slice(0, 7);

// listMonths = «los meses AAAA-MM de from a to»
export function listMonths(from, to) {
    const months = [];
    let [year, month] = from.slice(0, 7).split('-').map(Number);
    const [lastYear, lastMonth] = to.slice(0, 7).split('-').map(Number);
    while (year < lastYear || (year === lastYear && month <= lastMonth)) {
        months.push(`${year}-${String(month).padStart(2, '0')}`);
        month += 1;
        if (month > 12) { month = 1; year += 1; }
    }
    return months;
}

// daysInMonth = «cuántos días tiene el mes AAAA-MM»
export const daysInMonth = (month) => {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number, 0)).getUTCDate();
};

// OPERATIONAL_HOURS = «las horas en el orden del día operativo»: de las 08 a las 07 del día siguiente
export const OPERATIONAL_HOURS = [...Array.from({ length: 16 }, (_, index) => index + 8), ...Array.from({ length: 8 }, (_, index) => index)];



// ── HORAS Y DURACIONES ────────────────────────────────────────────────

// MAX_SPAN_SECONDS = «la duración más larga que se cree»: más es una hora mal anotada
export const MAX_SPAN_SECONDS = 6 * 3600;

// spanSeconds = «de una hora 'HH:MM:SS' a otra, en segundos», o null si falta alguna o no se cree (MAX_SPAN_SECONDS)
export const spanSeconds = (from, to) => {
    const span = elapsedBetween(from, to);
    return span === null || span > MAX_SPAN_SECONDS ? null : span;
};

// hourOfClock = «la hora 0–23 de un 'HH:MM:SS'», o null
export const hourOfClock = (value) => {
    const seconds = secondsOfClock(value);
    return seconds === null || seconds >= 86_400 ? null : Math.floor(seconds / 3600);
};

const CARACAS_HOUR = new Intl.DateTimeFormat('en-GB', { timeZone: REPORT_TZ, hour: '2-digit', hourCycle: 'h23' });

// hourOfInstant = «la hora 0–23 de un instante, en Caracas», o null
export const hourOfInstant = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const hour = Number(CARACAS_HOUR.format(date));
    return Number.isInteger(hour) ? hour % 24 : null;
};

// isTable = «es una mesa de verdad, no un pedido para llevar»
export const isTable = (rotation) => !(rotation?.takeOut || isTakeOutTable(rotation?.tableNumber));

// rotationHour = «a qué hora fue la rotación»: su Ocupa; un pedido para llevar no tiene, y va con la toma de su primer
// pedido; sin nada de eso, la hora en que empezó (date)
export const rotationHour = (rotation) =>
    hourOfClock(rotation?.hourOccupies)
    ?? hourOfClock(rotation?.process?.[0]?.orderTaking)
    ?? hourOfInstant(rotation?.date);



// ── ESTADÍSTICA ───────────────────────────────────────────────────────

// quantile = «el cuantil q (0–1) de una lista YA ORDENADA», con interpolación lineal
export function quantile(sorted, q) {
    if (!sorted.length) return null;
    const position = (sorted.length - 1) * q;
    const below = Math.floor(position);
    const above = Math.ceil(position);
    return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

// describe = «el resumen de unas duraciones en segundos»: cuántas, promedio, mediana, p90, mínima y máxima (enteros)
export function describe(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    const n = sorted.length;
    if (!n) return { n: 0, avg: null, median: null, p90: null, min: null, max: null };
    const total = sorted.reduce((sum, value) => sum + value, 0);
    return {
        n,
        avg: Math.round(total / n),
        median: Math.round(quantile(sorted, 0.5)),
        p90: Math.round(quantile(sorted, 0.9)),
        min: sorted[0],
        max: sorted[n - 1],
    };
}

// percent = «part de whole en %», con un decimal; null si no hay sobre qué
export const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

const round1 = (value) => Math.round(value * 10) / 10;
const round2 = (value) => Math.round(value * 100) / 100;
const sum = (values) => values.reduce((total, value) => total + value, 0);
const mean = (values) => (values.length ? sum(values) / values.length : 0);



// ══════════════════════════════════════════════════════════════════════
// EL TABLERO: todo lo de un rango de días en una sola pasada
// ══════════════════════════════════════════════════════════════════════
// createRotationAnalytics({ from, to }) devuelve { add(rotation), result() }. add recibe las rotaciones `lean` con las
// horas, los pedidos, los toques y las referencias a sus novedades (ANALYTICS_FIELDS, en el controlador). result()
// devuelve lo que pinta la pestaña: totales, la serie por día, el mapa de calor, las duraciones, cada local, cada
// plato, las incidencias, las mesas y los gerentes con más toques.

// TOP_DISHES, TOP_TABLES, TOP_MANAGERS = «cuántos se devuelven, de más a menos»
const TOP_DISHES = 40;
const TOP_TABLES = 20;
const TOP_MANAGERS = 20;

const emptyIncidents = () => ({ firstAttention: 0, cleaning: 0, preparation: 0, earlyMark: 0, firstAttentionWarning: 0, cleaningWarning: 0 });

// localAccumulator = «lo que se va sumando de un local»
const localAccumulator = (id, days) => ({
    id,
    rotations: 0,
    takeOut: 0,
    processes: 0,
    touches: 0,
    firstTouches: 0,
    recovered: 0,
    abandoned: 0,
    delayedRotations: 0,
    activeDays: new Set(),
    daily: new Array(days).fill(0),
    hours: new Array(24).fill(0),
    durations: { firstAttention: [], cleaning: [], occupancy: [], preparation: [] },
    incidents: emptyIncidents(),
});

// brief = «el resumen corto de unas duraciones», para las filas de la comparativa
const brief = (values) => {
    const { n, avg, median, p90 } = describe(values);
    return { n, avg, median, p90 };
};

// peakOf = «el índice del valor más alto», o null si todo es cero
const peakOf = (values) => {
    let best = null;
    values.forEach((value, index) => { if (value > 0 && (best === null || value > values[best])) best = index; });
    return best;
};

export function createRotationAnalytics({ from, to }) {
    const days = listDays(from, to);
    const dayIndex = new Map(days.map((day, index) => [day, index]));

    const daily = days.map(day => ({ day, rotations: 0, takeOut: 0 }));
    const incidentsDaily = days.map(day => ({ day, ...emptyIncidents() }));
    const heatmap = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const locals = new Map();
    const dishes = new Map();
    const tables = new Map();
    const managers = new Map();
    const shifts = { day: 0, night: 0, none: 0 };
    const durations = { firstAttention: [], cleaning: [], occupancy: [] };
    const stages = { preparation: [], kitchen: [], delivery: [], total: [] };
    const incidents = { ...emptyIncidents(), abandoned: 0, recovered: 0 };
    const totals = { rotations: 0, takeOut: 0, processes: 0, touches: 0, firstTouches: 0, open: 0, delayedRotations: 0 };
    const activeDays = new Set();

    function add(rotation) {
        const day = dayKey(rotation?.operationalDate);
        const index = dayIndex.get(day);
        if (index === undefined) return;

        const id = String(rotation.establishment);
        const local = locals.get(id) ?? localAccumulator(id, days.length);
        locals.set(id, local);
        const table = isTable(rotation);

        // ── Los pedidos: de una mesa o de un pedido para llevar, cuentan igual
        for (const process of rotation.process ?? []) {
            totals.processes += 1;
            local.processes += 1;
            const preparation = spanSeconds(process.orderTaking, process.markedReadyOnTablet);
            const kitchen = spanSeconds(process.orderTaking, process.readyInTheKitchen);
            const delivery = spanSeconds(process.readyInTheKitchen, process.dishDelivery);
            const total = spanSeconds(process.orderTaking, process.dishDelivery);
            if (preparation !== null) { stages.preparation.push(preparation); local.durations.preparation.push(preparation); }
            if (kitchen !== null) stages.kitchen.push(kitchen);
            if (delivery !== null) stages.delivery.push(delivery);
            if (total !== null) stages.total.push(total);

            const name = String(process.dishType ?? '').trim() || '—';
            const dish = dishes.get(name) ?? { dishType: name, processes: 0, preparation: [], kitchen: [], delivery: [], total: [], preparationDelays: 0, earlyMarks: 0 };
            dish.processes += 1;
            if (preparation !== null) dish.preparation.push(preparation);
            if (kitchen !== null) dish.kitchen.push(kitchen);
            if (delivery !== null) dish.delivery.push(delivery);
            if (total !== null) dish.total.push(total);
            if (process.preparationDelay) {
                dish.preparationDelays += 1;
                incidents.preparation += 1;
                local.incidents.preparation += 1;
                incidentsDaily[index].preparation += 1;
            }
            if (process.earlyMarkDelay) {
                dish.earlyMarks += 1;
                incidents.earlyMark += 1;
                local.incidents.earlyMark += 1;
                incidentsDaily[index].earlyMark += 1;
            }
            dishes.set(name, dish);
        }

        if (!table) {
            totals.takeOut += 1;
            local.takeOut += 1;
            daily[index].takeOut += 1;
            return;
        }

        // ── Una mesa: la rotación de verdad
        totals.rotations += 1;
        local.rotations += 1;
        local.daily[index] += 1;
        local.activeDays.add(day);
        activeDays.add(day);
        daily[index].rotations += 1;
        if (rotation.status === 'open') totals.open += 1;

        const hour = rotationHour(rotation);
        if (hour !== null) {
            heatmap[weekdayOf(day)][hour] += 1;
            local.hours[hour] += 1;
        }
        shifts[rotation.shift === 'day' || rotation.shift === 'night' ? rotation.shift : 'none'] += 1;

        const firstAttention = spanSeconds(rotation.hourOccupies, rotation.hourFirstAttention);
        const cleaning = spanSeconds(rotation.breakUp, rotation.tableCleaning);
        const occupancy = spanSeconds(rotation.hourOccupies, rotation.breakUp);
        if (firstAttention !== null) { durations.firstAttention.push(firstAttention); local.durations.firstAttention.push(firstAttention); }
        if (cleaning !== null) { durations.cleaning.push(cleaning); local.durations.cleaning.push(cleaning); }
        if (occupancy !== null) { durations.occupancy.push(occupancy); local.durations.occupancy.push(occupancy); }

        const touches = rotation.touch?.length ?? 0;
        totals.touches += touches;
        local.touches += touches;
        if (touches > 0) { totals.firstTouches += 1; local.firstTouches += 1; }
        for (const touch of rotation.touch ?? []) {
            const name = String(touch?.name ?? '').trim() || '—';
            const key = `${id}|${name}`;
            const manager = managers.get(key) ?? { establishment: id, name, touches: 0, rotations: new Set() };
            manager.touches += 1;
            manager.rotations.add(String(rotation._id ?? rotation.clientId ?? ''));
            managers.set(key, manager);
        }

        const tableKey = `${id}|${String(rotation.tableNumber ?? '').trim()}`;
        const tableRow = tables.get(tableKey) ?? { establishment: id, table: String(rotation.tableNumber ?? '').trim(), rotations: 0, occupancy: [] };
        tableRow.rotations += 1;
        if (occupancy !== null) tableRow.occupancy.push(occupancy);
        tables.set(tableKey, tableRow);

        // ── Las incidencias de la mesa
        const delayed = Boolean(rotation.firstAttentionDelay || rotation.cleaningDelay);
        if (delayed) { totals.delayedRotations += 1; local.delayedRotations += 1; }
        for (const [field, kind] of [['firstAttentionDelay', 'firstAttention'], ['cleaningDelay', 'cleaning'], ['firstAttentionWarning', 'firstAttentionWarning'], ['cleaningWarning', 'cleaningWarning']]) {
            if (!rotation[field]) continue;
            incidents[kind] += 1;
            local.incidents[kind] += 1;
            incidentsDaily[index][kind] += 1;
        }
        if (rotation.abandoned) { incidents.abandoned += 1; local.abandoned += 1; }
        if (rotation.recovered) { incidents.recovered += 1; local.recovered += 1; }
    }

    function result() {
        const weekdayDays = new Array(7).fill(0);
        days.forEach(day => { weekdayDays[weekdayOf(day)] += 1; });
        const hourly = new Array(24).fill(0);
        const weekday = new Array(7).fill(0);
        heatmap.forEach((row, w) => row.forEach((value, hour) => { hourly[hour] += value; weekday[w] += value; }));
        const peakDay = daily.reduce((best, item) => (item.rotations > (best?.rotations ?? 0) ? item : best), null);

        const establishments = [...locals.values()].map(local => {
            const active = local.activeDays.size;
            return {
                _id: local.id,
                rotations: local.rotations,
                takeOut: local.takeOut,
                processes: local.processes,
                activeDays: active,
                perActiveDay: active ? round1(local.rotations / active) : null,
                daily: local.daily,
                firstAttention: brief(local.durations.firstAttention),
                cleaning: brief(local.durations.cleaning),
                occupancy: brief(local.durations.occupancy),
                preparation: brief(local.durations.preparation),
                processesPerRotation: local.rotations ? round2(local.processes / local.rotations) : null,
                touches: local.touches,
                touchesPerRotation: local.rotations ? round2(local.touches / local.rotations) : null,
                firstTouchRate: percent(local.firstTouches, local.rotations),
                otherTouchRate: percent(local.touches - local.firstTouches, local.firstTouches),
                incidents: local.incidents,
                delayRate: percent(local.delayedRotations, local.rotations),
                abandoned: local.abandoned,
                recovered: local.recovered,
                peakHour: peakOf(local.hours),
            };
        }).sort((a, b) => b.rotations - a.rotations);

        return {
            from,
            to,
            days: days.length,
            totals: {
                ...totals,
                otherTouches: totals.touches - totals.firstTouches,
                activeDays: activeDays.size,
                perDay: days.length ? round1(totals.rotations / days.length) : 0,
                perActiveDay: activeDays.size ? round1(totals.rotations / activeDays.size) : null,
                firstTouchRate: percent(totals.firstTouches, totals.rotations),
                otherTouchRate: percent(totals.touches - totals.firstTouches, totals.firstTouches),
                processesPerRotation: totals.rotations ? round2(totals.processes / totals.rotations) : null,
                delayRate: percent(totals.delayedRotations, totals.rotations),
            },
            daily,
            heatmap,
            hourly,
            weekday,
            // weekdayAverage = «rotaciones de un lunes cualquiera del rango»: lo del lunes entre los lunes que tiene
            weekdayAverage: weekday.map((value, w) => (weekdayDays[w] ? round1(value / weekdayDays[w]) : null)),
            peak: { hour: peakOf(hourly), weekday: peakOf(weekday), day: peakDay ? { day: peakDay.day, rotations: peakDay.rotations } : null },
            shifts,
            durations: {
                firstAttention: describe(durations.firstAttention),
                cleaning: describe(durations.cleaning),
                occupancy: describe(durations.occupancy),
            },
            stages: {
                preparation: describe(stages.preparation),
                kitchen: describe(stages.kitchen),
                delivery: describe(stages.delivery),
                total: describe(stages.total),
            },
            dishes: [...dishes.values()]
                .sort((a, b) => b.processes - a.processes)
                .slice(0, TOP_DISHES)
                .map(dish => ({
                    dishType: dish.dishType,
                    processes: dish.processes,
                    preparation: brief(dish.preparation),
                    kitchen: brief(dish.kitchen),
                    delivery: brief(dish.delivery),
                    total: brief(dish.total),
                    preparationDelays: dish.preparationDelays,
                    earlyMarks: dish.earlyMarks,
                    preparationDelayRate: percent(dish.preparationDelays, dish.processes),
                })),
            incidents: {
                totals: incidents,
                rates: {
                    firstAttention: percent(incidents.firstAttention, totals.rotations),
                    cleaning: percent(incidents.cleaning, totals.rotations),
                    preparation: percent(incidents.preparation, totals.processes),
                    earlyMark: percent(incidents.earlyMark, totals.processes),
                },
                daily: incidentsDaily,
            },
            establishments,
            tables: [...tables.values()]
                .sort((a, b) => b.rotations - a.rotations)
                .slice(0, TOP_TABLES)
                .map(row => ({ establishment: row.establishment, table: row.table, rotations: row.rotations, occupancy: brief(row.occupancy) })),
            managers: [...managers.values()]
                .sort((a, b) => b.touches - a.touches)
                .slice(0, TOP_MANAGERS)
                .map(row => ({ establishment: row.establishment, name: row.name, touches: row.touches, rotations: row.rotations.size })),
        };
    }

    return { add, result };
}



// ══════════════════════════════════════════════════════════════════════
// LAS PREDICCIONES
// ══════════════════════════════════════════════════════════════════════
// Un modelo pequeño y explicable, no una caja negra: cada día de la semana tiene su peso (un sábado no es un martes),
// y encima va una tendencia lineal AMORTIGUADA (cada día pesa un 10 % menos que el anterior, así una racha no se
// proyecta al infinito). Se ajusta con las últimas FORECAST_WINDOW días completos —hoy no, que va a medias— y la
// banda es el 80 % de los residuos del ajuste, que se abre con el horizonte.
// Los días en cero del principio no cuentan: son de antes de que el local usara Mesas, no días cerrados. Un día de la
// semana que siempre está en cero (el local cierra) se predice en cero, sin banda.
// La precisión se dice, no se supone: backtestForecast esconde las últimas dos semanas, las predice con lo de antes y
// compara (WAPE: el error absoluto sobre lo que pasó).

export const FORECAST_MIN_DAYS = 14;
export const FORECAST_WINDOW = 56;
const DAMPING = 0.9;
const Z80 = 1.2816;

// linearFit = «la recta de mínimos cuadrados» { intercept, slope }; con un solo punto, plana
export function linearFit(xs, ys) {
    const n = xs.length;
    if (n === 0) return { intercept: 0, slope: 0 };
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let den = 0;
    for (let index = 0; index < n; index += 1) {
        num += (xs[index] - mx) * (ys[index] - my);
        den += (xs[index] - mx) ** 2;
    }
    const slope = den > 0 ? num / den : 0;
    return { intercept: my - slope * mx, slope };
}

// weekdayFactors = «cuánto pesa cada día de la semana»: 1,4 un sábado fuerte, 0 un día cerrado. Cada día se mide
// contra la media de SU semana (la media móvil centrada de 7 días), no contra la de todo el periodo: con una tendencia,
// el último día de cada semana saldría «fuerte» solo por llegar el último. Los pesos se escalan para promediar 1.
// Sin semanas completas alrededor (menos de 7 días) se mide contra la media de todo.
export function weekdayFactors(window, weekdays) {
    const ratios = Array.from({ length: 7 }, () => []);
    for (let index = 3; index < window.length - 3; index += 1) {
        const weekMean = mean(window.slice(index - 3, index + 4).map(point => point.value));
        if (weekMean > 0) ratios[weekdays[index]].push(window[index].value / weekMean);
    }
    const overall = mean(window.map(point => point.value));
    const raw = ratios.map((list, w) => {
        if (list.length) return mean(list);
        const values = window.filter((_, index) => weekdays[index] === w).map(point => point.value);
        return values.length && overall > 0 ? mean(values) / overall : 1;
    });
    const total = sum(raw);
    return total > 0 ? raw.map(value => (value * 7) / total) : raw.map(() => 1);
}

// forecastDaily = «los próximos `horizon` días de una serie diaria»
// Recibe [{ day, value }] seguidos, del más viejo al más nuevo, todos días COMPLETOS. Devuelve { available: false,
// reason, days } si no hay con qué —'empty' sin datos, 'history' con menos de FORECAST_MIN_DAYS desde el primer día
// con algo, 'stale' si los últimos FORECAST_MIN_DAYS están en cero—, o el modelo y sus puntos:
// [{ day, value, low, high }], el primero el día siguiente al último de la serie.
export function forecastDaily(series, { horizon = 14 } = {}) {
    const first = series.findIndex(point => point.value > 0);
    if (first === -1) return { available: false, reason: 'empty', days: 0 };
    const usable = series.slice(first);
    if (usable.length < FORECAST_MIN_DAYS) return { available: false, reason: 'history', days: usable.length };
    // Dos semanas seguidas en cero al final: el local dejó de anotar (o cerró). Predecir ceros no le dice nada a nadie
    if (usable.slice(-FORECAST_MIN_DAYS).every(point => point.value === 0)) return { available: false, reason: 'stale', days: usable.length };

    const window = usable.slice(-FORECAST_WINDOW);
    const size = window.length;
    const weekdays = window.map(point => weekdayOf(point.day));
    const factors = weekdayFactors(window, weekdays);

    // La tendencia, sobre la serie sin el peso del día de la semana
    const xs = [];
    const ys = [];
    window.forEach((point, index) => {
        const factor = factors[weekdays[index]];
        if (factor > 0) { xs.push(index); ys.push(point.value / factor); }
    });
    const { intercept, slope } = linearFit(xs, ys);

    const residuals = window.map((point, index) => point.value - Math.max(0, (intercept + slope * index) * factors[weekdays[index]]));
    const sd = Math.sqrt(sum(residuals.map(value => value * value)) / Math.max(1, size - 2));
    const levelEnd = intercept + slope * (size - 1);
    const lastDay = window[size - 1].day;

    const points = [];
    let damped = 0;
    for (let h = 1; h <= horizon; h += 1) {
        damped += DAMPING ** h;
        const day = addDays(lastDay, h);
        const factor = factors[weekdayOf(day)];
        const value = Math.max(0, (levelEnd + slope * damped) * factor);
        const half = Z80 * sd * factor * Math.sqrt(1 + h / size);
        points.push({ day, value: round1(value), low: round1(Math.max(0, value - half)), high: round1(value + half) });
    }

    return {
        available: true,
        window: size,
        lastDay,
        level: round1(Math.max(0, levelEnd)),
        trendPerWeek: round1(slope * 7),
        weekdayFactors: factors.map(round2),
        sd: round1(sd),
        points,
    };
}

// backtestForecast = «qué tal habría acertado»: esconde los últimos `horizon` días, los predice con lo de antes y
// compara. Devuelve { days, wape, accuracy, coverage } (coverage = % de días que cayeron dentro de la banda), o null
// si no hay historia para probar o lo escondido no tuvo nada.
export function backtestForecast(series, { horizon = 14 } = {}) {
    if (series.length < horizon + FORECAST_MIN_DAYS) return null;
    const train = series.slice(0, -horizon);
    const test = series.slice(-horizon);
    const forecast = forecastDaily(train, { horizon });
    if (!forecast.available) return null;
    const actual = sum(test.map(point => point.value));
    if (actual <= 0) return null;
    const error = sum(test.map((point, index) => Math.abs(point.value - forecast.points[index].value)));
    const inside = test.filter((point, index) => point.value >= forecast.points[index].low && point.value <= forecast.points[index].high).length;
    const wape = (error / actual) * 100;
    return { days: horizon, wape: round1(wape), accuracy: round1(Math.max(0, 100 - wape)), coverage: Math.round((inside / horizon) * 100) };
}

// projectMonth = «cómo acabará el mes»: lo que ya pasó, más lo que se predice para lo que falta
// `actual` = Map día → rotaciones (hoy a medias incluido); `points` = la predicción desde hoy (forecastDaily sobre los
// días completos, que acaban ayer). Hoy cuenta lo que más tenga, lo anotado o lo predicho: a media tarde lo anotado se
// queda corto. La banda suma las de cada día como independientes (raíz de la suma de cuadrados).
export function projectMonth({ month, today, actual, points }) {
    const days = listDays(`${month}-01`, `${month}-${String(daysInMonth(month)).padStart(2, '0')}`);
    const byDay = new Map(points.map(point => [point.day, point]));
    let projected = 0;
    let soFar = 0;
    let variance = 0;
    let elapsed = 0;
    for (const day of days) {
        const real = actual.get(day) ?? 0;
        const predicted = byDay.get(day);
        if (day < today) {
            projected += real;
            soFar += real;
            elapsed += 1;
        } else if (day === today) {
            soFar += real;
            const value = predicted ? Math.max(real, predicted.value) : real;
            projected += value;
            if (predicted && predicted.value > real) variance += ((predicted.high - predicted.low) / 2) ** 2;
        } else if (predicted) {
            projected += predicted.value;
            variance += ((predicted.high - predicted.low) / 2) ** 2;
        }
    }
    const half = Math.sqrt(variance);
    return {
        month,
        daysInMonth: days.length,
        elapsed,
        actual: soFar,
        projected: Math.round(projected),
        low: Math.round(Math.max(soFar, projected - half)),
        high: Math.round(projected + half),
    };
}

// FORECAST_HISTORY_DAYS = «cuántos días atrás se miran para predecir»: doce semanas
export const FORECAST_HISTORY_DAYS = 84;

// forecastHistoryStart = «desde qué día se piden las rotaciones para predecir»: doce semanas, o el primero del mes
// anterior si eso queda antes (para poder dar su total)
export const forecastHistoryStart = (today) => {
    const weeks = addDays(today, -FORECAST_HISTORY_DAYS);
    const previousMonth = `${monthOf(addDays(`${monthOf(today)}-01`, -1))}-01`;
    return previousMonth < weeks ? previousMonth : weeks;
};

// forecastReport = «todo lo que dice la pestaña de predicciones de una serie»: la historia, el modelo con sus puntos
// desde hoy, cómo acaban este mes y el siguiente, el total del mes pasado y qué tal habría acertado.
// `counts` = Map día → rotaciones, hoy (a medias) incluido; `start` = el primer día de la historia (forecastHistoryStart).
// El modelo se ajusta hasta AYER y predice desde hoy: lo bastante lejos para cubrir el mes siguiente entero, aunque
// solo se devuelvan los `horizon` primeros puntos.
export function forecastReport({ today, start, counts, horizon = 14 }) {
    const yesterday = addDays(today, -1);
    const series = listDays(start, yesterday).map(day => ({ day, value: counts.get(day) ?? 0 }));
    const history = [...series, { day: today, value: counts.get(today) ?? 0, partial: true }];

    const month = monthOf(today);
    const nextMonth = monthOf(addDays(`${month}-01`, 31));
    const previousMonth = monthOf(addDays(`${month}-01`, -1));
    const previousDays = listDays(`${previousMonth}-01`, `${previousMonth}-${String(daysInMonth(previousMonth)).padStart(2, '0')}`);
    const previous = previousDays[0] >= start ? { month: previousMonth, total: sum(previousDays.map(day => counts.get(day) ?? 0)) } : null;

    const span = listDays(today, `${nextMonth}-${String(daysInMonth(nextMonth)).padStart(2, '0')}`).length;
    const model = forecastDaily(series, { horizon: Math.max(horizon, span) });
    if (!model.available) return { available: false, reason: model.reason, days: model.days, history, previousMonth: previous };

    // Los puntos se cuentan desde mañana del último día completo: el primero es HOY
    const actual = new Map(history.map(point => [point.day, point.value]));
    return {
        available: true,
        history,
        model: { ...model, points: model.points.slice(0, horizon) },
        month: projectMonth({ month, today, actual, points: model.points }),
        nextMonth: projectMonth({ month: nextMonth, today, actual: new Map(), points: model.points }),
        previousMonth: previous,
        nextWeek: Math.round(sum(model.points.slice(0, 7).map(point => point.value))),
        backtest: backtestForecast(series, { horizon: 14 }),
    };
}

// hourProfile = «cómo se reparte el día de cada día de la semana»: de los conteos [7][24] a fracciones que suman 1
export const hourProfile = (counts) => counts.map(row => {
    const total = sum(row);
    return row.map(value => (total > 0 ? value / total : 0));
});

// peakHoursOf = «las tres horas más fuertes de un día de la semana», de más a menos, con lo que se espera en cada una
export const peakHoursOf = (profileRow, value) => profileRow
    .map((share, hour) => ({ hour, share, expected: round1(share * value) }))
    .filter(item => item.share > 0)
    .sort((a, b) => b.share - a.share)
    .slice(0, 3);



// ══════════════════════════════════════════════════════════════════════
// LOS AÑOS, DESDE LOS INFORMES DIARIOS (documents + pagedocuments)
// ══════════════════════════════════════════════════════════════════════
// Las rotaciones de Mesas son recientes; los informes diarios llevan años. Su hoja «summary» trae las mesas ocupadas
// del salón (totalOfOccupiedTables, a veces como texto) y las de barra (las filas de totalOfOccupiedTablesBar): es
// la misma lectura que el semanal de reportes365 (readDailyDocument, en libs/weekly de insights365).

// countOf = «un número que puede llegar como texto ('1,200')», o 0
export const countOf = (value) => {
    const number = Number(String(value ?? '').replace(/[^\d.-]/g, ''));
    return Number.isFinite(number) && number > 0 ? number : 0;
};

// reportDay = «el día AAAA-MM-DD de un informe»: lo guardan como AAAA-MM-DD y, los de antes, como MM-DD-AAAA
export function reportDay(value) {
    const text = String(value ?? '').trim().slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const us = /^(\d{2})-(\d{2})-(\d{4})$/.exec(text);
    return us ? `${us[3]}-${us[1]}-${us[2]}` : null;
}

// reportDays = «cada informe diario, contado una vez»: de [{ establishment, date, shift, salon, bar }] (su hoja de
// resumen ya leída) saca [{ establishment, day, shift, count }], con count = las mesas del salón más las filas de la
// barra. Un mismo local, día y turno con dos informes (uno rehecho) cuenta una vez, el de más mesas: el rehecho a
// medias no debe restar. Sin día legible o sin local, el informe no cuenta.
export function reportDays(rows) {
    const unique = new Map();
    for (const row of rows ?? []) {
        const day = reportDay(row.date);
        if (!day || !row.establishment) continue;
        const shift = row.shift ?? '';
        const key = `${row.establishment}|${day}|${shift}`;
        const count = countOf(row.salon) + countOf(row.bar);
        const before = unique.get(key);
        if (!before || count > before.count) unique.set(key, { establishment: String(row.establishment), day, shift, count });
    }
    return [...unique.values()];
}

// reportVolume = «las rotaciones de un rango según el resumen de los informes diarios», para el tablero. Recibe lo
// de reportDays y devuelve:
// - daily: una cifra por día de `days`, alineada con la serie del tablero. null = ese día no hay ningún informe (no
//   se sabe cuántas hubo: no es cero).
// - reports: cuántos informes hubo cada día (dos en un local de dos turnos; menos, si falta uno).
// - rotations, activeDays (los días con rotaciones), perActiveDay y peakDay (el de más rotaciones; el primero si empatan).
// - previous: del periodo anterior (previousFrom a previousTo), el total y sus días con rotaciones.
// Con turno ('day' | 'night') solo cuentan los informes de ese turno: el de turno único ('all') no se puede partir.
export function reportVolume(entries, { days, previousFrom = null, previousTo = null, shift = null }) {
    const inRange = new Set(days);
    const byDay = new Map();
    const previous = { rotations: 0, activeDays: 0 };
    const previousDays = new Set();
    for (const entry of entries ?? []) {
        if (shift && entry.shift !== shift) continue;
        if (inRange.has(entry.day)) {
            const day = byDay.get(entry.day) ?? { count: 0, reports: 0 };
            day.count += entry.count;
            day.reports += 1;
            byDay.set(entry.day, day);
        } else if (previousFrom && previousTo && entry.day >= previousFrom && entry.day <= previousTo) {
            previous.rotations += entry.count;
            if (entry.count > 0) previousDays.add(entry.day);
        }
    }
    previous.activeDays = previousDays.size;

    const daily = days.map(day => byDay.get(day)?.count ?? null);
    let rotations = 0;
    let activeDays = 0;
    let peakDay = null;
    daily.forEach((count, index) => {
        if (!count) return;
        rotations += count;
        activeDays += 1;
        if (!peakDay || count > peakDay.rotations) peakDay = { day: days[index], rotations: count };
    });
    return {
        daily,
        reports: days.map(day => byDay.get(day)?.reports ?? 0),
        rotations,
        activeDays,
        perActiveDay: activeDays ? round1(rotations / activeDays) : null,
        peakDay,
        previous,
    };
}

// monthlyFromReports = «las rotaciones de cada mes, por local y año», de los informes con su hoja de resumen ya leída
// Recibe [{ establishment, date, shift, salon, bar }] y cuenta cada informe una vez (reportDays). Devuelve una
// entrada por local y año: [{ establishment, year, total: [12 meses], reports: [12 meses] }]; `reports` dice cuántos
// informes hubo en cada mes, para que la pantalla avise de los meses incompletos. Es por local y año para que el
// controlador la guarde así en su caché.
export function monthlyFromReports(rows) {
    const entries = new Map();
    for (const { establishment, day, count } of reportDays(rows)) {
        const year = Number(day.slice(0, 4));
        const month = Number(day.slice(5, 7)) - 1;
        const key = `${establishment}|${year}`;
        const entry = entries.get(key) ?? { establishment, year, total: new Array(12).fill(0), reports: new Array(12).fill(0) };
        entry.total[month] += count;
        entry.reports[month] += 1;
        entries.set(key, entry);
    }
    return [...entries.values()];
}

// combineMonthly = «las entradas por local y año, juntas»: { years, total, reports, byEstablishment }, con un arreglo
// de 12 meses por año (las claves de año, como texto). Sirve para las de los informes y para las de las rotaciones
// (que no traen `reports`)
export function combineMonthly(entries) {
    const total = {};
    const reports = {};
    const byEstablishment = new Map();
    for (const entry of entries ?? []) {
        const year = String(entry.year);
        total[year] ??= new Array(12).fill(0);
        const local = byEstablishment.get(String(entry.establishment)) ?? {};
        local[year] ??= new Array(12).fill(0);
        entry.total.forEach((value, month) => {
            total[year][month] += value;
            local[year][month] += value;
        });
        if (entry.reports) {
            reports[year] ??= new Array(12).fill(0);
            entry.reports.forEach((value, month) => { reports[year][month] += value; });
        }
        byEstablishment.set(String(entry.establishment), local);
    }
    return {
        years: Object.keys(total).sort(),
        total,
        reports,
        byEstablishment: [...byEstablishment.entries()]
            .filter(([, years]) => Object.values(years).some(months => months.some(value => value > 0)))
            .map(([id, years]) => ({ _id: id, years })),
    };
}

// monthlyFromRotations = «lo mismo, desde las rotaciones de Mesas»: de los grupos { establishment, year, month, n }
// que devuelve el $group del controlador (month de 1 a 12), las entradas por local y año de combineMonthly
export function monthlyFromRotations(groups) {
    const entries = new Map();
    for (const group of groups ?? []) {
        const month = Number(group.month) - 1;
        if (!(month >= 0 && month <= 11)) continue;
        const key = `${group.establishment}|${group.year}`;
        const entry = entries.get(key) ?? { establishment: String(group.establishment), year: Number(group.year), total: new Array(12).fill(0) };
        entry.total[month] += group.n ?? 0;
        entries.set(key, entry);
    }
    return [...entries.values()];
}



// ══════════════════════════════════════════════════════════════════════
// LAS ALERTAS (novedades aprobadas) DE UN RANGO
// ══════════════════════════════════════════════════════════════════════

// alertsBreakdown = «las alertas contadas de todas las formas que pinta la pestaña», de los grupos
// { establishment, menuRef, day, hour, n } del $group del controlador y del catálogo (Map _id → { name, nameEn,
// category }). Una alerta sin catálogo va con la categoría 'none'.
export function alertsBreakdown(groups, catalog, { from, to }) {
    const days = listDays(from, to);
    const dayIndex = new Map(days.map((day, index) => [day, index]));
    const daily = days.map(day => ({ day, n: 0 }));
    const hourly = new Array(24).fill(0);
    const categories = new Map();
    const alerts = new Map();
    const locals = new Map();
    let total = 0;
    for (const group of groups ?? []) {
        const index = dayIndex.get(group.day);
        if (index === undefined) continue;
        const n = group.n ?? 0;
        total += n;
        daily[index].n += n;
        if (Number.isInteger(group.hour) && group.hour >= 0 && group.hour < 24) hourly[group.hour] += n;
        const menu = group.menuRef ? catalog.get(String(group.menuRef)) : null;
        const category = menu?.category || 'none';
        categories.set(category, (categories.get(category) ?? 0) + n);
        const alertKey = group.menuRef ? String(group.menuRef) : 'none';
        const alert = alerts.get(alertKey) ?? { _id: group.menuRef ? String(group.menuRef) : null, name: menu?.name ?? null, nameEn: menu?.nameEn ?? null, category, n: 0 };
        alert.n += n;
        alerts.set(alertKey, alert);
        if (group.establishment) {
            const id = String(group.establishment);
            const local = locals.get(id) ?? { _id: id, n: 0, categories: {} };
            local.n += n;
            local.categories[category] = (local.categories[category] ?? 0) + n;
            locals.set(id, local);
        }
    }
    return {
        total,
        daily,
        hourly,
        categories: [...categories.entries()].map(([category, n]) => ({ category, n })).sort((a, b) => b.n - a.n),
        alerts: [...alerts.values()].sort((a, b) => b.n - a.n).slice(0, 20),
        establishments: [...locals.values()].sort((a, b) => b.n - a.n),
    };
}



// ══════════════════════════════════════════════════════════════════════
// LAS CONSULTAS A MEDIDA
// ══════════════════════════════════════════════════════════════════════
// El dueño arma su pregunta con piezas cerradas —QUÉ medir, POR QUÉ agrupar, opcionalmente CONTRA QUÉ partirlo y con
// qué filtros— y aquí se cuenta. Nada de texto libre que llegue a Mongo: cada pieza es una clave de estas listas.
//
//   unit   sobre qué se cuenta: la rotación (la mesa), cada pedido (process) o cada toque (touch)
//   kind   count = se suma (con stat 'total' o 'perDay': lo de un día con actividad); duration = segundos (avg,
//          median, p90, min, max); ratio = promedio de un número por unidad; rate = % de unidades que cumplen

export const QUERY_METRICS = {
    rotations:            { unit: 'rotation', kind: 'count',    value: () => 1 },
    firstAttention:       { unit: 'rotation', kind: 'duration', value: r => spanSeconds(r.hourOccupies, r.hourFirstAttention) },
    cleaning:             { unit: 'rotation', kind: 'duration', value: r => spanSeconds(r.breakUp, r.tableCleaning) },
    occupancy:            { unit: 'rotation', kind: 'duration', value: r => spanSeconds(r.hourOccupies, r.breakUp) },
    touchesPerRotation:   { unit: 'rotation', kind: 'ratio',    value: r => r.touch?.length ?? 0 },
    firstTouchRate:       { unit: 'rotation', kind: 'rate',     value: r => (r.touch?.length ?? 0) > 0 },
    processesPerRotation: { unit: 'rotation', kind: 'ratio',    value: r => r.process?.length ?? 0 },
    firstAttentionDelays: { unit: 'rotation', kind: 'count',    value: r => (r.firstAttentionDelay ? 1 : 0) },
    cleaningDelays:       { unit: 'rotation', kind: 'count',    value: r => (r.cleaningDelay ? 1 : 0) },
    warnings:             { unit: 'rotation', kind: 'count',    value: r => (r.firstAttentionWarning ? 1 : 0) + (r.cleaningWarning ? 1 : 0) },
    delayRate:            { unit: 'rotation', kind: 'rate',     value: r => Boolean(r.firstAttentionDelay || r.cleaningDelay) },
    abandoned:            { unit: 'rotation', kind: 'count',    value: r => (r.abandoned ? 1 : 0) },
    recovered:            { unit: 'rotation', kind: 'count',    value: r => (r.recovered ? 1 : 0) },
    processes:            { unit: 'process',  kind: 'count',    value: () => 1 },
    preparation:          { unit: 'process',  kind: 'duration', value: p => spanSeconds(p.orderTaking, p.markedReadyOnTablet) },
    kitchen:              { unit: 'process',  kind: 'duration', value: p => spanSeconds(p.orderTaking, p.readyInTheKitchen) },
    delivery:             { unit: 'process',  kind: 'duration', value: p => spanSeconds(p.readyInTheKitchen, p.dishDelivery) },
    orderToDelivery:      { unit: 'process',  kind: 'duration', value: p => spanSeconds(p.orderTaking, p.dishDelivery) },
    preparationDelays:    { unit: 'process',  kind: 'count',    value: p => (p.preparationDelay ? 1 : 0) },
    earlyMarks:           { unit: 'process',  kind: 'count',    value: p => (p.earlyMarkDelay ? 1 : 0) },
    preparationDelayRate: { unit: 'process',  kind: 'rate',     value: p => Boolean(p.preparationDelay) },
    touches:              { unit: 'touch',    kind: 'count',    value: () => 1 },
};

// QUERY_STATS = «qué estadísticas admite cada tipo», la primera es la de por defecto
export const QUERY_STATS = {
    count: ['total', 'perDay'],
    duration: ['median', 'avg', 'p90', 'min', 'max'],
    ratio: ['avg'],
    rate: ['pct'],
};

// QUERY_DIMENSIONS = «por qué se puede agrupar o partir»; `units` dice sobre qué unidades tiene sentido
// (por plato solo los pedidos, por gerente solo los toques) y `time` si es una dimensión de tiempo, que se ordena y
// se rellena con los huecos en vez de ordenarse por valor
export const QUERY_DIMENSIONS = {
    day:           { time: true },
    week:          { time: true },
    month:         { time: true },
    year:          { time: true },
    weekday:       { time: true },
    hour:          { time: true },
    establishment: {},
    franchise:     {},
    shift:         {},
    table:         { units: ['rotation', 'process', 'touch'] },
    dishType:      { units: ['process'] },
    manager:       { units: ['touch'] },
};

export const QUERY_TAKE_OUT = ['auto', 'include', 'exclude', 'only'];

// MAX_SERIES = «cuántas series caben en una gráfica»: más no se distinguen por color; el resto va a «Otros»
export const MAX_SERIES = 8;
export const OTHER_KEY = '__other__';

// queryProblem = «por qué no se puede hacer esa consulta», o null. Lo de la forma lo valida el esquema; aquí, las
// combinaciones que no tienen sentido
export function queryProblem({ metric, groupBy, splitBy, stat }) {
    const definition = QUERY_METRICS[metric];
    if (!definition) return `No existe la medida «${metric}»`;
    for (const [role, dimension] of [['agrupar', groupBy], ['partir', splitBy]]) {
        if (!dimension) continue;
        const units = QUERY_DIMENSIONS[dimension]?.units;
        if (!QUERY_DIMENSIONS[dimension]) return `No se puede ${role} por «${dimension}»`;
        if (units && !units.includes(definition.unit)) {
            return dimension === 'dishType' ? 'Por plato solo se agrupan medidas de pedidos (preparación, entrega…)'
                : dimension === 'manager' ? 'Por gerente solo se agrupan los toques'
                : `No se puede ${role} por «${dimension}» esa medida`;
        }
    }
    if (splitBy && splitBy === groupBy) return 'Agrupar y partir por lo mismo no dice nada: elige otra cosa para partir';
    if (stat && !QUERY_STATS[definition.kind].includes(stat)) return `La estadística «${stat}» no vale para esa medida`;
    return null;
}

// hourInRange = «la hora cae en el rango»; un rango que pasa de medianoche (22 a 3) da la vuelta
const hourInRange = (hour, from, to) => {
    if (from == null && to == null) return true;
    if (hour === null) return false;
    const start = from ?? 0;
    const end = to ?? 23;
    return start <= end ? hour >= start && hour <= end : hour >= start || hour <= end;
};

// cellAccumulator = «lo que se suma en una celda de la consulta»
const cellAccumulator = () => ({ items: 0, sum: 0, trues: 0, values: [], days: new Set() });

// valueOfCell = «el valor de una celda con la estadística elegida»
function valueOfCell(cell, kind, stat) {
    if (!cell || cell.items === 0) return kind === 'count' ? 0 : null;
    if (kind === 'count') return stat === 'perDay' ? round1(cell.sum / Math.max(1, cell.days.size)) : cell.sum;
    if (kind === 'ratio') return round2(cell.sum / cell.items);
    if (kind === 'rate') return percent(cell.trues, cell.items);
    const summary = describe(cell.values);
    return summary[stat] ?? null;
}

// sampleOf = «sobre cuántos sale el valor»: las unidades contadas o, en duraciones, las que tenían las dos horas
const sampleOf = (cell, kind) => (!cell ? 0 : kind === 'duration' ? cell.values.length : cell.items);

// createQuery = «una consulta a medida», como el tablero: { add(rotation), result() }
// spec = { metric, groupBy, splitBy?, stat?, weekdays?, hourFrom?, hourTo?, dishType?, takeOut?, limit? }
// context = { from, to, nameOf(id), franchiseOf(id) }: los nombres los pone el controlador, que es quien los lee
export function createQuery(spec, context) {
    const definition = QUERY_METRICS[spec.metric];
    const { unit, kind } = definition;
    const stat = spec.stat ?? QUERY_STATS[kind][0];
    const limit = spec.limit ?? 25;
    const tableMode = !spec.takeOut || spec.takeOut === 'auto' ? (unit === 'process' ? 'include' : 'exclude') : spec.takeOut;
    const weekdays = spec.weekdays?.length ? new Set(spec.weekdays) : null;
    const dishType = spec.dishType ? String(spec.dishType).trim().toLowerCase() : null;
    const nameOf = context.nameOf ?? (id => id);
    const franchiseOf = context.franchiseOf ?? (() => '');

    // keyOf = «la clave de una dimensión para una unidad»
    const keyOf = (dimension, rotation, item, day) => {
        switch (dimension) {
            case 'day': return day;
            case 'week': return weekOf(day);
            case 'month': return monthOf(day);
            case 'year': return day.slice(0, 4);
            case 'weekday': return String(weekdayOf(day));
            case 'hour': { const hour = itemHour(rotation, item); return hour === null ? null : String(hour); }
            case 'establishment': return String(rotation.establishment);
            case 'franchise': return franchiseOf(String(rotation.establishment)) || '—';
            case 'shift': return shiftKeyOf(rotation, item);
            case 'table': return `${rotation.establishment}|${String(rotation.tableNumber ?? '').trim()}`;
            case 'dishType': return String(item?.dishType ?? '').trim() || '—';
            case 'manager': return `${rotation.establishment}|${String(item?.name ?? '').trim() || '—'}`;
            default: return null;
        }
    };

    // shiftKeyOf = «el turno de la unidad»: el del TOQUE si es un toque y ya lo tiene (lo pone el servidor por su propia
    // hora, pedido del usuario, 2026-12-05), y si no el de su rotación. 'none' sin ninguno.
    const shiftKeyOf = (rotation, item) => {
        const shift = unit === 'touch' && (item?.shift === 'day' || item?.shift === 'night') ? item.shift : rotation.shift;
        return shift === 'day' || shift === 'night' ? shift : 'none';
    };

    // itemHour = «la hora de la unidad»: la de la mesa, la de la toma del pedido o la del toque
    const itemHour = (rotation, item) => (unit === 'process' ? hourOfClock(item?.orderTaking) : unit === 'touch' ? hourOfClock(item?.hourTouch) : rotationHour(rotation));

    const rows = new Map();
    const cells = new Map();
    const splitTotals = new Map();
    const overall = cellAccumulator();

    const into = (cell, value, day) => {
        cell.items += 1;
        cell.days.add(day);
        if (kind === 'count' || kind === 'ratio') cell.sum += value;
        else if (kind === 'rate') { if (value) cell.trues += 1; }
        else if (value !== null) cell.values.push(value);
    };

    function add(rotation) {
        const day = dayKey(rotation?.operationalDate);
        if (!day || day < context.from || day > context.to) return;
        if (weekdays && !weekdays.has(weekdayOf(day))) return;
        const takeOut = !isTable(rotation);
        if (tableMode === 'exclude' && takeOut) return;
        if (tableMode === 'only' && !takeOut) return;

        const items = unit === 'rotation' ? [rotation] : unit === 'process' ? (rotation.process ?? []) : (rotation.touch ?? []);
        for (const item of items) {
            if (dishType) {
                const matches = (process) => String(process?.dishType ?? '').trim().toLowerCase() === dishType;
                if (unit === 'process' ? !matches(item) : !(rotation.process ?? []).some(matches)) continue;
            }
            if (!hourInRange(itemHour(rotation, item), spec.hourFrom, spec.hourTo)) continue;

            const rowKey = keyOf(spec.groupBy, rotation, item, day);
            if (rowKey === null) continue;
            const value = definition.value(item);

            into(overall, value, day);
            const row = rows.get(rowKey) ?? cellAccumulator();
            into(row, value, day);
            rows.set(rowKey, row);

            if (spec.splitBy) {
                const splitKey = keyOf(spec.splitBy, rotation, item, day);
                if (splitKey === null) continue;
                const cellKey = `${rowKey}\u0000${splitKey}`;
                const cell = cells.get(cellKey) ?? cellAccumulator();
                into(cell, value, day);
                cells.set(cellKey, cell);
                splitTotals.set(splitKey, (splitTotals.get(splitKey) ?? 0) + 1);
            }
        }
    }

    // labelOf = «cómo se lee una clave de entidad»; las de tiempo y turno las escribe la pantalla en su idioma
    const labelOf = (dimension, key) => {
        if (key === OTHER_KEY) return null;
        if (dimension === 'establishment') return nameOf(key);
        if (dimension === 'table' || dimension === 'manager') {
            const [id, rest] = key.split('|');
            return { name: rest, establishment: nameOf(id) };
        }
        return null;
    };

    // rowOrder = «las claves de las filas, en orden»: las de tiempo, todas las del rango (con los huecos); las demás,
    // de más a menos, hasta `limit`
    function rowOrder() {
        const dimension = spec.groupBy;
        if (dimension === 'day') return { keys: listDays(context.from, context.to), truncated: false };
        if (dimension === 'week') {
            const keys = [];
            for (let week = weekOf(context.from); week <= context.to; week = addDays(week, 7)) keys.push(week);
            return { keys, truncated: false };
        }
        if (dimension === 'month') return { keys: listMonths(context.from, context.to), truncated: false };
        if (dimension === 'year') {
            const keys = [];
            for (let year = Number(context.from.slice(0, 4)); year <= Number(context.to.slice(0, 4)); year += 1) keys.push(String(year));
            return { keys, truncated: false };
        }
        if (dimension === 'weekday') return { keys: ['0', '1', '2', '3', '4', '5', '6'], truncated: false };
        if (dimension === 'hour') return { keys: OPERATIONAL_HOURS.map(String), truncated: false };
        const ranked = [...rows.keys()].sort((a, b) => {
            const va = valueOfCell(rows.get(a), kind, stat);
            const vb = valueOfCell(rows.get(b), kind, stat);
            if (va === null && vb === null) return 0;
            if (va === null) return 1;
            if (vb === null) return -1;
            return vb - va;
        });
        return { keys: ranked.slice(0, limit), truncated: ranked.length > limit };
    }

    function result() {
        const { keys, truncated } = rowOrder();
        const resultRows = keys.map(key => ({
            key,
            label: labelOf(spec.groupBy, key),
            value: valueOfCell(rows.get(key), kind, stat),
            n: sampleOf(rows.get(key), kind),
        }));

        let series = null;
        let seriesTruncated = false;
        if (spec.splitBy) {
            const time = QUERY_DIMENSIONS[spec.splitBy].time;
            const byVolume = (a, b) => (splitTotals.get(b) ?? 0) - (splitTotals.get(a) ?? 0);
            const byHour = (a, b) => OPERATIONAL_HOURS.indexOf(Number(a)) - OPERATIONAL_HOURS.indexOf(Number(b));
            // Los siete días de la semana van siempre, con o sin datos: en una matriz, un martes que falta despista
            const splitKeys = spec.splitBy === 'weekday' ? ['0', '1', '2', '3', '4', '5', '6'] : [...splitTotals.keys()];
            const ordered = spec.splitBy === 'hour' ? splitKeys.sort(byHour)
                : time ? splitKeys.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
                : splitKeys.sort(byVolume);
            // Lo que se queda si no caben: por horas, las más fuertes (en el orden del día); por días, semanas, meses o
            // años, los más recientes; por entidad, los que más tienen
            const kept = ordered.length <= MAX_SERIES ? ordered
                : spec.splitBy === 'hour' ? [...ordered].sort(byVolume).slice(0, MAX_SERIES).sort(byHour)
                : time ? ordered.slice(-MAX_SERIES)
                : ordered.slice(0, MAX_SERIES);
            seriesTruncated = ordered.length > kept.length;
            const keptSet = new Set(kept);
            series = kept.map(splitKey => ({
                key: splitKey,
                label: labelOf(spec.splitBy, splitKey),
                values: keys.map(rowKey => valueOfCell(cells.get(`${rowKey}\u0000${splitKey}`), kind, stat)),
                n: splitTotals.get(splitKey) ?? 0,
            }));
            // Lo que no cabe se suma en «Otros», pero solo si se puede sumar: una mediana de varios no es la suma
            if (seriesTruncated && kind === 'count' && stat === 'total') {
                series.push({
                    key: OTHER_KEY,
                    label: null,
                    values: keys.map(rowKey => ordered.filter(splitKey => !keptSet.has(splitKey))
                        .reduce((total, splitKey) => total + (valueOfCell(cells.get(`${rowKey}\u0000${splitKey}`), kind, stat) ?? 0), 0)),
                    n: ordered.filter(splitKey => !keptSet.has(splitKey)).reduce((total, splitKey) => total + (splitTotals.get(splitKey) ?? 0), 0),
                });
            }
        }

        return {
            metric: spec.metric,
            unit,
            kind,
            stat,
            groupBy: spec.groupBy,
            splitBy: spec.splitBy ?? null,
            takeOut: tableMode,
            total: { value: valueOfCell(overall, kind, stat), n: sampleOf(overall, kind) },
            rows: resultRows,
            series,
            truncated: { rows: truncated, series: seriesTruncated },
        };
    }

    return { add, result };
}
