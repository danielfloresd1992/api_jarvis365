import moment from 'moment-timezone';
import { SHIFTS } from '../rotation/rotation.schema.js';
import { MOMENT_ACTIONS } from './shiftVerification.schema.js';



// ══════════════════════════════════════════════════════════════════════
// LA VERIFICACIÓN DE UN TURNO — lo que no toca la base
// ══════════════════════════════════════════════════════════════════════
// El controlador busca, llama a estas funciones y guarda. Lo de en medio —qué
// rotaciones son del turno, quién es el operador, cómo va cada verificación y
// cuál es el resultado— vive aquí, puro, para probarlo sin Mongo
// (test/shiftVerification.test.ts).
//
// EL RESULTADO DE UN TURNO. El 100 % es lo que pasó de verdad: lo que el
// operador anotó y está en el video, más lo que el verificador recuperó del
// video porque el operador no lo anotó. Lo anotado que no está en el video no
// cuenta. Lo mismo con los toques de gerente.
//
//     45 anotadas por el operador, las 45 en el video, 1 recuperada → 46 = 100 %,
//     y el operador llevó 45 de 46.



// TIME_ZONE = «la zona en la que se define la jornada»: la misma variable que usan el día operativo
// (operationalDateOf, en dvrFailure.lib.ts) y el reporte de novedades
const TIME_ZONE = process.env.MONITORING_TZ || 'America/Caracas';

// OPENS_AT = «la hora a la que abre la jornada»: una hora anterior es de la madrugada siguiente
const OPENS_AT = 8;

// DAY_STARTS / DAY_ENDS = «dónde empieza y acaba el turno de día», en segundos desde las 00:00, para las
// rotaciones que no traen su turno. Jarvis Express lo pone al nacer; las de antes de existir el campo, no. El
// cambio de turno de la tarde (17:00 a 18:30) se parte por la mitad, y el de la mañana (07:00 a 08:00) es de la
// noche, que es la que termina.
const DAY_STARTS = 8 * 3600;
const DAY_ENDS = 17 * 3600 + 45 * 60;



// ── LAS HORAS ─────────────────────────────────────────────────────────

// secondsOfClock = «una hora 'HH:MM:SS' en segundos desde las 00:00», o null si no es una hora
export const secondsOfClock = (time) => {
    const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(time ?? '').trim());
    if (!match) return null;
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] ?? 0);
};

// secondsOfInstant = «la hora de un instante en Caracas, en segundos desde las 00:00», o null si no es una fecha
const secondsOfInstant = (date) => {
    if (!date) return null;
    const instant = moment.tz(date, TIME_ZONE);
    return instant.isValid() ? instant.hours() * 3600 + instant.minutes() * 60 + instant.seconds() : null;
};


// operationalInstant = «el instante de una hora 'HH:MM:SS' de un día operativo», en Caracas. Una hora anterior a
// las 08:00 es de la madrugada siguiente: el día operativo '2026-11-06' a las 02:10 es el 7 a las 02:10.
// null si el día o la hora no valen.
export function operationalInstant(day, time) {
    const instant = moment.tz(`${day} ${time}`, 'YYYY-MM-DD HH:mm:ss', true, TIME_ZONE);
    if (!instant.isValid()) return null;
    if (instant.hours() < OPENS_AT) instant.add(1, 'day');
    return instant.toDate();
}


// dayKeyOf = «el día operativo guardado (medianoche UTC) como 'AAAA-MM-DD'»
export const dayKeyOf = (operationalDate) => new Date(operationalDate).toISOString().slice(0, 10);



// ── LAS ROTACIONES DEL TURNO ──────────────────────────────────────────

// shiftOfRotation = «el turno de una rotación»: el que le puso Jarvis Express al nacer y, si no lo trae, el que
// dice su hora de Ocupa o, sin ella, la del momento en que nació. null solo si no hay nada de eso.
export function shiftOfRotation(rotation) {
    if (SHIFTS.includes(rotation?.shift)) return rotation.shift;
    const seconds = secondsOfClock(rotation?.hourOccupies) ?? secondsOfInstant(rotation?.date);
    if (seconds === null) return null;
    return seconds >= DAY_STARTS && seconds < DAY_ENDS ? 'day' : 'night';
}

// isTableRotation = «es la rotación de una mesa»: un pedido para llevar es una rotación hueca, sin Ocupa ni toques
const isTableRotation = (rotation) => rotation?.takeOut !== true
    && !String(rotation?.tableNumber ?? '').trim().startsWith('#');

// isVerifiable = «la rotación entra en la verificación de ese turno»: es de una mesa y es de ese turno
export const isVerifiable = (rotation, shift) => isTableRotation(rotation) && shiftOfRotation(rotation) === shift;


// ── LO QUE PASA AL OTRO TURNO (pedido del usuario, 2026-12-06) ─────────
// «En la verificación diurna no quiero traer toques nocturnos, ya que los toques tienen una marca de turno; esos
// toques nocturnos se deben ver en la verificación nocturna, con las rotaciones diurnas que tienen toques nocturnos.»
//
// Cada toque se verifica en el turno de SU hora (touch.shift, que pone el servidor con el horario del local), no en el
// de su mesa. Una rotación diurna que sigue en la noche —una mesa sentada a las 16:55 con la Desocupa a las 17:16, o
// con algún toque nocturno— entra también en la verificación nocturna, HEREDADA (`carried`): allí se verifican sus
// toques nocturnos, se le pueden recuperar toques de la noche y corregir sus horas nocturnas; su mesa, su Ocupa y lo
// de antes del cambio de turno son de la verificación diurna, que es la que dice si la rotación existe.
//
//     Mesa 12, Ocupa 16:55, toque 16:58, toque 17:10, Desocupa 17:16, Limpieza 17:20   (cambio de turno 17:00)
//     verificación diurna     la rotación, su Ocupa y el toque de las 16:58
//     verificación nocturna   heredada: el toque de las 17:10, la Desocupa y la Limpieza

// LATER_SHIFT = «el turno que sigue a otro el mismo día operativo»: del diurno se pasa al nocturno, y ahí acaba
const LATER_SHIFT = { day: 'night' };

// touchShiftOf = «el turno de un toque»: el que le puso el servidor (touch.shift); el de un toque de antes de que lo
// llevara (2026-12-05), por su hora con el horario del local (`shiftOf`) y, si eso no decide, el de su rotación
export function touchShiftOf(touch, rotationShift, shiftOf = () => null) {
    if (SHIFTS.includes(touch?.shift)) return touch.shift;
    return (touch?.hourTouch ? shiftOf(touch.hourTouch) : null) ?? rotationShift ?? null;
}

// touchesOfShift = «los toques de una rotación que se verifican en ese turno» (touchShiftOf)
export const touchesOfShift = (rotation, shift, shiftOf = () => null) => (rotation?.touch ?? [])
    .filter(touch => touchShiftOf(touch, shiftOfRotation(rotation), shiftOf) === shift);

// CROSSING_MOMENTS = «las horas de una rotación que pueden caer en el turno siguiente»: la Ocupa decide el suyo
export const CROSSING_MOMENTS = ['breakUp', 'tableCleaning'];

// crossesInto = «la rotación es del turno anterior y sigue en este»: tiene algún toque de este turno, o su Desocupa o
// su Limpieza son de este turno (`shiftOf`)
export function crossesInto(rotation, shift, shiftOf = () => null) {
    const own = shiftOfRotation(rotation);
    if (!own || LATER_SHIFT[own] !== shift) return false;
    if (touchesOfShift(rotation, shift, shiftOf).length > 0) return true;
    return CROSSING_MOMENTS.some(field => Boolean(rotation?.[field]) && shiftOf(rotation[field]) === shift);
}

// scopeOf = «cómo entra una rotación en la verificación de un turno»: 'own' (es de ese turno), 'carried' (es del
// anterior y sigue en este: crossesInto) o null (no entra). Los pedidos para llevar no entran nunca.
export function scopeOf(rotation, shift, shiftOf = () => null) {
    if (!isTableRotation(rotation)) return null;
    if (shiftOfRotation(rotation) === shift) return 'own';
    return crossesInto(rotation, shift, shiftOf) ? 'carried' : null;
}

// momentShiftOf = «de qué verificación es una hora de la rotación» (Ocupa, 1ra atención, Desocupa o Limpieza):
// la Ocupa y la 1ra atención, del turno de la rotación; las otras, del turno en que caen y, vacías, también del de la rotación
export function momentShiftOf(rotation, field, shiftOf = () => null) {
    const own = shiftOfRotation(rotation);
    if (field === 'hourOccupies' || field === 'hourFirstAttention' || !rotation?.[field]) return own;
    return shiftOf(rotation[field]) ?? own;
}

// carriedProblem = «por qué esa verificación no puede cambiar eso de una rotación», o null si puede. `change`:
//   { kind: 'check' }                       marcar la rotación misma (que está o que no está en el video)
//   { kind: 'table' }                       corregir su número de mesa
//   { kind: 'moment', field, value }        corregir la hora de Ocupa, Desocupa o Limpieza (value: la nueva)
//   { kind: 'touch', hourTouch }            recuperar un toque, o llevar uno a esa hora
//   { kind: 'occupies', hourOccupies }      recuperar una rotación entera, ocupada a esa hora (sin entry ni rotation)
// En la heredada solo es de la verificación lo nocturno: ni la mesa, ni la Ocupa, ni marcarla, ni una hora de antes
// del cambio de turno (pedido del usuario: «no se debería cambiar el número de mesa o la hora de Ocupa y los tiempos
// antes de la hora nocturna»). En la propia, lo que cae en el turno siguiente es de la otra verificación. Un toque va
// siempre a la verificación de su hora, y una rotación recuperada, a la de su Ocupa (la regla del turno).
export function carriedProblem({ entry, rotation, shift, shiftOf = () => null, change }) {
    const carried = Boolean(entry?.carried);
    //  «el turno nocturno», pero «la verificación nocturna»
    const otherName = (name) => (name === 'night' ? 'nocturno' : 'diurno');
    const passName = (name) => (name === 'night' ? 'nocturna' : 'diurna');

    if (change.kind === 'touch') {
        const touchShift = change.hourTouch ? shiftOf(change.hourTouch) : null;
        return touchShift && touchShift !== shift
            ? `Un toque a las ${change.hourTouch} es del turno ${otherName(touchShift)}: va en la verificación ${passName(touchShift)}`
            : null;
    }
    if (change.kind === 'occupies') {
        const rotationShift = change.hourOccupies ? shiftOf(change.hourOccupies) : null;
        return rotationShift && rotationShift !== shift
            ? `Una mesa ocupada a las ${change.hourOccupies} es del turno ${otherName(rotationShift)}: se recupera en la verificación ${passName(rotationShift)}`
            : null;
    }
    if (carried && change.kind === 'check') return 'Esta rotación es del turno diurno: allí se dice si está en el video. Aquí se verifican sus toques nocturnos';
    if (carried && change.kind === 'table') return 'El número de mesa de una rotación del turno diurno se corrige en la verificación diurna';
    if (change.kind !== 'moment') return null;

    const current = momentShiftOf(rotation, change.field, shiftOf);
    if (current && current !== shift) {
        return `Esa hora es del turno ${otherName(current)}: se corrige en la verificación ${passName(current)}`;
    }
    const target = change.value ? shiftOf(change.value) : null;
    if (carried && target && target !== shift) {
        return `Las ${change.value} son del turno ${otherName(target)}: en una rotación heredada solo se corrigen las horas nocturnas`;
    }
    return null;
}


// majorityCreator = «quien creó la mayoría de las rotaciones»: el _id que más se repite en createdBy. En un empate,
// el de la rotación que empezó antes. null sin rotaciones.
export function majorityCreator(rotations) {
    const tally = new Map();

    for (const rotation of rotations) {
        const id = rotation?.createdBy?._id ?? rotation?.createdBy;
        if (!id) continue;

        const key = String(id);
        const startedAt = new Date(rotation.date).getTime();
        const current = tally.get(key) ?? { id, count: 0, first: Infinity };
        current.count += 1;
        if (Number.isFinite(startedAt)) current.first = Math.min(current.first, startedAt);
        tally.set(key, current);
    }

    let best = null;
    for (const candidate of tally.values()) {
        if (!best || candidate.count > best.count || (candidate.count === best.count && candidate.first < best.first)) best = candidate;
    }
    return best ? best.id : null;
}


// syncTouches = «los toques de una rotación, puestos al día»: se quedan los que siguen en la rotación, con lo que ya
// se marcó, y entran los nuevos (los que el operador apuntó después, desde Registros)
function syncTouches(touchEntries, touches) {
    const ids = new Set(touches.map(touch => String(touch._id)));
    const kept = touchEntries.filter(entry => ids.has(String(entry.touch)));
    const known = new Set(kept.map(entry => String(entry.touch)));
    const added = touches
        .filter(touch => !known.has(String(touch._id)))
        .map(touch => ({ touch: touch._id, origin: 'operator', first: null, second: null }));
    return [...kept, ...added];
}

// syncEntries = «las rotaciones de la verificación, puestas al día con las del turno»
// Recibe las entradas que ya tiene (objetos planos) y las rotaciones del turno, cada una con sus toques (touch[]) y,
// si la da shiftRotations, cómo entra (`scope`: 'own' | 'carried', scopeOf). Se quedan las que siguen en el turno,
// con lo que ya se marcó, y las que recuperó la propia verificación; entran las nuevas (guardadas después de abrirla).
// Cada una lleva solo los toques de ESTE turno (touchesOfShift, con `shift` y `shiftOf`; sin `shift`, todos) y dice si
// es heredada (`carried`). Devuelve { entries, added, removed }.
export function syncEntries(entries, rotations, { shift = null, shiftOf = () => null } = {}) {
    const byId = new Map(rotations.map(rotation => [String(rotation._id), rotation]));

    //  Cada rotación, una sola vez (uniqueEntries): recoverRotation la metía dos veces hasta el 2026-11-29
    const unique = uniqueEntries(entries);
    const kept = unique.filter(entry => byId.has(String(entry.rotation)) || entry.origin === 'verification');
    const known = new Set(kept.map(entry => String(entry.rotation)));
    const added = rotations
        .filter(rotation => !known.has(String(rotation._id)))
        .map(rotation => ({ rotation: rotation._id, origin: 'operator', first: null, second: null, touches: [] }));

    const synced = [...kept, ...added].map((entry) => {
        const rotation = byId.get(String(entry.rotation));
        if (!rotation) return entry;
        const touches = shift ? touchesOfShift(rotation, shift, shiftOf) : (rotation.touch ?? []);
        return { ...entry, carried: rotation.scope === 'carried', touches: syncTouches(entry.touches ?? [], touches) };
    });

    return { entries: synced, added: added.length, removed: unique.length - kept.length };
}

// preferredOf = «de dos entradas de lo mismo, la que manda»: la que añadió la verificación (origin 'verification',
// ya marcada como en el video), o si no, la primera. Devuelve [la que manda, la otra].
const preferredOf = (current, incoming) => (current.origin === 'verification' || incoming.origin !== 'verification'
    ? [current, incoming]
    : [incoming, current]);

// withMarksOf = «una entrada con las marcas que le falten tomadas de la otra»: lo marcado en cualquiera de las dos
// no se pierde
const withMarksOf = (base, other) => ({ ...base, first: base.first ?? other.first ?? null, second: base.second ?? other.second ?? null });

// uniqueEntries = «cada rotación de la verificación una sola vez», y en cada una cada toque una sola vez
// Hasta el 2026-11-29, recoverRotation creaba la rotación ANTES de poner la verificación al día: la puesta al día ya
// la encontraba y la metía como del operador, sin marcar, y luego entraba otra vez como recuperada («se crean dos»).
// Al juntarlas manda la recuperada (preferredOf), con las marcas que tuviera cualquiera de las dos, y sus toques se
// juntan igual. Se queda en el sitio de la primera. Recibe y devuelve entradas en objetos planos.
export function uniqueEntries(entries) {
    const byRotation = new Map();
    for (const entry of entries ?? []) {
        const key = String(entry.rotation?._id ?? entry.rotation);
        const current = byRotation.get(key);
        if (!current) {
            byRotation.set(key, entry);
            continue;
        }
        const [base, other] = preferredOf(current, entry);
        const touches = new Map();
        for (const touchEntry of [...(base.touches ?? []), ...(other.touches ?? [])]) {
            const touchKey = String(touchEntry.touch);
            const known = touches.get(touchKey);
            if (!known) {
                touches.set(touchKey, touchEntry);
                continue;
            }
            const [touchBase, touchOther] = preferredOf(known, touchEntry);
            touches.set(touchKey, withMarksOf(touchBase, touchOther));
        }
        byRotation.set(key, { ...withMarksOf(base, other), touches: [...touches.values()] });
    }
    return [...byRotation.values()];
}

// setEntries = «poner en la verificación (el documento de Mongoose) sus entradas al día» (las de syncEntries), sin
// guardarla. El arreglo se marca como cambiado: si sale igual al que había, Mongoose no lo da por cambiado y TAMPOCO ve
// lo que se cambie después dentro de un toque, y la marca de un toque no llegaba a la base (2026-11-28: «al verificar
// un toque se deselecciona el otro»). Así save() manda el arreglo entero, tal como esté al guardar.
export function setEntries(verification, entries) {
    verification.rotations = entries;
    verification.markModified('rotations');
    return verification;
}


// operatorRotations = «las rotaciones que anotó el operador»: las del turno menos las que recuperó la verificación y
// las heredadas del turno anterior (las anotó el operador de aquel)
export function operatorRotations(entries, rotations) {
    const notHis = new Set(entries.filter(entry => entry.origin === 'verification' || entry.carried).map(entry => String(entry.rotation)));
    return rotations.filter(rotation => !notHis.has(String(rotation._id)) && rotation.scope !== 'carried');
}


// findEntry = «la rotación de la verificación y, si se pide, uno de sus toques»: { entry, touchEntry } o null si no está
export function findEntry(entries, rotationId, touchId = null) {
    const entry = entries.find(item => String(item.rotation?._id ?? item.rotation) === String(rotationId));
    if (!entry) return null;
    if (!touchId) return { entry, touchEntry: null };

    const touchEntry = (entry.touches ?? []).find(item => String(item.touch) === String(touchId));
    return touchEntry ? { entry, touchEntry } : null;
}



// ── LAS DOS VERIFICACIONES ────────────────────────────────────────────

// passKey = «el campo de una verificación»: 1 → 'first', 2 → 'second'
export const passKey = (pass) => (Number(pass) === 2 ? 'second' : 'first');

// finalCheck = «lo que quedó de una rotación o de un toque»: lo de la segunda verificación si dijo algo; si no,
// lo de la primera. null si ninguna lo miró.
export const finalCheck = (entry) => entry?.second ?? entry?.first ?? null;

// checkOf = «la marca de una verificación»: lo que dijo, la nota, quién y cuándo, y la captura del video si la marca
// la pide (`photo`, de touchPhotoOf; restorePhotoNeeded). null si `status` es null (quitar la marca).
export const checkOf = ({ status, note = '', photo = null }, userId, now = new Date()) => (status
    ? { status, note: note ?? '', checkedBy: userId, checkedAt: now, ...(photo ? { photo } : {}) }
    : null);


// passProgress = «cuánto lleva revisado una verificación»: { checked, total }, contando rotaciones y toques. Los
// toques de una rotación que esa verificación dice que no existe cuentan como revisados: no hay nada que mirar. De una
// heredada (`carried`) solo sus toques: si la rotación está en el video lo dice la verificación de su turno.
export function passProgress(entries, pass) {
    const key = passKey(pass);
    let checked = 0;
    let total = 0;

    for (const entry of entries ?? []) {
        if (!entry.carried) {
            total += 1;
            if (entry[key]) checked += 1;
        }

        const gone = entry[key]?.status === 'notFound';
        for (const touchEntry of entry.touches ?? []) {
            total += 1;
            if (gone || touchEntry[key]) checked += 1;
        }
    }
    return { checked, total };
}


// ── LA FOTO DE LA VERIFICACIÓN (pedido del usuario, 2026-12-06) ──
// Recuperar un toque pide la captura del video que lo muestra: sin ella, 400 con PHOTO_REQUIRED_MESSAGE. Se guarda en
// el propio toque (Touch.photo, en rotation.model.js).

export const PHOTO_REQUIRED_MESSAGE = 'Falta la foto de la verificación: la captura del video que muestra el toque';

// touchPhotoOf = «la foto de la verificación, como se guarda en el toque», a partir del archivo que dejó multer
// ({ filename }). `baseUrl` = la dirección pública de la API con su prefijo: la foto se sirve como las imágenes de las
// novedades (GET /novelty/img=<archivo>). null sin archivo.
export function touchPhotoOf(file, { pass, userId = null, now = new Date(), baseUrl = '' }) {
    if (!file?.filename) return null;
    return {
        url: `${baseUrl}/novelty/img=${encodeURIComponent(file.filename)}`,
        filename: file.filename,
        pass,
        uploadedBy: userId,
        uploadedAt: now,
    };
}


// ── DEVOLVER UN TOQUE EN LA VERIFICACIÓN 2 (pedido del usuario, 2026-12-06) ──
// «Si en la primera verificación quité un toque que no estaba y luego se volvió a poner que sí estaba en la segunda
// verificación, quiero que pida foto en la segunda verificación», «si es el mismo toque». La foto va en la marca de la 2
// (Check.photo, en shiftVerification.model.js). Solo los toques: una rotación devuelta no la pide.

export const RESTORE_PHOTO_MESSAGE = 'Falta la foto de la verificación: la verificación 1 dijo que este toque no está, y para decir que sí está hace falta la captura del video que lo muestra';

// restorePhotoNeeded = «esa marca tiene que llevar la captura del video»: es la verificación 2, de un toque, dice que
// está, y la 1 dijo de ese mismo toque que no está
// 📥 Recibe:   { pass: 2, touch: '<_id>', status: 'confirmed', touchEntry: { first: { status: 'notFound' } } }
// 📤 Devuelve: true
export const restorePhotoNeeded = ({ pass, touch, status, touchEntry }) => Number(pass) === 2
    && Boolean(touch)
    && status === 'confirmed'
    && touchEntry?.first?.status === 'notFound';

// restorePhotoOf = «la foto que lleva la marca nueva»: la que se acaba de subir o, si no vino ninguna, la que ya tenía
// la marca de la 2 si también decía que está (volver a marcarlo no pide subirla otra vez). null si no hay ninguna.
// 📥 Recibe:   la foto subida (touchPhotoOf, o null) y la marca de la 2 que había ({ status, photo } o null)
export const restorePhotoOf = (uploaded, current) => uploaded
    ?? (current?.status === 'confirmed' && current?.photo?.url ? current.photo : null);


// passProblem = «por qué no se puede marcar en esa verificación», o null. La segunda revisa lo que dejó la
// primera: empieza cuando la primera se cierra. Una verificación cerrada ya no cambia.
export function passProblem(verification, pass) {
    if (passKey(pass) === 'second' && !verification?.firstClosedAt) return 'La verificación 2 empieza cuando se cierra la 1';
    if (verification?.[`${passKey(pass)}ClosedAt`]) return `La verificación ${pass} ya está cerrada`;
    return null;
}

// closeProblem = «por qué no se puede cerrar esa verificación», o null: lo de passProblem, o que falta revisar algo
export function closeProblem(verification, pass) {
    const problem = passProblem(verification, pass);
    if (problem) return problem;

    const { checked, total } = passProgress(verification?.rotations, pass);
    const missing = total - checked;
    return missing > 0 ? `Falta${missing === 1 ? '' : 'n'} ${missing} por revisar en la verificación ${pass}` : null;
}



// ── EL RESULTADO ──────────────────────────────────────────────────────

// emptyCounts = «el resultado de un grupo, todavía sin nada»
//   recorded   lo que anotó el operador
//   confirmed  de eso, lo que está en el video
//   notFound   de eso, lo que no está
//   pending    de eso, lo que nadie ha mirado todavía
//   recovered  lo que el operador no anotó y se sacó del video
//   total      lo que pasó de verdad: confirmed + recovered. Es el 100 %.
const emptyCounts = () => ({ recorded: 0, confirmed: 0, notFound: 0, pending: 0, recovered: 0, total: 0 });

// countInto = «sumar una rotación o un toque a su grupo», con lo que quedó de él (finalCheck)
function countInto(counts, origin, status) {
    if (origin === 'verification') {
        if (status !== 'notFound') counts.recovered += 1;
        return;
    }
    counts.recorded += 1;
    if (status === 'confirmed') counts.confirmed += 1;
    else if (status === 'notFound') counts.notFound += 1;
    else counts.pending += 1;
}

// totalsOf = «el resultado del turno»: { rotations, touches }, cada uno con emptyCounts. Los toques de una rotación
// que no existe tampoco existen. Una heredada (`carried`) no es una rotación de este turno: solo cuentan sus toques.
export function totalsOf(entries) {
    const rotations = emptyCounts();
    const touches = emptyCounts();

    for (const entry of entries ?? []) {
        const status = entry.carried ? null : finalCheck(entry)?.status ?? null;
        if (!entry.carried) countInto(rotations, entry.origin, status);

        for (const touchEntry of entry.touches ?? []) {
            countInto(touches, touchEntry.origin, status === 'notFound' ? 'notFound' : finalCheck(touchEntry)?.status ?? null);
        }
    }

    rotations.total = rotations.confirmed + rotations.recovered;
    touches.total = touches.confirmed + touches.recovered;
    return { rotations, touches };
}


// withSummary = «la verificación como la devuelve la API»: el documento y, calculado, cómo va cada verificación y
// el resultado de ahora mismo (el guardado en `totals` es el del último cierre). `extra`, lo que se calcula fuera
// porque necesita la base —la efectividad (effectivenessOf), que necesita el horario del local—.
export const withSummary = (verification, extra = {}) => ({
    ...verification,
    summary: {
        first: passProgress(verification.rotations, 1),
        second: passProgress(verification.rotations, 2),
        totals: totalsOf(verification.rotations),
        ...extra,
    },
});



// ── EL RESUMEN DEL DÍA, para la lista de /verifications de Client365 ──

// checkersOfPass = «quién marcó cuánto en una verificación» (pedido del usuario, 2026-11-28: en la lista, el nombre de
// cada verificador y el % que verificó cada uno): [{ user: su _id, checked }], de quien más a quien menos. Cuenta lo
// mismo que passProgress —rotaciones y toques—, así que entre todos suman su `checked`: los toques de una rotación que
// esa verificación dice que no está en el video cuentan para quien la marcó así.
export function checkersOfPass(entries, pass) {
    const key = passKey(pass);
    const counts = new Map();
    const add = (check) => {
        const id = String(check.checkedBy?._id ?? check.checkedBy ?? '');
        counts.set(id, (counts.get(id) ?? 0) + 1);
    };

    for (const entry of entries ?? []) {
        const check = entry[key];
        if (check) add(check);

        const gone = check?.status === 'notFound';
        for (const touchEntry of entry.touches ?? []) {
            if (gone) add(check);
            else if (touchEntry[key]) add(touchEntry[key]);
        }
    }

    return [...counts.entries()]
        .map(([user, checked]) => ({ user, checked }))
        .sort((one, other) => other.checked - one.checked);
}

// passState = «cómo va una verificación», sin la lista: { checked, total, closedAt, verifiedBy, checkers }. `checkers`
// (checkersOfPass) lleva a cada persona con su nombre y su foto si viene en `people` (Map _id → persona); si no, su _id.
const passState = (verification, pass, people = new Map()) => ({
    ...passProgress(verification.rotations, pass),
    closedAt: verification[`${passKey(pass)}ClosedAt`] ?? null,
    verifiedBy: verification[`${passKey(pass)}Verifier`] ?? null,
    checkers: checkersOfPass(verification.rotations, pass).map(item => ({ ...item, user: people.get(item.user) ?? item.user })),
});

// summarizeDay = «cómo va la verificación de cada local un día»: por local, sus turnos con rotaciones (o con
// verificación abierta), cuántas rotaciones de mesa tiene cada uno y cómo van sus dos verificaciones (null si nadie
// la abrió). Recibe las rotaciones del día (con establishment, shift, hourOccupies, date, takeOut, tableNumber), las
// verificaciones del día (planas) y, opcional, quiénes marcaron ([{ _id, name, surName, img }]: checkersOf), para
// decir el nombre y la foto de cada verificador.
export function summarizeDay(rotations, verifications, people = []) {
    const peopleById = new Map(people.map(person => [String(person._id), { _id: String(person._id), name: person.name ?? '', surName: person.surName ?? '', img: person.img ?? '' }]));
    const locals = new Map();
    const slotOf = (establishment, shift) => {
        const key = String(establishment?._id ?? establishment);
        if (!locals.has(key)) locals.set(key, { establishment: key, shifts: new Map() });
        const shifts = locals.get(key).shifts;
        if (!shifts.has(shift)) shifts.set(shift, { shift, rotations: 0, verification: null });
        return shifts.get(shift);
    };

    for (const rotation of rotations) {
        const shift = shiftOfRotation(rotation);
        if (shift && isVerifiable(rotation, shift)) slotOf(rotation.establishment, shift).rotations += 1;
    }

    for (const verification of verifications) {
        slotOf(verification.establishment, verification.shift).verification = {
            _id: verification._id,
            operator: verification.operator ?? null,
            first: passState(verification, 1, peopleById),
            second: passState(verification, 2, peopleById),
            totals: totalsOf(verification.rotations),
            effectiveness: verification.effectiveness ?? null,   //  la del último cierre: calcularla pide el horario
            firstPassEffectiveness: verification.firstPassEffectiveness ?? null,   //  la de la 1, congelada al cerrar la 2
        };
    }

    const order = (one, other) => SHIFTS.indexOf(one.shift) - SHIFTS.indexOf(other.shift);
    return [...locals.values()].map(local => ({ establishment: local.establishment, shifts: [...local.shifts.values()].sort(order) }));
}



// ── EL HISTORIAL ──────────────────────────────────────────────────────

// historyEntry = «una línea del historial»: quién, qué (HISTORY_ACTIONS) y cuándo, y lo que haga falta para leerla
export const historyEntry = ({ action, userId, pass = null, rotation = null, touch = null, from = null, to = null, note = '', now = new Date() }) => ({
    at: now,
    user: userId,
    action,
    pass: pass === null ? null : Number(pass),
    rotation,
    touch,
    from,
    to,
    note,
});



// ── LAS DEMORAS ───────────────────────────────────────────────────────

// DEFAULT_LIMIT = «el tiempo de referencia de un local que no tiene el suyo»: el general de Jarvis Express
// (LIMITE_GENERAL en Jarvis-express365, src/libs/limites/limitesDelLocal.js). Un tiempo '00:00:00' es «sin configurar».
export const DEFAULT_LIMIT = '00:03:30';

// limitsOf = «los tiempos de referencia de un local» (Local.timeServices, poblado): { attention, cleaning }, 'HH:MM:SS'
export function limitsOf(timeServices) {
    const configured = (time) => (secondsOfClock(time) ?? 0) > 0;
    return {
        attention: configured(timeServices?.firstAtenttion) ? timeServices.firstAtenttion : DEFAULT_LIMIT,
        cleaning: configured(timeServices?.TableCleaning) ? timeServices.TableCleaning : DEFAULT_LIMIT,
    };
}

// elapsedBetween = «cuánto pasó de una hora a otra», en segundos; pasada la medianoche, la hora vuelve a empezar.
// null si falta alguna.
export function elapsedBetween(from, to) {
    const start = secondsOfClock(from);
    const end = secondsOfClock(to);
    if (start === null || end === null) return null;
    return end >= start ? end - start : end + 24 * 3600 - start;
}

// delaysOf = «las demoras del turno»: de cada mesa que pasó de verdad (no la que «no está en el video»), su primera
// atención (de Ocupa a 1ra atención) y su limpieza (de Desocupa a Limpieza) contra los límites del local, y si el
// operador la reportó (firstAttentionDelay / cleaningDelay, la novedad). Solo entran las que pasaron del límite o
// se reportaron. Recibe las entradas de la verificación, las rotaciones (con sus horas y sus demoras reportadas) y
// los límites (limitsOf). Devuelve la forma de `delays` del modelo.
// Con el turno de la verificación (`shift`) y el reloj del local (`shiftOf`), cada demora va a la verificación del
// turno en que empieza: la primera atención, a la de la rotación; la limpieza, a la de su Desocupa (momentShiftOf).
// Así una heredada solo trae su limpieza nocturna, y la diurna deja la suya a la nocturna.
export function delaysOf(entries, rotations, limits, { shift = null, shiftOf = () => null } = {}) {
    const byId = new Map(rotations.map(rotation => [String(rotation._id), rotation]));
    const limitSeconds = { attention: secondsOfClock(limits.attention), cleaning: secondsOfClock(limits.cleaning) };
    const result = { limits: { attention: limits.attention, cleaning: limits.cleaning }, attention: 0, cleaning: 0, reported: 0, items: [] };
    const belongs = (rotation, field) => !shift || momentShiftOf(rotation, field, shiftOf) === shift;

    for (const entry of entries ?? []) {
        if (finalCheck(entry)?.status === 'notFound') continue;
        const rotation = byId.get(String(entry.rotation?._id ?? entry.rotation));
        if (!rotation) continue;

        const measures = [
            belongs(rotation, 'hourOccupies') && { kind: 'attention', seconds: elapsedBetween(rotation.hourOccupies, rotation.hourFirstAttention), reported: Boolean(rotation.firstAttentionDelay) },
            belongs(rotation, 'breakUp') && { kind: 'cleaning', seconds: elapsedBetween(rotation.breakUp, rotation.tableCleaning), reported: Boolean(rotation.cleaningDelay) },
        ].filter(Boolean);
        for (const measure of measures) {
            const over = measure.seconds !== null && limitSeconds[measure.kind] !== null && measure.seconds > limitSeconds[measure.kind];
            if (!over && !measure.reported) continue;
            if (over) result[measure.kind] += 1;
            if (measure.reported) result.reported += 1;
            result.items.push({ rotation: rotation._id, kind: measure.kind, seconds: measure.seconds, over, reported: measure.reported });
        }
    }
    return result;
}



// ── LA EFECTIVIDAD DEL OPERADOR (pedido del usuario, 2026-12-05) ──────
// «Un porcentaje de efectividad del 100 % que vaya restando con lo recuperado, toques, rotaciones y tiempos»: cuánto
// de lo que el operador tenía que anotar en el turno lo anotó bien, sin que la verificación tuviera que arreglarlo.
//
// Cada cosa que tenía que anotar es un PUNTO, y cada una que la verificación arregló es un FALLO:
//
//   Ocupa         de cada rotación que pasó de verdad (no la que «no está en el video»)
//   Desocupa      ídem, si se espera en este turno (abajo)
//   Limpieza      ídem
//   Toque         cada toque que pasó de verdad, de una rotación que pasó; aparte, el PRIMER TOQUE de cada mesa y los
//                 OTROS (el informe los cuenta así, y juntos se confunden: pedido del usuario, 2026-12-05)
//
// Falla un punto si: es de algo RECUPERADO del video (el operador no lo anotó); su hora se CORRIGIÓ más de la
// tolerancia —1 minuto en Ocupa, Desocupa y Limpieza, 30 segundos en el inicio de un toque— (sus correcciones, en el
// historial de la verificación: de la primera hora que tuvo a la de ahora); o FALTA (una Desocupa o Limpieza esperada
// sin hora, o que puso la verificación). Lo anotado que NO está en el video (una rotación o un toque de más) suma un
// punto que es también fallo.
//
// Desocupa y Limpieza se esperan en el turno de la rotación —«si tiene 80 Ocupa debería tener 80 Desocupa, al igual
// que la Limpieza»— salvo que la rotación «cierre en el nocturno»: su hora es del otro turno (`shiftOf`, con el horario
// del local), o todavía no la tiene y sigue abierta en Mesas.
//
//     efectividad = (puntos − fallos) / puntos   (null sin puntos)

// MOMENT_TOLERANCE / TOUCH_TOLERANCE = «cuánto se puede corregir una hora sin que cuente como fallo», en segundos
export const MOMENT_TOLERANCE = 60;
export const TOUCH_TOLERANCE = 30;

// operationalSeconds = «una hora en el orden del día operativo», en segundos (la madrugada va después); null sin hora.
// También decide el primer toque de cada rotación (touchRank.lib.js)
export const operationalSeconds = (time) => {
    const seconds = secondsOfClock(time);
    if (seconds === null) return null;
    return seconds < OPENS_AT * 3600 ? seconds + 24 * 3600 : seconds;
};

// correctionGap = «cuánto movió la verificación una hora»: de la que tenía (`original`) a la de ahora, en segundos
// (sin signo); null si no tenía hora (entonces no la anotó: no es un retraso sino una falta)
export const correctionGap = (original, current) => {
    const before = operationalSeconds(original);
    const after = operationalSeconds(current);
    return before === null || after === null ? null : Math.abs(after - before);
};

// idOfRef = «el _id de algo poblado o no», como texto
const idOfRef = (value) => String(value?._id ?? value ?? '');

// CORRECTED_FIELDS = «qué hora de la rotación corrige cada acción del historial»: 'correctOccupies' → 'hourOccupies'…
const CORRECTED_FIELDS = Object.fromEntries(Object.entries(MOMENT_ACTIONS).map(([field, action]) => [action, field]));

// touchStartOf = «la hora de inicio de un toque como la dice el historial»: '12:57:49–12:58:31' → '12:57:49';
// 'sin hora' → ''
const touchStartOf = (span) => {
    const start = String(span ?? '').split('–')[0];
    return secondsOfClock(start) === null ? '' : start;
};

// originalTimes = «la primera hora que tuvo cada cosa corregida»: lo que había antes de la PRIMERA corrección de la
// verificación. Un Map: '<_id rotación>:<campo>' → hora, y '<_id toque>:touch' → la hora de inicio del toque.
export function originalTimes(history) {
    const originals = new Map();
    const keep = (key, time) => { if (!originals.has(key)) originals.set(key, time); };
    for (const line of history ?? []) {
        const field = CORRECTED_FIELDS[line.action];
        if (field && line.rotation) keep(`${idOfRef(line.rotation)}:${field}`, line.from ?? '');
        if (line.action === 'correctTouchTime' && line.touch) keep(`${idOfRef(line.touch)}:touch`, touchStartOf(line.from));
    }
    return originals;
}

// emptyMoment = «cómo le fue a un tipo de momento»: cuántos se esperaban, cuántos bien, y por qué falló cada uno que no
const emptyMoment = () => ({ expected: 0, ok: 0, recovered: 0, missing: 0, late: 0, otherShift: 0 });

// firstTouchIdOf = «cuál es el PRIMER TOQUE de la mesa»: el de inicio más temprano en el orden del día operativo, de
// los que pasaron de verdad (el mismo que cuenta el informe: rankTouches en Client365); '' si ninguno tiene hora
const firstTouchIdOf = (touches) => {
    let firstId = '';
    let earliest = Infinity;
    for (const touch of touches) {
        const seconds = operationalSeconds(touch?.hourTouch);
        if (seconds !== null && seconds < earliest) { earliest = seconds; firstId = idOfRef(touch); }
    }
    return firstId;
};

// rotationOfEntry = «la rotación de verdad de una entrada»: la de `rotations`, o la entrada poblada; null si no hay
const rotationOfEntry = (entry, byId) => byId.get(idOfRef(entry.rotation))
    ?? (entry.rotation && typeof entry.rotation === 'object' ? entry.rotation : null);

// timeFailureFrom = «por qué falla una hora, según unas correcciones» (`originals`, de originalTimes): la corrección
// partió de una hora vacía (la puso quien corrigió: faltaba), o la movió más de la tolerancia; null si bien. Sin
// corrección, una hora vacía falla solo si `blankFails` (la del operador: no la anotó y nadie se la puso).
const timeFailureFrom = (originals, blankFails) => (key, current, tolerance) => {
    if (!originals.has(key)) return blankFails && !current ? 'missing' : null;
    const original = originals.get(key);
    if (!original) return 'missing';
    return (correctionGap(original, current) ?? 0) > tolerance ? 'late' : null;
};

// scorerOf = «lo que comparten las dos efectividades» (la del operador y la de la verificación 1), del turno `shift`:
//   judge(buckets, failure)   un punto en su grupo (o en varios: un toque va en `touches` y en el de su rango), bien
//                             o con el motivo por el que falla
//   addExtra(kind)            uno de más ('rotations' | 'touches'): un punto que es también fallo
//   momentsOf(rotation, carried) [campo, grupo] de las horas que se piden de la rotación en este turno (arriba, la regla)
//   touchesOf(entry, rotation) cada toque de la entrada: { touchEntry, touchId, touch, buckets }
//   finish()                  el resultado, con su porcentaje
function scorerOf(shift, shiftOf) {
    const result = {
        percent: null, points: 0, faults: 0,
        occupies: emptyMoment(), firstAttention: emptyMoment(), breakUp: emptyMoment(), cleaning: emptyMoment(),
        touches: emptyMoment(), firstTouches: emptyMoment(), otherTouches: emptyMoment(),
        extra: { rotations: 0, touches: 0 },
    };
    const judge = (buckets, failure) => {
        result.points += 1;
        if (failure) result.faults += 1;
        for (const bucket of [buckets].flat()) {
            bucket.expected += 1;
            if (failure) bucket[failure] += 1; else bucket.ok += 1;
        }
    };
    const addExtra = (kind) => { result.extra[kind] += 1; result.points += 1; result.faults += 1; };
    //  Una heredada (carried) no pide su Ocupa ni su 1ra atención, que son del turno anterior, ni una Desocupa o
    //  Limpieza vacía: esas las pide la verificación de su turno. Solo las horas suyas que caen en este.
    const momentsOf = (rotation, carried = false) => {
        const moments = carried ? [] : [['hourOccupies', result.occupies]];
        if (!carried && (rotation.hourFirstAttention || rotation.status !== 'open')) {
            moments.push(['hourFirstAttention', result.firstAttention]);
        }
        for (const [field, bucket] of [['breakUp', result.breakUp], ['tableCleaning', result.cleaning]]) {
            const time = rotation[field] ?? '';
            //  Cierra en el otro turno (su hora es de allí), o sigue abierta en Mesas sin ella: aquí no se espera
            const timeShift = time ? shiftOf(time) : null;
            if (timeShift && timeShift !== shift) { bucket.otherShift += 1; continue; }
            if (!time && (rotation.status === 'open' || carried)) continue;
            moments.push([field, bucket]);
        }
        return moments;
    };
    const touchesOf = (entry, rotation) => {
        const touchById = new Map((rotation.touch ?? []).map(touch => [idOfRef(touch), touch]));
        const standing = (entry.touches ?? []).filter(touchEntry => finalCheck(touchEntry)?.status !== 'notFound');
        //  En una heredada, si la mesa ya tuvo toques en el turno anterior (los que no están aquí), su primer toque
        //  fue de allí: los de este turno son todos «otros»
        const inEntry = new Set((entry.touches ?? []).map(touchEntry => idOfRef(touchEntry.touch)));
        const earlier = entry.carried && (rotation.touch ?? []).some(touch => !inEntry.has(idOfRef(touch)));
        const firstTouchId = earlier ? '' : firstTouchIdOf(standing.map(touchEntry => touchById.get(idOfRef(touchEntry.touch))).filter(Boolean));
        return (entry.touches ?? []).map((touchEntry) => {
            const touchId = idOfRef(touchEntry.touch);
            const rank = touchId === firstTouchId ? result.firstTouches : result.otherTouches;
            return { touchEntry, touchId, touch: touchById.get(touchId) ?? null, buckets: [result.touches, rank] };
        });
    };
    const finish = () => {
        result.percent = result.points > 0 ? Math.round(((result.points - result.faults) / result.points) * 1000) / 10 : null;
        return result;
    };
    return { judge, addExtra, momentsOf, touchesOf, finish };
}

/*  effectivenessOf = «la efectividad del operador en el turno» (arriba, la regla)
 *
 *  @param {Array}    entries    las rotaciones de la verificación (RotationEntry), con sus marcas y sus toques
 *  @param {Array}    rotations  las rotaciones de verdad (o las entradas pobladas), con hourOccupies, breakUp,
 *                               tableCleaning, status y touch[{ _id, hourTouch }]
 *  @param {Array}    history    el historial de la verificación (sus correcciones)
 *  @param {string}   shift      el turno de la verificación, 'day' | 'night'
 *  @param {function} shiftOf    (hora) → 'day' | 'night' | null: el turno de una hora del local ese día
 *  @returns {{ percent, points, faults, occupies, breakUp, cleaning, touches, firstTouches, otherTouches,
 *             extra: { rotations, touches } }}   touches = firstTouches + otherTouches
 */
export function effectivenessOf({ entries, rotations, history, shift, shiftOf = () => null }) {
    const byId = new Map((rotations ?? []).map(rotation => [idOfRef(rotation), rotation]));
    const timeFailure = timeFailureFrom(originalTimes(history), true);
    const { judge, addExtra, momentsOf, touchesOf, finish } = scorerOf(shift, shiftOf);

    for (const entry of entries ?? []) {
        const rotation = rotationOfEntry(entry, byId);
        if (!rotation) continue;
        const rotationId = idOfRef(entry.rotation);
        const recovered = entry.origin === 'verification';

        //  Lo que anotó y no está en el video: un punto de más, y un fallo. Lo recuperado y luego quitado no cuenta.
        if (finalCheck(entry)?.status === 'notFound') {
            if (!recovered) addExtra('rotations');
            continue;
        }

        for (const [field, bucket] of momentsOf(rotation, entry.carried)) {
            judge(bucket, recovered ? 'recovered' : timeFailure(`${rotationId}:${field}`, rotation[field] ?? '', MOMENT_TOLERANCE));
        }

        for (const { touchEntry, touchId, touch, buckets } of touchesOf(entry, rotation)) {
            const touchRecovered = touchEntry.origin === 'verification';
            if (finalCheck(touchEntry)?.status === 'notFound') {
                if (!touchRecovered) addExtra('touches');
                continue;
            }
            judge(buckets, recovered || touchRecovered ? 'recovered' : timeFailure(`${touchId}:touch`, touch?.hourTouch ?? '', TOUCH_TOLERANCE));
        }
    }

    return finish();
}


// ── LA EFECTIVIDAD DE LA VERIFICACIÓN 1 (pedido del usuario, 2026-12-05) ─
// «En la segunda verificación se evalúa si la primera verificación se hizo de manera correcta»: la 2 hace con la 1 lo
// mismo que la 1 con el operador. De lo que pasó de verdad (lo que queda después de la 2), cuánto dejó bien la 1 sin
// que la 2 tuviera que arreglarlo. Mismos puntos (Ocupa, Desocupa y Limpieza que se piden, y cada toque) y mismas
// tolerancias; los fallos son lo que arregló la 2:
//
//   se le escapó (recovered)   la 2 lo recuperó del video, o lo devolvió: la 1 dijo que no estaba y sí está
//   sin hora (missing)         la 2 le puso una hora que faltaba
//   corregido (late)           la 2 le movió la hora más de la tolerancia (desde la que dejó la 1)
//   de más (extra)             la 1 lo dio por bueno (lo confirmó o lo recuperó) y la 2 dice que no está en el video
//
// Lo que la 1 no llegó a mirar (sin su marca: nació en Mesas después de cerrarla) no cuenta. Mientras la 2 no ha
// tocado nada, todo lo de la 1 queda en pie: el 100 %, que no dice nada todavía (el panel lo enseña como pendiente).

/*  firstPassEffectivenessOf = «la efectividad de la verificación 1, según la 2»: los mismos parámetros y la misma forma
 *  que effectivenessOf
 */
export function firstPassEffectivenessOf({ entries, rotations, history, shift, shiftOf = () => null }) {
    const byId = new Map((rotations ?? []).map(rotation => [idOfRef(rotation), rotation]));
    const secondHistory = (history ?? []).filter(line => Number(line.pass) === 2);
    const timeFailure = timeFailureFrom(originalTimes(secondHistory), false);
    const { judge, addExtra, momentsOf, touchesOf, finish } = scorerOf(shift, shiftOf);
    //  addedBySecond = «lo recuperó la 2»: lo añadió una verificación y no tiene marca de la 1
    const addedBySecond = (item) => item.origin === 'verification' && !item.first;

    for (const entry of entries ?? []) {
        const rotation = rotationOfEntry(entry, byId);
        if (!rotation) continue;
        const rotationId = idOfRef(entry.rotation);
        //  Una heredada no lleva marca de la rotación (es del turno anterior): cuenta lo suyo si la 1 miró alguno de sus
        //  toques; sus horas nocturnas, entonces, también eran suyas
        const seenByFirst = entry.carried
            ? (entry.touches ?? []).some(touchEntry => touchEntry.first)
            : Boolean(entry.first?.status) || addedBySecond(entry);
        const firstStatus = entry.carried ? 'confirmed' : entry.first?.status ?? null;

        if (!entry.carried) {
            if (!seenByFirst) continue;
            if (finalCheck(entry)?.status === 'notFound') {
                if (firstStatus === 'confirmed') addExtra('rotations');
                continue;
            }
        }

        const rotationMissed = !entry.carried && (addedBySecond(entry) || firstStatus === 'notFound');
        if (seenByFirst) {
            for (const [field, bucket] of momentsOf(rotation, entry.carried)) {
                judge(bucket, rotationMissed ? 'recovered' : timeFailure(`${rotationId}:${field}`, rotation[field] ?? '', MOMENT_TOLERANCE));
            }
        }

        for (const { touchEntry, touchId, touch, buckets } of touchesOf(entry, rotation)) {
            //  Los toques de una mesa que la 1 quitó también los quitó ella, aunque no los marcara uno a uno
            const touchFirst = rotationMissed ? 'notFound' : (touchEntry.first?.status ?? null);
            if (!touchFirst && !addedBySecond(touchEntry)) continue;
            if (finalCheck(touchEntry)?.status === 'notFound') {
                if (touchFirst === 'confirmed') addExtra('touches');
                continue;
            }
            const touchMissed = addedBySecond(touchEntry) || touchFirst === 'notFound';
            judge(buckets, touchMissed ? 'recovered' : timeFailure(`${touchId}:touch`, touch?.hourTouch ?? '', TOUCH_TOLERANCE));
        }
    }

    return finish();
}



// CHECKER = «quién puso una marca», con su nombre y su foto
const CHECKER = 'name surName img';

// PEOPLE = «lo que viaja poblado con una verificación»: el local, el operador, los dos verificadores, cada rotación
// con lo que se mira de ella (sus horas, su mesa, sus toques, sus demoras reportadas, si sigue en vivo en Mesas) y
// quién la creó, quién puso cada marca de cada rotación y de cada toque (con su foto: pedido del usuario), quién hizo
// cada cosa del historial y quién escribió cada comentario (con su foto)
export const PEOPLE = [
    { path: 'establishment', select: 'name' },
    { path: 'operator', select: 'name surName img' },
    { path: 'firstVerifier', select: 'name surName img' },
    { path: 'secondVerifier', select: 'name surName img' },
    {
        path: 'rotations.rotation',
        select: 'tableNumber hourOccupies hourFirstAttention breakUp tableCleaning shift takeOut recovered status closedAt date touch createdBy updatedBy firstAttentionDelay cleaningDelay',
        //  Quién la creó y quién la tocó por última vez (quien la siguió llevando), con su foto: la tarjeta de la
        //  verificación los enseña (pedido del usuario, 2026-12-05)
        populate: [{ path: 'createdBy', select: 'name surName img' }, { path: 'updatedBy', select: 'name surName img' }],
    },
    { path: 'rotations.first.checkedBy', select: CHECKER },
    { path: 'rotations.second.checkedBy', select: CHECKER },
    { path: 'rotations.touches.first.checkedBy', select: CHECKER },
    { path: 'rotations.touches.second.checkedBy', select: CHECKER },
    { path: 'history.user', select: 'name surName' },
    { path: 'comments.user', select: 'name surName img' },
];



// ── LAS MARCAS PARA MESAS (Jarvis-express365) ─────────────────────────
// Pedido del usuario (2026-11-28): Mesas enseña, en vivo, la foto de quien verificó cada rotación y cada toque. Mesas
// no conoce los _id de la API sino los suyos (clientId), así que cada marca viaja con los dos. Llegan por
// GET /shift-verification/marks y por el socket ('verification-marks:<_id del local>'), una verificación entera
// cada vez: lo que no viene no está marcado.

// verificationMarksEvent = «el aviso en vivo de las marcas de un local»: 'verification-marks:<_id del local>'
export const verificationMarksEvent = (establishmentId) => `verification-marks:${establishmentId}`;

// idOf = «el _id de algo poblado o no», como texto
const idOf = (value) => String(value?._id ?? value ?? '');

// checkersOf = «quiénes pusieron alguna marca», sus _id sin repetir: para leer sus nombres y sus fotos
export function checkersOf(entries) {
    const ids = new Set();
    for (const entry of entries ?? []) {
        for (const item of [entry, ...(entry.touches ?? [])]) {
            for (const key of ['first', 'second']) if (item?.[key]?.checkedBy) ids.add(idOf(item[key].checkedBy));
        }
    }
    return [...ids];
}

// markOf = «una marca, como la lee Mesas»: { status, pass, at, by: { _id, name, surName, img } | null }; null sin marca
const markOf = (check, pass, people) => (check?.status
    ? { status: check.status, pass, at: check.checkedAt ?? null, by: people.get(idOf(check.checkedBy)) ?? null }
    : null);

// hasMark = «la rotación o alguno de sus toques tiene una marca»
const hasMark = (item) => Boolean(item.first || item.second || item.touches?.some(touch => touch.first || touch.second));

// marksOf = «las marcas de una verificación, para Mesas y Registros»
// Recibe la verificación (en objeto plano o documento; checkedBy poblado o no), sus rotaciones con su clientId y el de
// sus toques ([{ _id, clientId, touch: [{ _id, clientId }] }]) y quiénes marcaron ([{ _id, name, surName, img }]).
// Devuelve { verification, establishment, day, shift, rotations: [{ rotation, clientId, origin, first, second,
// touches: [{ touch, clientId, origin, first, second }] }] }, solo con las rotaciones que tienen alguna marca.
// `origin` dice si la anotó el operador ('operator') o la recuperó la verificación del video ('verification'): así
// Registros sabe qué toques añadió la verificación.
export function marksOf(verification, rotations, people) {
    const rotationOf = new Map((rotations ?? []).map(rotation => [idOf(rotation), rotation]));
    const personOf = new Map((people ?? []).map(person => [idOf(person), { _id: idOf(person), name: person.name ?? '', surName: person.surName ?? '', img: person.img ?? '' }]));

    const marked = (verification.rotations ?? []).map((entry) => {
        const rotation = rotationOf.get(idOf(entry.rotation));
        const clientOfTouch = new Map((rotation?.touch ?? []).map(touch => [idOf(touch), touch.clientId ?? '']));
        return {
            rotation: idOf(entry.rotation),
            clientId: rotation?.clientId ?? '',
            origin: entry.origin ?? 'operator',
            carried: Boolean(entry.carried),
            first: markOf(entry.first, 1, personOf),
            second: markOf(entry.second, 2, personOf),
            touches: (entry.touches ?? [])
                .map(touchEntry => ({
                    touch: idOf(touchEntry.touch),
                    clientId: clientOfTouch.get(idOf(touchEntry.touch)) ?? '',
                    origin: touchEntry.origin ?? 'operator',
                    first: markOf(touchEntry.first, 1, personOf),
                    second: markOf(touchEntry.second, 2, personOf),
                }))
                .filter(touch => touch.first || touch.second),
        };
    });

    return {
        verification: idOf(verification),
        establishment: idOf(verification.establishment),
        day: verification.operationalDate ? dayKeyOf(verification.operationalDate) : null,
        shift: verification.shift ?? null,
        rotations: marked.filter(hasMark),
    };
}

// mergeCarriedMarks = «las marcas de los dos turnos de un día, con cada rotación una sola vez»
// Una rotación que pasa a la noche está en las dos verificaciones: en la de su turno con su marca y sus toques, y en
// la nocturna, heredada, con sus toques nocturnos. Mesas guarda una entrada por rotación y la última que llega pisa a
// la otra: la heredada, sin marca de la rotación, le quitaba la del diurno. Aquí sus toques pasan a la entrada de la
// verificación de su turno (si allí está), y la heredada sale de la nocturna. Recibe y devuelve las de marksOf; no
// cambia las que recibe.
export function mergeCarriedMarks(payloads) {
    const ownerOf = new Map();
    const copies = (payloads ?? []).map(payload => ({ ...payload, rotations: payload.rotations.map(item => ({ ...item, touches: [...item.touches] })) }));
    for (const payload of copies) {
        for (const item of payload.rotations) {
            if (!item.carried) ownerOf.set(`${payload.establishment}|${payload.day}|${item.rotation}`, item);
        }
    }
    return copies.map(payload => ({
        ...payload,
        rotations: payload.rotations.filter((item) => {
            if (!item.carried) return true;
            const owner = ownerOf.get(`${payload.establishment}|${payload.day}|${item.rotation}`);
            if (!owner) return true;
            owner.touches.push(...item.touches);
            return false;
        }),
    }));
}



// ── LOS COMENTARIOS (pedido del usuario) ──────────────────────────────

// commentProblem = «por qué no se puede dejar ese comentario», o null. Si apunta a una rotación, tiene que ser una de
// la verificación. Se puede comentar con la verificación cerrada, y sin tenerla tomada: comentar no es verificar.
export function commentProblem(verification, { rotation }) {
    if (rotation && !findEntry(verification?.rotations ?? [], rotation)) return 'Esa rotación no está en esta verificación';
    return null;
}

// commentOf = «un comentario de la verificación, por su _id», o null
export const commentOf = (verification, commentId) => (verification?.comments ?? [])
    .find(comment => String(comment._id) === String(commentId)) ?? null;

// commentOwnerProblem = «por qué esa persona no puede editar ni borrar ese comentario», o null: solo su autor puede
export const commentOwnerProblem = (comment, userId) => (String(comment?.user?._id ?? comment?.user) === String(userId)
    ? null
    : 'Solo quien escribió el comentario lo puede editar o borrar');
