import { Types } from 'mongoose';
import moment from 'moment-timezone';
import RotationModel from '../rotation/rotation.model.js';
import LocalModel from '../local/local.model.js';
import DocumentModel from '../documentsAndAnalytics/document.model.js';
import PageDocument from '../documentsAndAnalytics/page.model.js';
import NoveltieModel from '../noveltie/noveltie.model.js';
import MenuModel from '../menu/menu.model.js';
import { operationalDateOf } from '../dvrFailure/dvrFailure.lib.js';
import { dayToDate } from '../rotation/rotation.schema.js';
import { allowedLocalIds, forbidden } from '../access/access.middleware.js';
import { analyticsQueryValidate, historyQueryValidate, forecastQueryValidate, customQueryValidate } from './rotationAnalytics.schema.js';
import {
    REPORT_TZ, addDays, dayKey, listDays, weekdayOf, createRotationAnalytics, createQuery, queryProblem, forecastReport, forecastHistoryStart,
    hourProfile, peakHoursOf, monthlyFromReports, monthlyFromRotations, combineMonthly, alertsBreakdown, reportDays, reportVolume,
} from './rotationAnalytics.lib.js';



// ══════════════════════════════════════════════════════════════════════
// LA ANALÍTICA DE LAS ROTACIONES — lo que lee de la base
// ══════════════════════════════════════════════════════════════════════
// Todo es lectura y todo pasa por loadAccess: cada quien ve solo sus locales (user.access). Pedir uno que no puede
// ver responde 403; sin pedir ninguno, son todos los suyos. Lo que se cuenta vive en rotationAnalytics.lib.js; aquí
// solo se lee lo justo y se le pasa.
// Los métodos no atrapan errores: las rutas los envuelven en asyncHandler (yup → 400, Mongo caído → 503).

const controller = {};

const OPTIONS = { abortEarly: false, stripUnknown: true };

// DEFAULT_RANGE_DAYS = «qué rango se cuenta si no se pide ninguno»: los últimos 30 días, hoy incluido
const DEFAULT_RANGE_DAYS = 30;

// ANALYTICS_FIELDS = «lo que se lee de cada rotación»: las horas, los pedidos, los toques y las referencias a sus
// novedades. Ni `changes` (el historial de correcciones, que pesa) ni quién la guardó.
const ANALYTICS_FIELDS = [
    'establishment', 'operationalDate', 'date', 'shift', 'status', 'takeOut', 'tableNumber', 'recovered', 'abandoned', 'clientId',
    'hourOccupies', 'hourFirstAttention', 'breakUp', 'tableCleaning',
    'firstAttentionDelay', 'cleaningDelay', 'firstAttentionWarning', 'cleaningWarning',
    'process.dishType', 'process.orderTaking', 'process.markedReadyOnTablet', 'process.readyInTheKitchen', 'process.dishDelivery',
    'process.preparationDelay', 'process.earlyMarkDelay',
    'touch.name', 'touch.hourTouch', 'touch.shift',
].join(' ');

// CURSOR_BATCH = «cuántas rotaciones trae el cursor de cada vez»; CURSOR_MAX_MS = «cuánto puede tardar Mongo»
const CURSOR_BATCH = 2000;
const CURSOR_MAX_MS = 90_000;

// NOT_TAKE_OUT = «las mesas de verdad», en un $match de agregación: ni takeOut ni la mesa con '#' de las de antes
const NOT_TAKE_OUT = {
    takeOut: { $ne: true },
    tableNumber: { $not: /^#/ },
};

// todayKey = «el día operativo de ahora», AAAA-MM-DD
const todayKey = () => dayKey(operationalDateOf(new Date()));

// rangeOf = «los días que se cuentan»: los pedidos, o los últimos DEFAULT_RANGE_DAYS (hoy incluido)
const rangeOf = ({ from, to }) => {
    if (from) return { from, to: to ?? from };
    const end = to ?? todayKey();
    return { from: addDays(end, -(DEFAULT_RANGE_DAYS - 1)), to: end };
};

// scopeOf = «los locales de la pregunta»: los pedidos, si los puede ver todos; si no pidió ninguno, todos los suyos.
// null = pidió alguno que no puede ver (403). Cada uno con su nombre y su franquicia.
async function scopeOf(access, requested) {
    const allowed = await allowedLocalIds(access);
    if (requested?.length && allowed && requested.some(id => !allowed.has(String(id)))) return null;
    const filter = requested?.length ? { _id: { $in: requested } } : allowed ? { _id: { $in: [...allowed] } } : {};
    const locals = await LocalModel.find(filter).select('_id name isActive franchise franchiseReference.name_franchise').lean();
    return locals.map(local => ({
        _id: String(local._id),
        name: local.name ?? '',
        franchise: local.franchiseReference?.name_franchise || local.franchise || '',
        isActive: local.isActive !== false,
    }));
}

const objectIds = (locals) => locals.map(local => new Types.ObjectId(local._id));

// rotationFilter = «las rotaciones de esos locales en esos días operativos», con el turno si se pidió
const rotationFilter = (locals, from, to, shift) => ({
    establishment: { $in: objectIds(locals) },
    operationalDate: { $gte: dayToDate(from), $lte: dayToDate(to) },
    ...(shift ? { shift } : {}),
});

// stream = «pasa cada rotación del filtro a quien cuenta», con un cursor: un año de rotaciones no cabe de una vez
async function stream(filter, accumulator) {
    const cursor = RotationModel.find(filter).select(ANALYTICS_FIELDS).lean().maxTimeMS(CURSOR_MAX_MS).cursor({ batchSize: CURSOR_BATCH });
    for await (const rotation of cursor) accumulator.add(rotation);
}

// namesOf = «el nombre y la franquicia de cada local»
const namesOf = (locals) => new Map(locals.map(local => [local._id, local]));



// GET /rotation/analytics?establishments=<id,id>&from=AAAA-MM-DD&to=AAAA-MM-DD&shift=day|night
// El tablero de un rango: totales, la serie por día (con cada local), el mapa de calor, las duraciones, los platos,
// las incidencias, las mesas y los gerentes (createRotationAnalytics). Trae además lo mismo contado del periodo
// anterior del mismo largo, para decir cuánto cambió, y las rotaciones según el resumen de los informes diarios
// (`reports`, reportVolume; null si no se pudieron leer).
controller.getAnalytics = async (req, res) => {
    const query = await analyticsQueryValidate.validate(req.query, OPTIONS);
    const locals = await scopeOf(req.access, query.establishments);
    if (!locals) return forbidden(res);
    const { from, to } = rangeOf(query);

    // El periodo anterior, del mismo largo: solo lo que se compara en las cifras de arriba
    const days = listDays(from, to);
    const previousTo = addDays(from, -1);
    const previousFrom = addDays(from, -days.length);

    // Las rotaciones de Mesas y los informes diarios se leen a la vez: son colecciones distintas
    const analytics = createRotationAnalytics({ from, to });
    const [, reports] = await Promise.all([
        stream(rotationFilter(locals, from, to, query.shift), analytics),
        reportVolumeOf(locals, { days, previousFrom, previousTo, shift: query.shift ?? null }),
    ]);
    const result = analytics.result();
    const [previous] = await RotationModel.aggregate([
        { $match: { ...rotationFilter(locals, previousFrom, previousTo, query.shift), ...NOT_TAKE_OUT } },
        {
            $group: {
                _id: null,
                rotations: { $sum: 1 },
                firstTouches: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$touch', []] } }, 0] }, 1, 0] } },
                delayed: { $sum: { $cond: [{ $or: [{ $ifNull: ['$firstAttentionDelay', false] }, { $ifNull: ['$cleaningDelay', false] }] }, 1, 0] } },
                days: { $addToSet: '$operationalDate' },
            },
        },
        { $project: { _id: 0, rotations: 1, firstTouches: 1, delayed: 1, activeDays: { $size: '$days' } } },
    ]);

    const names = namesOf(locals);
    const named = (id) => ({ name: names.get(id)?.name ?? '', franchise: names.get(id)?.franchise ?? '' });

    return res.status(200).json({
        ...result,
        shift: query.shift ?? null,
        scope: { establishments: locals.length },
        previous: { from: previousFrom, to: previousTo, rotations: 0, firstTouches: 0, delayed: 0, activeDays: 0, ...previous },
        reports,
        establishments: result.establishments.map(row => ({ ...row, ...named(row._id) })),
        tables: result.tables.map(row => ({ ...row, establishmentName: names.get(row.establishment)?.name ?? '' })),
        managers: result.managers.map(row => ({ ...row, establishmentName: names.get(row.establishment)?.name ?? '' })),
    });
};



// ── LOS AÑOS: desde los informes diarios ───────────────────────────────

// HISTORY_CACHE = «lo ya leído de los informes, por local y año»: leer un año de informes de muchos locales es caro y
// lo pasado ya no cambia. Los años pasados se guardan HISTORY_TTL_PAST y el de ahora HISTORY_TTL_CURRENT. Se guarda ya
// sumado (12 meses), no los informes: pesa poco aunque se pidan muchos locales.
const HISTORY_CACHE = new Map();
const HISTORY_TTL_PAST = 6 * 3600 * 1000;
const HISTORY_TTL_CURRENT = 15 * 60 * 1000;
const HISTORY_CACHE_MAX = 5000;

// PAGE_CHUNK = «cuántas páginas se piden en cada $in»
const PAGE_CHUNK = 5000;

// readReportYear = «los informes diarios de esos locales en ese año, con las mesas de su hoja de resumen»
// [{ establishment, date, shift, salon, bar }]. Los informes de antes guardan la fecha como MM-DD-AAAA, y alguno solo
// el nombre del local: se buscan también por nombre.
async function readReportYear(locals, year) {
    const byName = new Map(locals.map(local => [local.name, local._id]));
    const documents = await DocumentModel.find({
        type: 'complete-shift',
        date: { $regex: new RegExp(`^(${year}-\\d{2}-\\d{2}|\\d{2}-\\d{2}-${year})`) },
        $or: [
            { establishmentId: { $in: objectIds(locals) } },
            { establishmentId: null, establishmentName: { $in: [...byName.keys()] } },
        ],
    }).select('establishmentId establishmentName date shift pages').lean();

    const pageIds = documents.flatMap(document => document.pages ?? []);
    const summaries = new Map();
    for (let index = 0; index < pageIds.length; index += PAGE_CHUNK) {
        const pages = await PageDocument.aggregate([
            { $match: { _id: { $in: pageIds.slice(index, index + PAGE_CHUNK) }, type: 'summary' } },
            {
                $project: {
                    salon: '$data.totalOfOccupiedTables',
                    bar: {
                        $cond: [
                            { $isArray: '$data.totalOfOccupiedTablesBar.bodyForTable' },
                            { $size: '$data.totalOfOccupiedTablesBar.bodyForTable' },
                            0,
                        ],
                    },
                },
            },
        ]);
        pages.forEach(page => summaries.set(String(page._id), page));
    }

    return documents.flatMap(document => {
        const summary = (document.pages ?? []).map(id => summaries.get(String(id))).find(Boolean);
        const establishment = document.establishmentId ? String(document.establishmentId) : byName.get(document.establishmentName);
        if (!summary || !establishment) return [];
        return [{ establishment, date: document.date, shift: document.shift, salon: summary.salon, bar: summary.bar }];
    });
}

// REPORT_DAYS_CACHE = «los informes ya leídos y contados (reportDays), por local y año», para el tablero: lo pide en
// cada consulta y un año de informes de muchos locales es caro. Mismos plazos que HISTORY_CACHE; guarda un informe por
// día y turno (no 12 meses sumados), por eso guarda menos.
const REPORT_DAYS_CACHE = new Map();
const REPORT_DAYS_CACHE_MAX = 600;

// reportDayEntries = «los informes contados de esos locales en esos años» (reportDays), de la caché o leídos
async function reportDayEntries(locals, years, currentYear) {
    const now = Date.now();
    const entries = [];
    for (const year of years) {
        const ttl = year < currentYear ? HISTORY_TTL_PAST : HISTORY_TTL_CURRENT;
        const missing = [];
        for (const local of locals) {
            const hit = REPORT_DAYS_CACHE.get(`${local._id}|${year}`);
            if (hit && now - hit.at < ttl) { for (const entry of hit.days) entries.push(entry); }
            else missing.push(local);
        }
        if (!missing.length) continue;
        const byLocal = new Map(missing.map(local => [local._id, []]));
        for (const entry of reportDays(await readReportYear(missing, year))) {
            byLocal.get(entry.establishment)?.push(entry);
            entries.push(entry);
        }
        if (REPORT_DAYS_CACHE.size > REPORT_DAYS_CACHE_MAX) REPORT_DAYS_CACHE.clear();
        for (const [id, days] of byLocal) REPORT_DAYS_CACHE.set(`${id}|${year}`, { at: now, days });
    }
    return entries;
}

// reportVolumeOf = «las rotaciones del tablero según el resumen de los informes diarios» (reportVolume), del rango y
// de su periodo anterior. null si no se pudieron leer: el tablero sigue con lo de Mesas en vez de caerse entero.
async function reportVolumeOf(locals, { days, previousFrom, previousTo, shift }) {
    if (!locals.length) return reportVolume([], { days, previousFrom, previousTo, shift });
    try {
        const currentYear = Number(todayKey().slice(0, 4));
        const years = [];
        for (let year = Number(previousFrom.slice(0, 4)); year <= Math.min(Number(days[days.length - 1].slice(0, 4)), currentYear); year += 1) years.push(year);
        return reportVolume(await reportDayEntries(locals, years, currentYear), { days, previousFrom, previousTo, shift });
    } catch (error) {
        console.error('[rotationAnalytics] no se pudieron leer los informes diarios del tablero:', error?.message ?? error);
        return null;
    }
}

// reportEntries = «las entradas por local y año de los informes» (monthlyFromReports), de la caché o leídas
async function reportEntries(locals, years, currentYear) {
    const now = Date.now();
    const entries = [];
    for (const year of years) {
        const ttl = year < currentYear ? HISTORY_TTL_PAST : HISTORY_TTL_CURRENT;
        const missing = [];
        for (const local of locals) {
            const hit = HISTORY_CACHE.get(`${local._id}|${year}`);
            if (hit && now - hit.at < ttl) { if (hit.entry) entries.push(hit.entry); }
            else missing.push(local);
        }
        if (!missing.length) continue;
        const read = monthlyFromReports(await readReportYear(missing, year));
        const byLocal = new Map(read.map(entry => [entry.establishment, entry]));
        if (HISTORY_CACHE.size > HISTORY_CACHE_MAX) HISTORY_CACHE.clear();
        for (const local of missing) {
            const entry = byLocal.get(local._id) ?? null;
            HISTORY_CACHE.set(`${local._id}|${year}`, { at: now, entry });
            if (entry) entries.push(entry);
        }
    }
    return entries;
}

// GET /rotation/analytics/history?establishments=<id,id>&years=2024,2025,2026
// Las rotaciones de cada mes de esos años (por defecto, este y los dos anteriores) desde las DOS fuentes: los
// informes diarios (`reports`, que llevan años; con cuántos informes tuvo cada mes) y las rotaciones de Mesas
// (`rotations`, más precisas pero recientes). Las dos sin pedidos para llevar. Responde { years, reports, rotations,
// establishments } con 12 meses por año, en total y por local.
controller.getHistory = async (req, res) => {
    const query = await historyQueryValidate.validate(req.query, OPTIONS);
    const locals = await scopeOf(req.access, query.establishments);
    if (!locals) return forbidden(res);

    const currentYear = Number(todayKey().slice(0, 4));
    const years = (query.years?.length ? [...new Set(query.years)] : [currentYear - 2, currentYear - 1, currentYear])
        .filter(year => year <= currentYear)
        .sort((a, b) => a - b);
    if (!years.length || !locals.length) return res.status(200).json({ years, reports: combineMonthly([]), rotations: combineMonthly([]), establishments: [] });

    const [reports, groups] = await Promise.all([
        reportEntries(locals, years, currentYear),
        RotationModel.aggregate([
            {
                $match: {
                    establishment: { $in: objectIds(locals) },
                    operationalDate: { $gte: new Date(Date.UTC(years[0], 0, 1)), $lt: new Date(Date.UTC(years[years.length - 1] + 1, 0, 1)) },
                    ...NOT_TAKE_OUT,
                },
            },
            { $group: { _id: { establishment: '$establishment', year: { $year: '$operationalDate' }, month: { $month: '$operationalDate' } }, n: { $sum: 1 } } },
            { $project: { _id: 0, establishment: '$_id.establishment', year: '$_id.year', month: '$_id.month', n: 1 } },
        ]),
    ]);

    const fromReports = combineMonthly(reports);
    const fromRotations = combineMonthly(monthlyFromRotations(groups));
    const present = new Set([...fromReports.byEstablishment, ...fromRotations.byEstablishment].map(row => row._id));

    return res.status(200).json({
        years,
        reports: fromReports,
        rotations: fromRotations,
        establishments: locals.filter(local => present.has(local._id)).map(({ _id, name, franchise }) => ({ _id, name, franchise })),
    });
};



// GET /rotation/analytics/forecast?establishments=<id,id>&horizon=14
// Las predicciones (forecastReport): de todos los locales pedidos juntos y de cada uno, con las doce semanas
// anteriores. Trae además cómo se reparte el día de cada día de la semana (las ocho últimas semanas), y con eso las
// horas pico que se esperan en cada día predicho.
controller.getForecast = async (req, res) => {
    const { establishments, horizon } = await forecastQueryValidate.validate(req.query, OPTIONS);
    const locals = await scopeOf(req.access, establishments);
    if (!locals) return forbidden(res);

    const today = todayKey();
    const start = forecastHistoryStart(today);
    const base = { establishment: { $in: objectIds(locals) }, ...NOT_TAKE_OUT };

    const [daily, hours] = await Promise.all([
        RotationModel.aggregate([
            { $match: { ...base, operationalDate: { $gte: dayToDate(start), $lte: dayToDate(today) } } },
            { $group: { _id: { establishment: '$establishment', day: '$operationalDate' }, n: { $sum: 1 } } },
        ]),
        RotationModel.aggregate([
            { $match: { ...base, operationalDate: { $gte: dayToDate(addDays(today, -56)), $lt: dayToDate(today) } } },
            { $project: { day: '$operationalDate', hour: { $substrBytes: [{ $ifNull: ['$hourOccupies', ''] }, 0, 2] } } },
            { $match: { hour: { $regex: /^[0-2]\d$/ } } },
            { $group: { _id: { day: '$day', hour: '$hour' }, n: { $sum: 1 } } },
        ]),
    ]);

    // counts = «rotaciones por día», de todos juntos y de cada local
    const total = new Map();
    const perLocal = new Map();
    for (const { _id, n } of daily) {
        const day = dayKey(_id.day);
        total.set(day, (total.get(day) ?? 0) + n);
        const local = perLocal.get(String(_id.establishment)) ?? new Map();
        local.set(day, (local.get(day) ?? 0) + n);
        perLocal.set(String(_id.establishment), local);
    }

    const counts = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const { _id, n } of hours) {
        const hour = Number(_id.hour);
        if (hour >= 0 && hour < 24) counts[weekdayOf(dayKey(_id.day))][hour] += n;
    }
    const profile = hourProfile(counts);

    const report = forecastReport({ today, start, counts: total, horizon });
    if (report.available) {
        report.model.points = report.model.points.map(point => ({ ...point, peakHours: peakHoursOf(profile[weekdayOf(point.day)], point.value) }));
    }

    const names = namesOf(locals);
    const establishmentsRows = [...perLocal.entries()].map(([id, localCounts]) => {
        const local = forecastReport({ today, start, counts: localCounts, horizon: 7 });
        return {
            _id: id,
            name: names.get(id)?.name ?? '',
            franchise: names.get(id)?.franchise ?? '',
            available: local.available,
            reason: local.available ? null : local.reason,
            month: local.available ? local.month : null,
            nextMonth: local.available ? local.nextMonth : null,
            previousMonth: local.previousMonth,
            nextWeek: local.available ? local.nextWeek : null,
            trendPerWeek: local.available ? local.model.trendPerWeek : null,
            accuracy: local.available ? local.backtest?.accuracy ?? null : null,
        };
    }).sort((a, b) => (b.month?.projected ?? -1) - (a.month?.projected ?? -1));

    return res.status(200).json({ today, horizon, ...report, hourProfile: profile, establishments: establishmentsRows });
};



// ALERT_ID_MARGIN_S = «cuánto antes y después del rango se mira por _id»: tres días
const ALERT_ID_MARGIN_S = 3 * 86_400;

// GET /rotation/analytics/alerts?establishments=<id,id>&from=AAAA-MM-DD&to=AAAA-MM-DD&shift=day|night
// Las alertas APROBADAS (novedades validadas) del rango, contadas por categoría, por alerta del catálogo, por local,
// por día operativo y por hora (alertsBreakdown). Las que no se aprobaron no cuentan: pudieron rechazarse.
controller.getAlerts = async (req, res) => {
    const query = await analyticsQueryValidate.validate(req.query, OPTIONS);
    const locals = await scopeOf(req.access, query.establishments);
    if (!locals) return forbidden(res);
    const { from, to } = rangeOf(query);

    // El día operativo empieza a las 08:00 de Caracas: de las 08:00 de `from` a las 08:00 del día siguiente a `to`
    const start = moment.tz(`${from} 08:00`, 'YYYY-MM-DD HH:mm', REPORT_TZ).toDate();
    const end = moment.tz(`${addDays(to, 1)} 08:00`, 'YYYY-MM-DD HH:mm', REPORT_TZ).toDate();
    const ids = objectIds(locals);

    // La colección de novedades no tiene más índice que el de _id, y pasa del millón: filtrar solo por `date` la recorre
    // entera (segundos). El _id lleva el instante en que se creó, que es el de `date` (medido: la misma hora en las
    // últimas 20 000), así que se acota primero por _id —con ALERT_ID_MARGIN_S de margen, por si alguna se creó
    // después— y luego se filtra por `date`, exacto.
    const idFrom = Types.ObjectId.createFromTime(Math.floor(start.getTime() / 1000) - ALERT_ID_MARGIN_S);
    const idTo = Types.ObjectId.createFromTime(Math.floor(end.getTime() / 1000) + ALERT_ID_MARGIN_S);

    const groups = await NoveltieModel.aggregate([
        {
            $match: {
                _id: { $gte: idFrom, $lt: idTo },
                $or: [{ establishment: { $in: ids } }, { 'local.idLocal': { $in: ids } }],
                'validationResult.isApproved': true,
                date: { $gte: start, $lt: end },
                ...(query.shift ? { shift: query.shift } : {}),
            },
        },
        {
            $project: {
                establishment: { $ifNull: ['$establishment', '$local.idLocal'] },
                menuRef: 1,
                day: { $dateToString: { format: '%Y-%m-%d', date: { $subtract: ['$date', 8 * 3600 * 1000] }, timezone: REPORT_TZ } },
                hour: { $hour: { date: '$date', timezone: REPORT_TZ } },
            },
        },
        { $group: { _id: { establishment: '$establishment', menuRef: '$menuRef', day: '$day', hour: '$hour' }, n: { $sum: 1 } } },
        { $project: { _id: 0, establishment: '$_id.establishment', menuRef: '$_id.menuRef', day: '$_id.day', hour: '$_id.hour', n: 1 } },
    ]).option({ maxTimeMS: CURSOR_MAX_MS });

    const menuIds = [...new Set(groups.map(group => group.menuRef).filter(Boolean).map(String))];
    const menus = await MenuModel.find({ _id: { $in: menuIds } }).select('es en category').lean();
    const catalog = new Map(menus.map(menu => [String(menu._id), { name: menu.es ?? null, nameEn: menu.en ?? null, category: menu.category ?? null }]));

    const breakdown = alertsBreakdown(groups, catalog, { from, to });
    const names = namesOf(locals);
    return res.status(200).json({
        from,
        to,
        shift: query.shift ?? null,
        ...breakdown,
        establishments: breakdown.establishments.map(row => ({ ...row, name: names.get(row._id)?.name ?? '', franchise: names.get(row._id)?.franchise ?? '' })),
    });
};



// GET /rotation/analytics/query?metric=&groupBy=&splitBy=&stat=&establishments=&from=&to=&shift=&weekdays=&hourFrom=
//     &hourTo=&dishType=&takeOut=&limit=
// La consulta a medida (createQuery): qué medir, por qué agrupar, contra qué partir y con qué filtros, todo de listas
// cerradas. Una combinación que no tiene sentido (por plato una medida de mesas) responde 400 con el porqué.
controller.runQuery = async (req, res) => {
    const spec = await customQueryValidate.validate(req.query, OPTIONS);
    const problem = queryProblem(spec);
    if (problem) return res.status(400).json({ status: 400, error: 'Bad request', message: problem });

    const locals = await scopeOf(req.access, spec.establishments);
    if (!locals) return forbidden(res);
    const { from, to } = rangeOf(spec);

    const names = namesOf(locals);
    const query = createQuery(spec, {
        from,
        to,
        nameOf: id => names.get(id)?.name ?? '',
        franchiseOf: id => names.get(id)?.franchise ?? '',
    });
    await stream(rotationFilter(locals, from, to, spec.shift), query);

    return res.status(200).json({ from, to, shift: spec.shift ?? null, ...query.result() });
};



export default controller;
