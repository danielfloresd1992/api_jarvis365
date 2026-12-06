import { toMinutes } from '../schedules/schedule.logic.js';


/*  EL TURNO DE UNA ROTACIÓN, DIURNO O NOCTURNO, LO DECIDE EL SERVIDOR (pedido del usuario, 2026-12-05)
 *
 *  Sale de su hora de Ocupa y del cambio de turno del horario del local (Schedules.shiftChange, uno por día de la
 *  semana): si Ocupa es del cambio de turno en adelante, es nocturna; si no, diurna. «El horario creado define la regla
 *  en el servidor».
 *
 *  Las dos horas no son del mismo reloj. El cambio de turno del horario está en la hora del SERVIDOR (MONITORING_TZ,
 *  Caracas), como el resto del horario. Ocupa la escribe Jarvis Express con la hora del LOCAL (la de Windows del equipo,
 *  la misma de la tablet). En un local de USA (usesUsTimezone) con el invierno en vigor (usWinterActive) el local va una
 *  hora por detrás del servidor, y el horario usa sus versiones de invierno (shiftChangeWinter):
 *
 *      Francisca Doral       cambio de turno                 Ocupa (hora del local)    turno
 *      horario normal        17:00 del servidor              16:59                     diurno
 *                                                            17:00                     nocturno
 *      invierno              18:00 del servidor              16:59 (17:59 servidor)    diurno
 *                                                            17:00 (18:00 servidor)    nocturno
 *
 *  Para el operador es siempre lo mismo —desde las 17:00 de su reloj, nocturno—, pero quien decide si el corte es a
 *  las 17:00 o a las 18:00 del servidor es el horario de ese local.
 *
 *  Una Ocupa de pasada la medianoche (antes de las 08:00, cuando empieza el día operativo de Mesas) es todavía la
 *  noche de su día operativo: nocturna. El día de la semana es el de su día operativo (operationalDate).
 *
 *  Sin Ocupa (un pedido para llevar, o todavía sin escribir), sin horario o sin cambio de turno para ese día, no se
 *  decide nada (null): la rotación se queda con el turno que traiga.
 *
 *  LOS TOQUES DE GERENTE también llevan el suyo (pedido del usuario, 2026-12-05: para segmentar los toques entre
 *  diurno y nocturno). Sale de la hora del PROPIO toque (hourTouch), con la misma regla: un toque de las 17:10 en una
 *  mesa sentada a las 16:50 es nocturno, el turno del gerente que lo hizo. Como la dimensión «hora» de la analítica,
 *  que también usa la del toque. Sin hora que decida, el de su rotación (stampShifts).
 *
 *  Puro, sin base de datos: quien llama trae el horario y el interruptor del invierno (decideShifts, en
 *  rotationShift.service.js).
 */


// US_WINTER_OFFSET_MINUTES = «cuánto va el local de USA por detrás del servidor en invierno»: Doral (hora del Este,
// UTC-5 en invierno) frente a Caracas (UTC-4). En verano van a la par.
export const US_WINTER_OFFSET_MINUTES = 60;

// OPERATIONAL_DAY_STARTS = «cuándo empieza el día operativo de Mesas», en minutos: las 08:00 del local
const OPERATIONAL_DAY_STARTS = 8 * 60;

// DAY_MINUTES = «un día entero», en minutos
const DAY_MINUTES = 24 * 60;


// weekdayOf = «el día de la semana de un día operativo» (0 = domingo … 6 = sábado, como Schedules): de la fecha que
// guarda la API (la medianoche UTC de ese día) o de un 'AAAA-MM-DD'. null si no es un día.
export function weekdayOf(operationalDate) {
    const date = typeof operationalDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(operationalDate)
        ? new Date(`${operationalDate}T00:00:00.000Z`)
        : new Date(operationalDate ?? NaN);
    return Number.isFinite(date.getTime()) ? date.getUTCDay() : null;
}


// usesWinter = «a este local le toca el horario de invierno»: es de USA y el invierno está en vigor (como pickSchedule)
export const usesWinter = (schedule, winterActive) => Boolean(winterActive) && Boolean(schedule?.usesUsTimezone);


// shiftChangeOf = «el cambio de turno de un día», en minutos de la hora del servidor, o null si el horario no lo tiene.
// Uno de antes de las 08:00 cae pasada la medianoche: se cuenta al final del día.
export function shiftChangeOf(schedule, weekday, winterActive = false) {
    const changes = usesWinter(schedule, winterActive) ? schedule?.shiftChangeWinter : schedule?.shiftChange;
    const change = (Array.isArray(changes) ? changes : []).find(item => Number(item?.dayMonitoring) === weekday);
    const minutes = toMinutes(change?.at);
    if (minutes === null) return null;
    return minutes < OPERATIONAL_DAY_STARTS ? minutes + DAY_MINUTES : minutes;
}


/*  shiftAtTime = «el turno de una hora del local» en su día operativo: 'day', 'night', o null si no se puede decidir
 *  (sin hora, sin horario o sin cambio de turno ese día). La regla de arriba, para Ocupa o para un toque.
 *
 *  @param {string}      time             la hora, 'HH:MM:SS' o 'HH:MM', en la hora del local
 *  @param {Date|string} operationalDate  su día operativo
 *  @param {object}      schedule         el horario del local (Schedules), o null
 *  @param {boolean}     winterActive     el invierno de USA está en vigor (isDaylightSavingTime.usWinterActive)
 */
export function shiftAtTime({ time, operationalDate, schedule, winterActive = false }) {
    const minutes = toMinutes(String(time ?? '').trim());
    if (minutes === null || !schedule) return null;

    const weekday = weekdayOf(operationalDate);
    if (weekday === null) return null;

    const change = shiftChangeOf(schedule, weekday, winterActive);
    if (change === null) return null;

    // inServer = «la hora en la del servidor», contada desde el principio de su día operativo
    const afterMidnight = minutes < OPERATIONAL_DAY_STARTS ? DAY_MINUTES : 0;
    const inServer = minutes + afterMidnight + (usesWinter(schedule, winterActive) ? US_WINTER_OFFSET_MINUTES : 0);

    return inServer >= change ? 'night' : 'day';
}


// localShiftChangeOf = «a qué hora del LOCAL empieza el turno nocturno ese día operativo»: 'HH:MM', o null si el horario
// no lo dice. El cambio de turno del horario está en la hora del servidor: en un local de USA con el invierno en vigor,
// el local va una hora por detrás (las 18:00 del servidor son las 17:00 del local). Lo que se le enseña a quien
// verifica, que compara con las horas de Mesas, que son las del local.
export function localShiftChangeOf({ operationalDate, schedule, winterActive = false }) {
    const weekday = weekdayOf(operationalDate);
    if (weekday === null || !schedule) return null;
    const change = shiftChangeOf(schedule, weekday, winterActive);
    if (change === null) return null;
    const local = (change - (usesWinter(schedule, winterActive) ? US_WINTER_OFFSET_MINUTES : 0) + DAY_MINUTES) % DAY_MINUTES;
    return `${String(Math.floor(local / 60)).padStart(2, '0')}:${String(local % 60).padStart(2, '0')}`;
}


// shiftOfRotation = «el turno de una rotación»: el de su hora de Ocupa (shiftAtTime), o null
export const shiftOfRotation = ({ hourOccupies, operationalDate, schedule, winterActive = false }) =>
    shiftAtTime({ time: hourOccupies, operationalDate, schedule, winterActive });


// shiftOfTouch = «el turno de un toque»: el de su propia hora (hourTouch) y, si esa no decide, el de su rotación
export const shiftOfTouch = ({ touch, rotationShift = null, operationalDate, schedule, winterActive = false }) =>
    shiftAtTime({ time: touch?.hourTouch, operationalDate, schedule, winterActive }) ?? rotationShift ?? null;


/*  stampShifts = «poner el turno que decide el servidor en una rotación y en cada uno de sus toques»
 *
 *  Cambia la rotación que recibe (un documento de Mongoose o un objeto cualquiera con shift, hourOccupies,
 *  operationalDate y touch). La rotación toma el de su Ocupa si se puede decidir; si no, se queda con el que traiga.
 *  Cada toque, el de su hora o, sin ella, el de la rotación (shiftOfTouch). Lo que el cliente mande en el toque no
 *  cuenta: el turno del toque es siempre del servidor.
 *
 *  Devuelve { rotation, touches, overruled }: si cambió el de la rotación, cuántos toques cambiaron y, de esos, cuántos
 *  traían de Mesas un turno distinto ('day' o 'night'). Si cambió el de la rotación o hay alguno de esos, Mesas tiene
 *  que recibir la del servidor (`held`). Un toque que llega sin turno (un Jarvis de antes) no cuenta: no pensaba nada.
 */
export function stampShifts(rotation, { schedule, winterActive = false }) {
    const operationalDate = rotation.operationalDate;

    const decided = shiftOfRotation({ hourOccupies: rotation.hourOccupies, operationalDate, schedule, winterActive });
    const rotationChanged = Boolean(decided) && rotation.shift !== decided;
    if (rotationChanged) rotation.shift = decided;

    let touches = 0;
    let overruled = 0;
    for (const touch of rotation.touch ?? []) {
        const shift = shiftOfTouch({ touch, rotationShift: rotation.shift, operationalDate, schedule, winterActive });
        if ((touch.shift ?? null) === shift) continue;
        if (touch.shift === 'day' || touch.shift === 'night') overruled += 1;
        touch.shift = shift;
        touches += 1;
    }

    return { rotation: rotationChanged, touches, overruled };
}
