import * as yup from 'yup';
import { objectId, time, isRealDay, SHIFTS } from '../rotation/rotation.schema.js';



// ══════════════════════════════════════════════════════════════════════
// LA VALIDACIÓN DE LA VERIFICACIÓN DE UN TURNO
// ══════════════════════════════════════════════════════════════════════
// Lo que entra en cada endpoint de /shift-verification. Se valida con
// { abortEarly: false, stripUnknown: true }: lo que no esté aquí se descarta, y
// quién verifica sale siempre de la sesión, nunca del body.



// PASSES = «las dos verificaciones de un turno»: la primera y la segunda, cada una de una persona
export const PASSES = [1, 2];

// CHECK_STATUSES = «lo que dice una verificación de una rotación o de un toque»: que está en el video
// ('confirmed') o que no está ('notFound')
export const CHECK_STATUSES = ['confirmed', 'notFound'];

// ORIGINS = «quién la anotó»: el operador desde Jarvis Express ('operator') o el verificador, que la sacó del
// video porque el operador no la había anotado ('verification': recuperada)
export const ORIGINS = ['operator', 'verification'];

// HISTORY_ACTIONS = «lo que queda apuntado en el historial de una verificación», con quién y cuándo
//   claim / resume / take / release   alguien la tomó, la reanudó, se la quitó a otro o la soltó
//   mark                              marcó (o desmarcó) una rotación o un toque: de qué a qué
//   recoverRotation / recoverTouch    añadió una rotación o un toque que el operador no anotó
//   close                             cerró la verificación
//   correctTable                      corrigió el número de mesa de una rotación (from → to)
//   correctManager                    corrigió el gerente de un toque (el nombre de antes → el nuevo)
//   correctTouchTime                  corrigió las horas de un toque ('12:57:49–12:58:31' → '12:50:00–12:50:42')
//   correctOccupies / correctBreakUp / correctCleaning
//                                     corrigió la hora de Ocupa, Desocupa o Limpieza de una rotación ('13:50:10' →
//                                     '13:52:24'; de '' si el operador no la anotó)
export const HISTORY_ACTIONS = ['claim', 'resume', 'take', 'release', 'mark', 'recoverRotation', 'recoverTouch', 'close', 'correctTable', 'correctManager', 'correctTouchTime', 'correctOccupies', 'correctFirstAttention', 'correctBreakUp', 'correctCleaning'];

// MOMENT_ACTIONS = «las horas de una rotación que corrige la verificación, y la línea que deja cada una en el
// historial» (Ocupa, 1ra atención, Desocupa y Limpieza)
export const MOMENT_ACTIONS = {
    hourOccupies: 'correctOccupies',
    hourFirstAttention: 'correctFirstAttention',
    breakUp: 'correctBreakUp',
    tableCleaning: 'correctCleaning',
};

// MOMENT_FIELDS = «esas horas»: Ocupa, 1ra atención, Desocupa y Limpieza
export const MOMENT_FIELDS = Object.keys(MOMENT_ACTIONS);

// DELAY_KINDS = «las demoras de una mesa»: de primera atención (de Ocupa a 1ra atención) y de limpieza (de Desocupa
// a Limpieza)
export const DELAY_KINDS = ['attention', 'cleaning'];


// pass = «una de las dos verificaciones», 1 o 2
const pass = () => yup.number()
    .typeError('La verificación es 1 o 2')
    .oneOf(PASSES, 'La verificación es 1 o 2')
    .required('Falta qué verificación es: 1 o 2');

// day = «un día operativo AAAA-MM-DD que exista»
const day = () => yup.string()
    .required('Falta el día operativo (AAAA-MM-DD)')
    .test('day', 'El día debe ser AAAA-MM-DD y existir', isRealDay);

// clock = «una hora HH:MM:SS que no puede faltar»: required ya rechaza el '' que pone time() por defecto
const clock = (message) => time().required(message);



// ── GET /shift-verification?day=AAAA-MM-DD[&establishment=<id>] ──────
// Cómo va la verificación de cada local ese día operativo, turno por turno.

export const summaryQueryValidate = yup.object({
    day: day(),
    establishment: objectId('El establecimiento debe ser un ObjectId válido'),
});


// ── GET /shift-verification/marks?establishment=<id>&day=AAAA-MM-DD: las marcas de un local, para Mesas ──
export const marksQueryValidate = yup.object({
    day: day(),
    establishment: objectId('El establecimiento debe ser un ObjectId válido').required('Falta el establecimiento'),
});


// ── POST /shift-verification: abrir la de un local, un día y un turno ──

export const openValidate = yup.object({
    establishment: objectId('El establecimiento debe ser un ObjectId válido').required('Falta el establecimiento'),
    day: day(),
    shift: yup.string()
        .oneOf(SHIFTS, `El turno solo puede ser ${SHIFTS.map(shift => `«${shift}»`).join(' o ')}`)
        .required('Falta el turno'),
});


// verificationIdValidate = «el _id de una verificación», el de la ruta
export const verificationIdValidate = objectId('El id de la verificación debe ser un ObjectId válido')
    .required('Falta el id de la verificación');

// rotationIdValidate = «el _id de una rotación», el de la ruta del toque recuperado
export const rotationIdValidate = objectId('El id de la rotación debe ser un ObjectId válido')
    .required('Falta el id de la rotación');


// ── PUT /shift-verification/id=<_id>/check: marcar una rotación o uno de sus toques ──
// Sin `touch` se marca la rotación; con él, ese toque de la rotación. `status` null quita la marca.

export const checkValidate = yup.object({
    pass: pass(),
    rotation: objectId('La rotación debe ser un ObjectId válido').required('Falta la rotación'),
    touch: objectId('El toque debe ser un ObjectId válido').nullable().default(null),
    status: yup.string()
        .nullable()
        .oneOf([...CHECK_STATUSES, null], `Lo que dice la verificación solo puede ser ${CHECK_STATUSES.map(status => `«${status}»`).join(' o ')}, o null para quitarlo`)
        .defined('Falta lo que dice la verificación'),
    note: yup.string().trim().max(500, 'La nota va en 500 caracteres como mucho').default(''),
});


// ── POST /shift-verification/id=<_id>/rotation: una rotación que el operador no anotó ──
// Sale del video: se crea como rotación de verdad (recovered: true), en el día y el turno de la verificación.
// Es de una mesa: un pedido para llevar ('#110') no se recupera aquí.

export const recoveredRotationValidate = yup.object({
    pass: pass(),
    tableNumber: yup.string().trim()
        .required('Falta el número de mesa')
        .test('table', 'Una rotación recuperada es de una mesa, no un pedido para llevar', value => !String(value ?? '').startsWith('#')),
    hourOccupies: clock('Falta la hora de Ocupa (HH:MM:SS)'),
    hourFirstAttention: time(),
    breakUp: time(),
    tableCleaning: time(),
});


// ── POST /shift-verification/id=<_id>/rotation=<_id>/touch: un toque que el operador no anotó ──

export const recoveredTouchValidate = yup.object({
    pass: pass(),
    ref: objectId('El gerente del toque debe ser un ObjectId válido').nullable().default(null),
    name: yup.string().trim().required('Falta el gerente del toque'),
    hourTouch: clock('Falta la hora de inicio del toque (HH:MM:SS)'),
    hourTouchFinish: time(),
});


// touchIdValidate = «el _id de un toque», el de la ruta de la corrección del gerente
export const touchIdValidate = objectId('El id del toque debe ser un ObjectId válido')
    .required('Falta el id del toque');


// ── PUT /shift-verification/id=<_id>/rotation=<_id>: corregir el número de mesa (lo vio mal el operador) ──
// Es de una mesa: no se convierte en un pedido para llevar ('#110'), que no se verifica.

export const tableCorrectionValidate = yup.object({
    pass: pass(),
    tableNumber: yup.string().trim()
        .required('Falta el número de mesa')
        .max(20, 'El número de mesa va en 20 caracteres como mucho')
        .test('table', 'Una rotación de la verificación es de una mesa, no un pedido para llevar', value => !String(value ?? '').startsWith('#')),
});


// ── PUT /shift-verification/id=<_id>/rotation=<_id>/touch=<_id>: corregir el gerente de un toque ──
// (alguien marcó el gerente que no era). `ref` es el gerente del local (su _id) o null si no tiene botón; `name`, su
// nombre, como el de un toque al guardarlo.

export const managerCorrectionValidate = yup.object({
    pass: pass(),
    ref: objectId('El gerente del toque debe ser un ObjectId válido').nullable().default(null),
    name: yup.string().trim().required('Falta el gerente del toque'),
});


// ── PUT /shift-verification/id=<_id>/rotation=<_id>/touch=<_id>/time: corregir las horas de un toque ──
// (pedido del usuario: «también poder editar el tiempo de la mesa», en los toques: el operador lo apuntó a otra hora
// de la que se ve en el video). El inicio no puede faltar; el fin puede ir vacío (los toques de antes de existir el
// campo) y, si va, no puede ser anterior al inicio en el orden del día operativo: antes de las 08:00 es de la
// madrugada siguiente.

// OPENS_AT_SECONDS = «a qué hora abre la jornada», en segundos desde las 00:00 (OPENS_AT en shiftVerification.lib.js)
const OPENS_AT_SECONDS = 8 * 3600;

// operationalOrder = «una hora 'HH:MM:SS' en el orden del día operativo», en segundos; null si no es una hora
const operationalOrder = (clockText) => {
    const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(String(clockText ?? ''));
    if (!match) return null;
    const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    return seconds < OPENS_AT_SECONDS ? seconds + 24 * 3600 : seconds;
};

export const touchTimeCorrectionValidate = yup.object({
    pass: pass(),
    hourTouch: clock('Falta la hora de inicio del toque (HH:MM:SS)'),
    hourTouchFinish: time(),
}).test('order', 'El toque no puede terminar antes de empezar', (value) => {
    const start = operationalOrder(value?.hourTouch);
    const end = operationalOrder(value?.hourTouchFinish);
    return start === null || end === null || end >= start;
});


// ── PUT /shift-verification/id=<_id>/rotation=<_id>/time: corregir una hora de la rotación ──
// (pedido del usuario, 2026-12-05): la de Ocupa, la de Desocupa o la de Limpieza, como se ve en el video. `field` dice
// cuál; `value` es la hora, que no puede faltar (si el operador no la anotó, la verificación la pone). Que vaya en orden
// con las otras —Ocupa, Desocupa, Limpieza— lo mira momentOrderProblem con la rotación delante.
export const momentTimeCorrectionValidate = yup.object({
    pass: pass(),
    field: yup.string()
        .oneOf(MOMENT_FIELDS, 'Solo se corrigen las horas de Ocupa, 1ra atención, Desocupa y Limpieza')
        .required('Falta qué hora se corrige: hourOccupies, hourFirstAttention, breakUp o tableCleaning'),
    value: clock('Falta la hora corregida (HH:MM:SS)'),
});

// MOMENT_NAMES = «cómo se llama cada hora», para los mensajes y el historial
export const MOMENT_NAMES = {
    hourOccupies: 'Ocupa',
    hourFirstAttention: '1ra atención',
    breakUp: 'Desocupa',
    tableCleaning: 'Limpieza',
};

// momentOrderProblem = «la hora corregida no va en orden con las otras de la rotación»: Ocupa antes que 1ra atención,
// 1ra atención antes que Desocupa, y Desocupa antes que Limpieza, en el orden del día operativo (la madrugada va después).
// Las que faltan no cuentan. El mensaje para el 400, o null si va bien.
export function momentOrderProblem(rotation, field, value) {
    const times = {
        hourOccupies: rotation?.hourOccupies ?? '',
        hourFirstAttention: rotation?.hourFirstAttention ?? '',
        breakUp: rotation?.breakUp ?? '',
        tableCleaning: rotation?.tableCleaning ?? '',
        [field]: value,
    };
    const order = MOMENT_FIELDS.map(name => ({ name, at: operationalOrder(times[name]) })).filter(moment => moment.at !== null);
    for (let index = 1; index < order.length; index += 1) {
        if (order[index].at < order[index - 1].at) return `${MOMENT_NAMES[order[index].name]} no puede ir antes de ${MOMENT_NAMES[order[index - 1].name]}`;
    }
    return null;
}


// ── PUT /shift-verification/id=<_id>/close: cerrar una de las dos ──

export const closeValidate = yup.object({
    pass: pass(),
});


// ── LOS COMENTARIOS DE CADA VERIFICACIÓN (pedido del usuario) ──
// Quien revisa una verificación deja lo que tenga que decir de ella; si habla de una rotación en concreto, apunta a
// ella. Quién lo escribe sale de la sesión, nunca del body.

// COMMENT_MAX = «lo más largo que puede ser un comentario», en caracteres
export const COMMENT_MAX = 1000;

// commentText = «el texto de un comentario»: sin espacios de sobra, no vacío y no más largo que COMMENT_MAX
const commentText = () => yup.string().trim()
    .required('Falta el comentario')
    .max(COMMENT_MAX, `El comentario va en ${COMMENT_MAX} caracteres como mucho`);

// POST /shift-verification/id=<_id>/comment: { pass, rotation?, text }. `rotation`, la rotación a la que apunta
// (una de la verificación), o null si es de toda la verificación.
export const commentValidate = yup.object({
    pass: pass(),
    rotation: objectId('La rotación debe ser un ObjectId válido').nullable().default(null),
    text: commentText(),
});

// PUT /shift-verification/id=<_id>/comment=<_id>: { text }. Solo cambia el texto; a qué apunta, no.
export const commentEditValidate = yup.object({
    text: commentText(),
});

// commentIdValidate = «el _id de un comentario», el de la ruta
export const commentIdValidate = objectId('El id del comentario debe ser un ObjectId válido')
    .required('Falta el id del comentario');
