import * as yup from 'yup';
import { Types } from 'mongoose';
import { isRealDay, SHIFTS } from '../rotation/rotation.schema.js';
import { QUERY_METRICS, QUERY_DIMENSIONS, QUERY_STATS, QUERY_TAKE_OUT } from './rotationAnalytics.lib.js';



// ══════════════════════════════════════════════════════════════════════
// LA VALIDACIÓN DE LAS PREGUNTAS A LA ANALÍTICA
// ══════════════════════════════════════════════════════════════════════
// Todo llega por la query (son GET: las llaves de solo lectura también pueden leer). Se valida con
// { abortEarly: false, stripUnknown: true }: lo que no esté aquí se descarta.



// MAX_ANALYTICS_DAYS = «cuántos días se pueden pedir de una vez»: un año entero y un poco más, para comparar un mes
// con el mismo del año anterior. Las rotaciones se recorren con un cursor, sin cargarlas todas a la vez.
export const MAX_ANALYTICS_DAYS = 400;

// MAX_HISTORY_YEARS = «cuántos años de informes de una vez»
export const MAX_HISTORY_YEARS = 6;

const DAY_MS = 86_400_000;
const daysBetween = (from, to) => Math.round((new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / DAY_MS) + 1;

// csv = «una lista separada por comas», que llega como texto ('a,b') o repetida (?x=a&x=b)
const csv = (value) => {
    if (value == null || value === '') return undefined;
    const list = (Array.isArray(value) ? value : String(value).split(',')).map(item => String(item).trim()).filter(Boolean);
    return list.length ? list : undefined;
};

// establishments = «los locales pedidos»: ObjectIds separados por comas; sin nada, todos los que puede ver
const establishments = () => yup.array()
    .transform((_, original) => csv(original))
    .of(yup.string().test('objectId', 'Cada local debe ser un ObjectId válido', value => Types.ObjectId.isValid(value)))
    .max(300, 'Como mucho 300 locales de una vez');

const day = (label) => yup.string()
    .matches(/^\d{4}-\d{2}-\d{2}$/, `${label} va con formato AAAA-MM-DD`)
    .test('realDay', `${label} no existe`, isRealDay);

// range = «de un día a otro»: los dos opcionales (el controlador pone los últimos 30 días), en orden y sin pasar de
// MAX_ANALYTICS_DAYS
const range = {
    from: day('El día de inicio'),
    to: day('El día final')
        .test('order', 'El día final no puede ser anterior al de inicio', function (to) {
            const { from } = this.parent;
            return !from || !to || from <= to;
        })
        .test('span', `Como mucho ${MAX_ANALYTICS_DAYS} días de una vez`, function (to) {
            const { from } = this.parent;
            return !from || !to || daysBetween(from, to) <= MAX_ANALYTICS_DAYS;
        }),
};

const shift = yup.string().oneOf([...SHIFTS], 'El turno es day o night');


// GET /rotation/analytics, /rotation/analytics/alerts
export const analyticsQueryValidate = yup.object({
    establishments: establishments(),
    ...range,
    shift,
});


// GET /rotation/analytics/history
export const historyQueryValidate = yup.object({
    establishments: establishments(),
    years: yup.array()
        .transform((_, original) => csv(original))
        .of(yup.number().typeError('Cada año es un número').integer().min(2015, 'Ningún año antes de 2015').max(2100))
        .max(MAX_HISTORY_YEARS, `Como mucho ${MAX_HISTORY_YEARS} años de una vez`),
});


// GET /rotation/analytics/forecast
export const forecastQueryValidate = yup.object({
    establishments: establishments(),
    horizon: yup.number().typeError('El horizonte es un número de días').integer().min(7, 'Al menos 7 días').max(31, 'Como mucho 31 días').default(14),
});


// GET /rotation/analytics/query — la consulta a medida (las combinaciones las revisa queryProblem)
const hour = (label) => yup.number().typeError(`${label} es una hora de 0 a 23`).integer().min(0, `${label} es una hora de 0 a 23`).max(23, `${label} es una hora de 0 a 23`);

export const customQueryValidate = yup.object({
    establishments: establishments(),
    ...range,
    shift,
    metric: yup.string().oneOf(Object.keys(QUERY_METRICS), 'Esa medida no existe').required('Falta qué medir (metric)'),
    groupBy: yup.string().oneOf(Object.keys(QUERY_DIMENSIONS), 'No se puede agrupar por eso').required('Falta por qué agrupar (groupBy)'),
    splitBy: yup.string().oneOf(Object.keys(QUERY_DIMENSIONS), 'No se puede partir por eso'),
    stat: yup.string().oneOf([...new Set(Object.values(QUERY_STATS).flat())], 'Esa estadística no existe'),
    weekdays: yup.array()
        .transform((_, original) => csv(original))
        .of(yup.number().typeError('Los días van de 0 (lunes) a 6 (domingo)').integer().min(0).max(6)),
    hourFrom: hour('La hora de inicio'),
    hourTo: hour('La hora final'),
    dishType: yup.string().trim().max(80),
    takeOut: yup.string().oneOf(QUERY_TAKE_OUT, 'Para llevar: auto, include, exclude u only').default('auto'),
    limit: yup.number().typeError('El límite es un número').integer().min(1).max(60).default(25),
});
