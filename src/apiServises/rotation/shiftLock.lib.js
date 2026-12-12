import { SHIFTS } from './rotation.schema.js';
import { isTakeOutTable, sameTouch, plainTouch } from './rotation.lib.js';


/*  UN TURNO VERIFICADO YA NO SE CAMBIA (pedido del usuario, 2026-12-09)
 *
 *  «Cuando una verificación diurna se cierra, en Registros debería bloquear el turno que se verificó.» En cuanto se
 *  cierra la VERIFICACIÓN 1 de un turno —diurno o nocturno, de un local y un día operativo—, el operador ya no cambia
 *  nada de ese turno, ni desde Mesas ni desde Registros: lo que entra después ya no lo ha visto nadie. El 8 de diciembre
 *  la cola de un equipo que estuvo sin internet subió once toques siete minutos después de cerrar la verificación 1, y
 *  se quedaron sin verificar. Decisiones del usuario, el mismo día: bloquea el cierre de la 1, lo que llega tarde se
 *  RECHAZA (lo que falte lo recupera la 2 del video) y el bloqueo vale también para Mesas.
 *
 *  Lo de cada turno, en una rotación:
 *
 *      lo de la rotación misma    su turno, el de su Ocupa: mesa, Ocupa, 1ra atención, tickets y sus avisos (OWN_FIELDS)
 *      Desocupa y Limpieza        el de su hora, y vacías, el de la rotación (MOMENTS)
 *      cada toque                 el suyo (touch.shift, que pone el servidor), o el de su hora
 *
 *  Así una mesa diurna que sigue de noche —Ocupa 16:55, Desocupa 17:16— conserva abierto lo nocturno hasta que se
 *  cierra la verificación nocturna, como en la verificación (rotaciones heredadas). Llenar una Desocupa vacía con una
 *  hora nocturna se puede; llevar algo a un turno cerrado, no.
 *
 *  Los pedidos para llevar no se verifican: no se bloquean.
 *
 *  La verificación 2 sigue corrigiendo desde Client365, por su camino (/shift-verification): esto es solo para el
 *  operador. Todo es puro: quien llama trae los turnos cerrados y el reloj de turnos del local (shiftLock.service.js).
 *
 *      lockState = { closed, shiftOf }
 *          closed   Map turno → { shift, at, by }: los turnos con la verificación 1 cerrada (closedShiftsOf)
 *          shiftOf  (hora del local) → 'day' | 'night' | null: el reloj de turnos del local ese día
 */


// SHIFT_NAMES = «cada turno, dicho»
export const SHIFT_NAMES = { day: 'diurno', night: 'nocturno' };

// LOCKED_CODE = «el código de la respuesta de un turno cerrado» (423): Jarvis-express365 lo distingue de lo verificado
export const LOCKED_CODE = 'shiftClosed';

// OWN_FIELDS = «lo de la rotación misma»: va con el turno de la rotación (el de su Ocupa). Su turno (`shift`) no está:
// lo decide siempre el servidor (decideShifts), y si Mesas pensaba otro ya recibe la del servidor.
export const OWN_FIELDS = ['tableNumber', 'takeOut', 'recovered', 'date', 'hourOccupies', 'hourFirstAttention', 'firstAttentionDelay', 'firstAttentionWarning', 'process'];

// PROCESS_FIELDS = «lo de un ticket que se compara»: lo que sube Mesas, sin el _id que pone Mongo
const PROCESS_FIELDS = ['ticketNumber', 'dishType', 'orderTaking', 'markedReadyOnTablet', 'readyInTheKitchen', 'dishDelivery', 'preparationDelay', 'earlyMarkDelay', 'clientId', 'key', 'edited'];

// MOMENTS = «las horas que pueden caer en el turno siguiente», con lo que va con cada una: la demora y el aviso de la
// limpieza van con la Limpieza
export const MOMENTS = { breakUp: ['breakUp'], tableCleaning: ['tableCleaning', 'cleaningDelay', 'cleaningWarning'] };

// MOMENT_OF = «a qué hora pertenece cada campo de MOMENTS»
const MOMENT_OF = Object.fromEntries(Object.entries(MOMENTS).flatMap(([moment, fields]) => fields.map(field => [field, moment])));

// NO_LOCK_STATE = «ningún turno cerrado»
export const NO_LOCK_STATE = Object.freeze({ closed: new Map(), shiftOf: () => null });


// idOf = «el _id de algo poblado o no», como texto
const idOf = (value) => String(value?._id ?? value ?? '');

// filled = «la hora está escrita»
const filled = (value) => String(value ?? '').trim() !== '';


// closedShiftsOf = «los turnos con la verificación 1 cerrada», de las verificaciones de un local un día (objetos planos,
// con firstVerifier poblado o no). Map turno → { shift, at, by: { _id, name, surName } | null }.
export function closedShiftsOf(verifications) {
    const closed = new Map();
    for (const verification of verifications ?? []) {
        if (!verification?.firstClosedAt || !SHIFTS.includes(verification.shift)) continue;
        const verifier = verification.firstVerifier;
        const by = verifier && typeof verifier === 'object' && 'name' in verifier
            ? { _id: idOf(verifier), name: verifier.name ?? '', surName: verifier.surName ?? '' }
            : null;
        closed.set(verification.shift, { shift: verification.shift, at: verification.firstClosedAt, by });
    }
    return closed;
}

// closureOf = «el cierre de ese turno», o null si sigue abierto
export const closureOf = (closed, shift) => (shift ? closed?.get(shift) ?? null : null);


// ownShiftOf = «el turno de una rotación», si tiene Ocupa: el que le puso el servidor por ella y, si no lo tiene, el de
// su Ocupa. Sin Ocupa, ninguno: una fila que nació de día sin Ocupa puede recibir una nocturna aunque el diurno esté
// cerrado (su `shift` sería el que adivinó Mesas). Sus toques, en cambio, sí van con su hora.
export const ownShiftOf = (rotation, shiftOf = () => null) => {
    if (!filled(rotation?.hourOccupies)) return null;
    return SHIFTS.includes(rotation?.shift) ? rotation.shift : shiftOf(rotation.hourOccupies) ?? null;
};

// newShiftOf = «el turno de una rotación que llega para crearse», si tiene Ocupa: el de su Ocupa con el reloj del local
// (como decideShifts) y, si eso no decide, el que traiga
export const newShiftOf = (incoming, shiftOf = () => null) => {
    if (!filled(incoming?.hourOccupies)) return null;
    return shiftOf(incoming.hourOccupies) ?? (SHIFTS.includes(incoming?.shift) ? incoming.shift : null);
};

// timeShift = «el turno de una hora de la rotación»: el de la hora y, sin ella o si no decide, el de la rotación
const timeShift = (time, own, shiftOf) => (filled(time) ? shiftOf(time) ?? own : own);

// touchClosure = «el cierre del turno de un toque guardado» (el suyo, o el de su hora), o null
export const touchClosure = (touch, { closed, shiftOf = () => null }, own) =>
    closureOf(closed, SHIFTS.includes(touch?.shift) ? touch.shift : timeShift(touch?.hourTouch, own, shiftOf));

// hourClosure = «el cierre del turno de un toque que llega» (por su hora: el turno que mande Mesas no cuenta), o null
export const hourClosure = (hourTouch, { closed, shiftOf = () => null }, own) => closureOf(closed, timeShift(hourTouch, own, shiftOf));

// momentClosure = «el cierre que impide cambiar una hora de Desocupa o Limpieza de 'before' a 'after'»: el de la hora
// que tenía o el de la que se quiere poner. Vacías las dos, el de la rotación. null si se puede.
export function momentClosure(before, after, { closed, shiftOf = () => null }, own) {
    const times = [before, after].filter(filled);
    const shifts = times.length > 0 ? times.map(time => shiftOf(time) ?? own) : [own];
    for (const shift of shifts) {
        const closure = closureOf(closed, shift);
        if (closure) return closure;
    }
    return null;
}


// closerText = «quién lo cerró, dicho»: ' (lo cerró Ana Pérez)', o '' si no se sabe
const closerText = (closure) => {
    const name = [closure?.by?.name, closure?.by?.surName].filter(Boolean).join(' ');
    return name ? ` (lo cerró ${name})` : '';
};

// CONSEQUENCES = «lo que le pasa a lo que se quería hacer», según qué era
const CONSEQUENCES = {
    edit:   'lo de ese turno ya no se cambia',
    create: 'esta mesa no se guardó',
    held:   'lo de ese turno se quedó como estaba',
    remove: 'esta mesa ya no se quita de Mesas',
};

// closedMessage = «por qué no se hizo», dicho al operador: 'El turno diurno ya se verificó en Client365 (lo cerró Ana
// Pérez): esta mesa no se guardó'
export const closedMessage = (closure, what = 'edit') =>
    `El turno ${SHIFT_NAMES[closure.shift] ?? closure.shift} ya se verificó en Client365${closerText(closure)}: ${CONSEQUENCES[what] ?? CONSEQUENCES.edit}`;

// closedProblem = «la respuesta de un turno cerrado»: 423, con su código, el turno y cuándo se cerró
export const closedProblem = (closure, what = 'edit') => ({
    status: 423,
    code: LOCKED_CODE,
    shift: closure.shift,
    closedAt: closure.at ?? null,
    message: closedMessage(closure, what),
});


// isLockable = «se puede bloquear»: hay algún turno cerrado y no es un pedido para llevar
const isLockable = (lockState, ...rotations) => (lockState?.closed?.size ?? 0) > 0
    && rotations.every(rotation => !rotation || (rotation.takeOut !== true && !isTakeOutTable(rotation.tableNumber)));


// createProblem = «por qué no se crea una rotación nueva» (POST /rotation, o la primera subida de Mesas): es de un turno
// cerrado. null si se puede.
export function createProblem(incoming, lockState = NO_LOCK_STATE) {
    if (!isLockable(lockState, incoming)) return null;
    const closure = closureOf(lockState.closed, newShiftOf(incoming, lockState.shiftOf));
    return closure ? closedProblem(closure, 'create') : null;
}

// openRemovalProblem = «por qué no se quita de Mesas una rotación abierta»: es de un turno cerrado. null si se puede.
export function openRemovalProblem(rotation, lockState = NO_LOCK_STATE) {
    if (!isLockable(lockState, rotation)) return null;
    const closure = closureOf(lockState.closed, ownShiftOf(rotation, lockState.shiftOf));
    return closure ? closedProblem(closure, 'remove') : null;
}


/*  editProblem = «por qué no se puede hacer este cambio en una rotación guardada» (Registros), por un turno cerrado; null
 *  si se puede. `kind` es lo que se toca:
 *      'rotation'  la rotación misma, con `body` (lo que cambia)
 *      'process'   uno de sus tickets, o añadir uno
 *      'touch'     uno de sus toques (`target`), con `body` si se corrige; sin `target`, uno nuevo a la hora `body.hourTouch`
 */
export function shiftEditProblem({ rotation, kind = 'rotation', target = null, body = {}, lockState = NO_LOCK_STATE }) {
    if (!isLockable(lockState, rotation)) return null;
    const own = ownShiftOf(rotation, lockState.shiftOf);
    const ownClosure = closureOf(lockState.closed, own);

    if (kind === 'process') return ownClosure ? closedProblem(ownClosure) : null;

    if (kind === 'touch') {
        const closure = (target ? touchClosure(target, lockState, own) : null)
            ?? (body?.hourTouch !== undefined ? hourClosure(body.hourTouch, lockState, own) : null);
        return closure ? closedProblem(closure) : null;
    }

    for (const field of Object.keys(body ?? {})) {
        const moment = MOMENT_OF[field];
        if (moment) {
            const after = field === moment ? body[field] : rotation?.[moment];
            const closure = momentClosure(rotation?.[moment], after, lockState, own);
            if (closure) return closedProblem(closure);
            continue;
        }
        if (ownClosure) return closedProblem(ownClosure);
        //  Una Ocupa nueva en un turno cerrado llevaría allí la rotación entera
        if (field === 'hourOccupies' && filled(body[field])) {
            const closure = closureOf(lockState.closed, lockState.shiftOf(body[field]));
            if (closure) return closedProblem(closure);
        }
    }
    return null;
}


// scalarText = «un valor suelto, en texto»: una fecha por su instante, un _id (poblado o no) por su texto, nada como ''
const scalarText = (value) => {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : '';
    if (Array.isArray(value)) return JSON.stringify(value.map(scalarText));
    return String(value?._id ?? value);
};

// sameProcesses = «dos listas de tickets dicen lo mismo», ticket a ticket y en orden, sin mirar su _id
const sameProcesses = (one, other) => {
    const first = Array.from(one ?? []);
    const second = Array.from(other ?? []);
    return first.length === second.length
        && first.every((process, index) => PROCESS_FIELDS.every(field => scalarText(process?.[field]) === scalarText(second[index]?.[field])));
};

// same = «lo que llega dice lo mismo que lo guardado» en ese campo
const same = (field, one, other) => (field === 'process' ? sameProcesses(one, other) : scalarText(one) === scalarText(other));

// plainValue = «un valor guardado, para volver a ponerlo»: las listas de Mongoose, en objetos planos
const plainValue = (value) => {
    if (Array.isArray(value)) return value.map(item => (typeof item?.toObject === 'function' ? item.toObject() : item));
    return typeof value?.toObject === 'function' ? value.toObject() : value;
};


/*  holdClosedShift = «lo que sube Mesas, sin tocar lo de un turno cerrado» (PUT /rotation/client= y el cierre del POST)
 *
 *  Recibe la rotación guardada (un documento, o un objeto con lo mismo), lo que llega (ya validado) y lockState. Devuelve
 *  { incoming, held, closure }: lo que llega con lo del turno cerrado como estaba —también los toques de ese turno que
 *  Mesas quitó, y sin los toques nuevos de ese turno—, `held` si hubo que dejar algo como estaba (Mesas tiene que
 *  recibir la del servidor) y el cierre que lo impidió (el primero). Cerrarla (status) sí se puede: lo que ya tenía
 *  pasa a Registros tal cual.
 */
export function holdClosedShift(rotation, incoming, lockState = NO_LOCK_STATE) {
    if (!isLockable(lockState, rotation, incoming)) return { incoming, held: false, closure: null };

    const own = ownShiftOf(rotation, lockState.shiftOf);
    const ownClosure = closureOf(lockState.closed, own);
    const kept = { ...incoming };
    let closure = null;

    // hold = «dejar este campo como estaba», por ese cierre
    const hold = (field, reason) => {
        kept[field] = plainValue(rotation?.[field]);
        closure = closure ?? reason;
    };

    //  Lo de la rotación misma: con su turno cerrado, todo como estaba; si no, la Ocupa no se lleva a un turno cerrado
    for (const field of OWN_FIELDS) {
        if (kept[field] === undefined || same(field, kept[field], rotation?.[field])) continue;
        if (ownClosure) {
            hold(field, ownClosure);
            continue;
        }
        if (field === 'hourOccupies' && filled(kept.hourOccupies)) {
            const target = closureOf(lockState.closed, lockState.shiftOf(kept.hourOccupies));
            if (target) hold(field, target);
        }
    }

    //  Desocupa y Limpieza (con su demora y su aviso): por la hora que tenían y por la que se quiere poner
    for (const [moment, fields] of Object.entries(MOMENTS)) {
        const changed = fields.filter(field => kept[field] !== undefined && !same(field, kept[field], rotation?.[field]));
        if (changed.length === 0) continue;
        const reason = momentClosure(rotation?.[moment], kept[moment] ?? rotation?.[moment], lockState, own);
        if (reason) changed.forEach(field => hold(field, reason));
    }

    //  Los toques: los de un turno cerrado, como estaban (y vuelven si Mesas los quitó); uno nuevo de ese turno no entra
    if (Array.isArray(kept.touch)) {
        const stored = (rotation?.touch ?? []).filter(touch => touch?.clientId);
        const byClient = new Map(stored.map(touch => [String(touch.clientId), touch]));
        const seen = new Set();
        const next = [];

        for (const touch of kept.touch) {
            const before = touch?.clientId ? byClient.get(String(touch.clientId)) : null;
            if (!before) {
                const reason = hourClosure(touch?.hourTouch, lockState, own);
                if (reason) closure = closure ?? reason;
                else next.push(touch);
                continue;
            }
            seen.add(String(before.clientId));
            const reason = touchClosure(before, lockState, own) ?? hourClosure(touch?.hourTouch, lockState, own);
            if (reason && !sameTouch(touch, before)) {
                next.push(plainTouch(before));
                closure = closure ?? reason;
                continue;
            }
            next.push(touch);
        }

        for (const before of stored) {
            if (seen.has(String(before.clientId))) continue;
            const reason = touchClosure(before, lockState, own);
            if (!reason) continue;
            next.push(plainTouch(before));
            closure = closure ?? reason;
        }
        if (closure) kept.touch = next;
    }

    return closure ? { incoming: kept, held: true, closure } : { incoming, held: false, closure: null };
}


// blankOf = «la rotación de antes de existir», para pasar por holdClosedShift lo que llega a crearse: sin toques ni
// horas, con su Ocupa y su turno (newShiftOf). Así un toque o una Desocupa de un turno cerrado no entran.
export const blankOf = (incoming, lockState = NO_LOCK_STATE) => {
    const blank = { touch: [], shift: newShiftOf(incoming, lockState.shiftOf) };
    for (const field of OWN_FIELDS) if (field !== 'shift' && incoming?.[field] !== undefined) blank[field] = incoming[field];
    return blank;
};
