import { randomUUID } from 'node:crypto';
import * as yup from 'yup';
import { editableValidate, touchValidate, addedProcessValidate, dayToDate } from './rotation.schema.js';



// ══════════════════════════════════════════════════════════════════════
// CORREGIR UNA ROTACIÓN GUARDADA — lo que no toca la base
// ══════════════════════════════════════════════════════════════════════
// El controlador busca la rotación, llama a applyEdit y la guarda. Lo de en
// medio —qué señala el id, qué se puede corregir ahí y qué cambia de verdad—
// vive aquí, puro, para probarlo sin Mongo (test/rotation.test.ts).



// OPTIONS = «cómo se valida»: todos los errores juntos, y fuera lo que no esté en el esquema
const OPTIONS = { abortEarly: false, stripUnknown: true };



// isTakeOutTable = «la mesa es la de un pedido para llevar»: no es una mesa, es el
// ticket con '#' delante ('#110'). Es la misma regla de Jarvis-express365, que pone
// el ticket en el lugar de la mesa cuando el pedido no la tiene.
export const isTakeOutTable = (tableNumber) => String(tableNumber ?? '').trim().startsWith('#');



// ── UNA ROTACIÓN GUARDADA FUERA DE SU DÍA ──────────────────────────────
// Jarvis-express365 bloquea en Mesas las rotaciones de un día operativo anterior y solo deja guardarlas o
// eliminarlas. Al guardar una, el servidor la marca como abandonada: se quedó sin guardar a tiempo.

// DAY_MS = «los milisegundos de un día»: los días operativos se guardan como medianoche UTC
const DAY_MS = 24 * 3600 * 1000;

// abandonedOf = «la marca de abandonada de una rotación que se guarda», o null si se guarda en su día
// Recibe los dos días operativos ya calculados —el de la rotación y el del momento del guardado, con
// operationalDateOf (dvrFailure.lib.ts)—, quién la guarda y cuándo: así es pura y se prueba sin reloj.
// Una rotación de un día POSTERIOR al del guardado (un reloj mal puesto en el equipo) tampoco se marca.
export function abandonedOf({ operationalDate, savedOperationalDate, savedBy = null, savedAt = new Date() }) {
    const daysLate = Math.round((savedOperationalDate.getTime() - operationalDate.getTime()) / DAY_MS);

    if (!(daysLate >= 1)) return null;
    return { operationalDate, savedOperationalDate, daysLate, savedAt, savedBy };
}


// operationalDaysOf = «el día operativo de una rotación que llega y el del momento en que llega», como Date (la
// medianoche UTC de ese día, la forma de operationalDate)
// Mandan los del EQUIPO, con la hora de Windows (`day` y `today`; pedido del usuario, 2026-11-14): la rotación se
// guarda en el día en que se vio en Mesas, sin recalcularlo con la hora de Caracas. Un Jarvis Express de antes no
// los manda, y entonces valen los que calcula quien llama con operationalDateOf (dvrFailure.lib.ts), de `date` y de
// su reloj: llegan ya hechos (fromDate, fromNow), y así esto es puro y se prueba sin reloj.
export function operationalDaysOf({ day = null, today = null } = {}, { fromDate, fromNow }) {
    return {
        operationalDate: day ? dayToDate(day) : fromDate,
        savedOperationalDate: today ? dayToDate(today) : fromNow,
    };
}



// PEOPLE = «las personas que viajan con cada rotación», con su nombre y su foto: quién la creó, quién hizo
// el último cambio mientras estaba abierta, quién hizo cada corrección y, si se guardó tarde, quién la guardó
// así (Jarvis-express365 las enseña en «Creador», «Edición», el title de la fila de Mesas, la lista de cambios y
// la marca de abandonada). Lo usan el GET, el PUT y los avisos en vivo, para que todos den la misma forma.
export const PEOPLE = [
    { path: 'createdBy', select: 'name surName img' },
    { path: 'updatedBy', select: 'name surName img' },
    { path: 'changes.user', select: 'name surName img' },
    { path: 'abandoned.savedBy', select: 'name surName img' },
];



// ROTATION_METHODS = «lo que se avisa en vivo»: que se guardó una rotación (post) o que se corrigió (put)
export const ROTATION_METHODS = ['post', 'put'];

// rotationEvent = «el nombre del evento en vivo de un local»: '<nombre del local>-post' o
// '<nombre del local>-put' ('Francisca Doral-post'). Con el nombre del local dentro, cada pantalla escucha
// solo el suyo (el nombre es único en Local, y es con lo que Jarvis-express365 pide las rotaciones guardadas).
export const rotationEvent = (method, localName) => `${localName}-${method}`;



// ── EL RESUMEN DEL DÍA DE CADA LOCAL (GET /rotation/summary) ──────────

// emptyCount = «rotaciones y toques sin nada contado»
const emptyCount = () => ({ live: 0, saved: 0, rotations: 0, firsts: 0, others: 0 });

// emptySummary = «un local sin nada contado todavía»
const emptySummary = (establishment) => ({
    establishment,
    ...emptyCount(),
    delays: { attention: 0, cleaning: 0, preparation: 0, total: 0 },
});

// countInto = «suma una rotación a un conteo»: en vivo o guardada, y sus toques (primer toque y los siguientes)
function countInto(count, rotation, touches) {
    if (rotation.status === 'open') count.live += 1;
    else count.saved += 1;
    count.rotations += 1;
    if (touches > 0) {
        count.firsts += 1;
        count.others += touches - 1;
    }
}

// summaryOfRotations = «lo de un día de cada local, ya contado», con las reglas del visor de mesas y del informe:
//   - en vivo = abierta (sigue en Mesas); guardada = cerrada. Las dos son rotaciones del día;
//   - los pedidos para llevar (mesa '#110') no son una mesa: no cuentan en nada;
//   - primer toque = rotación con algún toque de gerente; otros = los que vienen después del primero en la misma
//     rotación (por eso «otros» se mide sobre los primeros y puede pasar del 100 %);
//   - demoras = las REPORTADAS desde Mesas, las que tienen su novedad apuntada: primera atención y limpieza en la
//     rotación, preparación en cada pedido. Son los tres grupos de demora del informe semanal.
// Recibe rotaciones con establishment, status, takeOut/tableNumber, touch, firstAttentionDelay, cleaningDelay y
// process[].preparationDelay. Devuelve una fila por local que tuvo alguna, sin nombre (lo pone el controlador).
export function summaryOfRotations(rotations) {
    const byLocal = new Map();
    for (const rotation of rotations ?? []) {
        if (rotation.takeOut || isTakeOutTable(rotation.tableNumber)) continue;
        const key = String(rotation.establishment);
        const row = byLocal.get(key) ?? emptySummary(key);

        const touches = rotation.touch?.length ?? 0;
        countInto(row, rotation, touches);

        if (rotation.firstAttentionDelay) row.delays.attention += 1;
        if (rotation.cleaningDelay) row.delays.cleaning += 1;
        for (const process of rotation.process ?? []) {
            if (process?.preparationDelay) row.delays.preparation += 1;
        }
        row.delays.total = row.delays.attention + row.delays.cleaning + row.delays.preparation;

        byLocal.set(key, row);
    }
    return [...byLocal.values()];
}



// ── MESAS EN VIVO: la rotación abierta que se sube mientras se trabaja ──

// SYNC_ACTIONS = «lo que se avisa de una rotación de Mesas»: que se subió (creada, cambiada o cerrada) o que se quitó
export const SYNC_ACTIONS = ['upsert', 'remove'];

// rotationSyncEvent = «el evento en vivo de las rotaciones de Mesas de un local»: 'rotation-sync:<_id del local>'.
// Por el _id y no por el nombre: lo escuchan Mesas de Jarvis-express365 y las verificaciones de Client365, y las dos
// tienen el _id a mano; un local renombrado no deja a nadie escuchando un evento viejo.
export const rotationSyncEvent = (establishmentId) => `rotation-sync:${establishmentId}`;


// syncOutcome = «qué hacer con una rotación que sube Mesas» (PUT /rotation/client=)
// Recibe la que ya hay (un documento, o null) y la que llega, ya validada (syncValidate). Devuelve:
//   'create'    no existe todavía: se crea
//   'update'    existe, sigue abierta y lo que llega es igual de nuevo o más: se reemplaza (y se cierra, si llega cerrada)
//   'stale'     existe abierta, pero lo que llega cambió ANTES que lo guardado (una subida atrasada de un equipo que
//               estuvo sin internet, o de otro equipo): no se toca, y se responde la del servidor para que la adopte
//   'repeated'  ya está cerrada y lo que llega también la cierra: un reintento del disquete; no se toca
//   'closed'    ya está cerrada y lo que llega la quiere abierta: es de Registros, ya no de Mesas
// Las de antes de existir `status` cuentan como cerradas. Sin clientUpdatedAt en lo que llega, gana lo que llega.
export function syncOutcome(existing, incoming) {
    if (!existing) return 'create';

    if (existing.status !== 'open') return incoming.status === 'closed' ? 'repeated' : 'closed';

    const stored = existing.clientUpdatedAt ? new Date(existing.clientUpdatedAt).getTime() : -Infinity;
    const arriving = incoming.clientUpdatedAt ? new Date(incoming.clientUpdatedAt).getTime() : Infinity;
    return arriving < stored ? 'stale' : 'update';
}


// keepIds = «la lista que sube Mesas (procesos o toques), con el _id que ya tenía cada uno en la API», por su
// clientId. Sin esto, cada subida reemplazaba la lista y Mongo les daba un _id nuevo: la verificación de turno, que
// marca cada toque por su _id, perdía sus marcas con cada cambio en Mesas. Lo que no tiene clientId, o es nuevo,
// sale sin _id y Mongo le da uno.
// También conserva la foto de la verificación de un toque recuperado (`photo`, pedido del usuario, 2026-12-06): la pone
// solo el servidor y Mesas no la sube, así que sin esto la primera subida después de recuperarlo la borraba.
export function keepIds(current, incoming) {
    const storedOf = new Map((current ?? []).filter(item => item?.clientId && item?._id).map(item => [String(item.clientId), item]));
    return incoming.map((item) => {
        const stored = item?.clientId ? storedOf.get(String(item.clientId)) : null;
        if (!stored) return item;
        const photo = stored.photo && !item.photo ? plainPhoto(stored.photo) : null;
        return photo ? { ...item, _id: stored._id, photo } : { ...item, _id: stored._id };
    });
}

// plainPhoto = «la foto de un toque, en objeto plano»: la de un subdocumento de Mongoose no se puede llevar tal cual a
// otro toque
const plainPhoto = photo => (typeof photo?.toObject === 'function' ? photo.toObject() : { ...photo });


// stampServerChange = «una rotación ABIERTA cambió en el servidor y no en Mesas»: una corrección, un toque añadido o
// quitado, o uno recuperado por la verificación. Queda como su último cambio (updatedBy, clientUpdatedAt), después del
// último que se sabe de ella: así Mesas la adopta al llegarle por el socket (remoteAction) y una subida suya que sea
// más vieja no la pisa (syncOutcome 'stale'). Devuelve true si la rotación está abierta (hay que avisar a Mesas con
// emitRotationSync); a una guardada no le hace nada.
export function stampServerChange(rotation, userId, now = new Date()) {
    if (rotation?.status !== 'open') return false;
    const stored = rotation.clientUpdatedAt ? new Date(rotation.clientUpdatedAt).getTime() : -Infinity;
    rotation.clientUpdatedAt = new Date(Math.max(now.getTime(), stored + 1));
    rotation.updatedBy = userId;
    return true;
}


// applySync = «poner en una rotación (un documento de Mongoose) lo que sube Mesas»
// Reemplaza todo lo que se anota —horas, procesos, toques, demoras y avisos…— con lo que llega (ya validado con
// syncValidate) y apunta lo que pone el servidor: su día operativo, quién hizo el cambio (updatedBy) y cuándo cambió
// en el equipo (clientUpdatedAt; sin él, ahora). Si llega cerrada, la cierra: cuándo (closedAt) y la marca de
// abandonada que le toque (null si se cierra en su día). Lo que la identifica —el local, el clientId— y su autor
// no se tocan. Los cálculos con el reloj (operationalDateOf) los hace quien llama: así esto se prueba sin él.
// No guarda, ni anota en `changes`: mientras está abierta se reemplaza entera; el historial de correcciones
// empieza cuando se guarda (applyEdit).
export function applySync(rotation, incoming, { userId, now = new Date(), operationalDate, abandoned = null }) {

    // data = «lo que se anota», sin lo que identifica la rotación ni lo que decide el servidor. Sus días (day, today)
    // tampoco: ya están en operationalDate y en la marca de abandonada (operationalDaysOf).
    const { establishment, clientId, status, clientUpdatedAt, day, today, deviceId, ...data } = incoming;

    //  Sus procesos y sus toques conservan el _id que ya tenían (keepIds): la verificación de turno marca cada toque
    //  por su _id, y las rotaciones abiertas también se verifican
    if (Array.isArray(data.process)) data.process = keepIds(rotation.process, data.process);
    if (Array.isArray(data.touch)) data.touch = keepIds(rotation.touch, data.touch);

    //  El equipo donde nació: solo al crearla. Después no cambia, y una de antes del campo se queda sin él (antes, el
    //  primer equipo que la subía se la quedaba, y se apuntaba la de otro)
    rotation.set({ ...data, operationalDate, status, updatedBy: userId, clientUpdatedAt: clientUpdatedAt ?? now, deviceId: rotation.isNew ? (deviceId || null) : (rotation.deviceId ?? null) });
    if (status === 'closed') rotation.set({ closedAt: now, abandoned });
    return rotation;
}



// targetOf = «lo que señala un id dentro de una rotación»: la rotación misma,
// uno de sus procesos o uno de sus toques, con su tipo ('rotation' | 'process' |
// 'touch'). null si no es ninguno de ellos.
export function targetOf(rotation, id) {
    if (rotation._id.equals(id)) return { kind: 'rotation', target: rotation };

    for (const kind of ['process', 'touch']) {
        const target = rotation[kind].id(id);
        if (target) return { kind, target };
    }
    return null;
}



// applyEdit = «aplicar una corrección a una rotación (un documento de Mongoose)»
// Valida SOLO las propiedades del body que se pueden corregir en lo señalado
// (editableValidate), las aplica y anota en `changes` una línea por cada una que
// de verdad cambie. No guarda: eso lo hace quien llama, si hubo cambios.
// Devuelve las líneas anotadas ([] si nada cambió). Lanza un ValidationError de
// yup —que asyncHandler responde como 400— si un valor no vale, si el body no
// trae nada que se pueda corregir o si el id no es de esta rotación.
export async function applyEdit(rotation, id, body, userId) {

    const pointed = targetOf(rotation, id);
    if (!pointed) throw new yup.ValidationError('Ese id no es de esta rotación, ni de uno de sus procesos o toques');

    const { kind, target } = pointed;
    const schema = editableValidate[kind];

    // fields = «lo que se pidió corregir»: las propiedades del body que se pueden corregir en eso
    const fields = Object.keys(body ?? {}).filter(field => Object.hasOwn(schema.fields, field));
    if (fields.length === 0) throw new yup.ValidationError('No hay nada que corregir: el body no trae ninguna propiedad que se pueda cambiar');

    const data = await schema.pick(fields).validate(body, OPTIONS);

    // changes = «lo que de verdad cambia», una línea por propiedad
    const changes = fields
        .filter(field => target.get(field) !== data[field])
        .map(field => ({ user: userId, target: id, property: field, oldValue: target.get(field), newValue: data[field] }));

    if (changes.length > 0) {
        target.set(data);
        rotation.changes.push(...changes);
    }

    return changes;
}



// ── AÑADIR Y QUITAR TOQUES DE UNA ROTACIÓN GUARDADA ───────────────────
// applyEdit corrige lo que ya existe; los toques, además, se añaden y se quitan
// después de guardar (la pestaña «Registros» de Jarvis-express365). Cada uno deja
// su línea en `changes`, con la propiedad 'touch' y el toque dicho en una línea
// (touchSummary): de nada al toque al añadirlo, y del toque a nada al quitarlo.
// Ninguna guarda: eso lo hace quien llama.

// touchSummary = «un toque dicho en una línea», para el antes y el después de `changes`: 'Daniel Flores · 10:41:30'
const touchSummary = (touch) => `${touch.name || 'Gerente'} · ${touch.hourTouch || '-'}`;


// addTouchTo = «apuntar un toque nuevo en una rotación guardada» (un documento de Mongoose)
// Se valida como los toques de una rotación al guardarla (touchValidate), y además tiene que traer su hora.
// Sin `createdAt` se toma ahora, el momento real del clic. Sin `clientId` se le da uno: si la rotación sigue abierta,
// Mesas lo recibe con ese id y lo vuelve a subir con él, y el toque conserva su _id (keepIds). Devuelve el toque
// añadido, ya con su _id.
// Lanza un ValidationError —que asyncHandler responde como 400— si el toque no vale o si la rotación es un
// pedido para llevar, que no lleva toques.
export async function addTouchTo(rotation, body, userId) {

    if (isTakeOutTable(rotation.tableNumber)) throw new yup.ValidationError('Un pedido para llevar no lleva toques de gerente');

    const data = await touchValidate.validate(body ?? {}, OPTIONS);
    if (!data.hourTouch) throw new yup.ValidationError('Falta la hora del toque');

    rotation.touch.push({ ...data, clientId: data.clientId || randomUUID(), createdAt: data.createdAt ?? new Date() });
    const touch = rotation.touch[rotation.touch.length - 1];

    rotation.changes.push({ user: userId, target: touch._id, property: 'touch', oldValue: null, newValue: touchSummary(touch) });
    return touch;
}


// correctTouchManager = «cambiar el gerente de un toque» (un documento de Mongoose): lo corrige la verificación,
// cuando alguien marcó el gerente que no era. Cambia las dos cosas —su `ref` (el gerente del local) y su `name`—
// porque la placa del toque (G1, A2…) se busca primero por el `ref`: cambiar solo el nombre dejaría la placa del
// gerente equivocado. Anota en `changes` una línea con la propiedad 'name', del nombre de antes al nuevo. No guarda.
// Devuelve las líneas anotadas ([] si era el mismo gerente). Lanza un ValidationError —400— si el toque no es de esta
// rotación o falta el gerente.
export function correctTouchManager(rotation, touchId, { ref = null, name }, userId) {
    const touch = rotation.touch.id(touchId);
    if (!touch) throw new yup.ValidationError('Ese toque no es de esta rotación');

    const newName = String(name ?? '').trim();
    if (!newName) throw new yup.ValidationError('Falta el gerente del toque');

    const sameManager = String(touch.ref ?? '') === String(ref ?? '') && touch.name === newName;
    if (sameManager) return [];

    const change = { user: userId, target: touch._id, property: 'name', oldValue: touch.name, newValue: newName };
    touch.set({ ref: ref ?? null, name: newName });
    rotation.changes.push(change);
    return [change];
}


// correctTouchTime = «cambiar las horas de un toque» (un documento de Mongoose): las corrige la verificación, cuando
// el operador apuntó el toque a otra hora de la que se ve en el video (pedido del usuario). Anota en `changes` una
// línea por cada hora que cambia ('hourTouch', 'hourTouchFinish'). `createdAt` —el clic de verdad— no cambia. No
// guarda. Devuelve las líneas anotadas ([] si no cambió nada). Lanza un ValidationError —400— si el toque no es de
// esta rotación o falta el inicio.
export function correctTouchTime(rotation, touchId, { hourTouch, hourTouchFinish = '' }, userId) {
    const touch = rotation.touch.id(touchId);
    if (!touch) throw new yup.ValidationError('Ese toque no es de esta rotación');
    if (!hourTouch) throw new yup.ValidationError('Falta la hora de inicio del toque');

    const next = { hourTouch, hourTouchFinish: hourTouchFinish ?? '' };
    const changes = Object.entries(next)
        .filter(([property, value]) => (touch[property] ?? '') !== value)
        .map(([property, value]) => ({ user: userId, target: touch._id, property, oldValue: touch[property] ?? '', newValue: value }));
    if (changes.length === 0) return [];

    touch.set(next);
    rotation.changes.push(...changes);
    return changes;
}


// removeTouchFrom = «quitar un toque de una rotación guardada», señalado por su _id
// Devuelve el toque quitado. Lanza un ValidationError (400) si ese toque no es de esta rotación.
export function removeTouchFrom(rotation, touchId, userId) {

    const touch = rotation.touch.id(touchId);
    if (!touch) throw new yup.ValidationError('Ese toque no es de esta rotación');

    rotation.changes.push({ user: userId, target: touch._id, property: 'touch', oldValue: touchSummary(touch), newValue: null });
    rotation.touch.pull(touch._id);
    return touch;
}



// ── AÑADIR UN TICKET A UNA ROTACIÓN GUARDADA (POST /rotation/id=/process) ─
// Desde la pestaña «Registros» de Jarvis-express365, cualquiera con sesión (pedido del usuario, 2026-11-28; primero fue
// solo quien guardó la rotación, y luego pidió «que se pueda agregar desde allí»). Como un toque añadido, deja su línea
// en `changes` con la propiedad 'process', quién lo añadió y el ticket dicho en una línea. No guarda: eso lo hace quien
// llama.

// processSummary = «un proceso dicho en una línea», para `changes`: 'Ticket 14 · plato fuerte'
const processSummary = (process) => `Ticket ${process.ticketNumber || '-'}${process.dishType ? ` · ${process.dishType}` : ''}`;

// addProcessTo = «añadir un ticket a una rotación guardada» (un documento de Mongoose)
// Se valida con addedProcessValidate: el número no puede faltar. Nace con su clientId (para Mesas, si la rotación
// siguiera abierta) y su _id. Devuelve el proceso añadido. Lanza un ValidationError —que asyncHandler responde como
// 400— si no vale o si la rotación es un pedido para llevar, que es un solo ticket.
export async function addProcessTo(rotation, body, userId) {

    if (isTakeOutTable(rotation.tableNumber)) throw new yup.ValidationError('Un pedido para llevar es un solo ticket: no se le añaden más');

    const data = await addedProcessValidate.validate(body ?? {}, OPTIONS);
    rotation.process.push({ ...data, clientId: randomUUID() });
    const process = rotation.process[rotation.process.length - 1];

    rotation.changes.push({ user: userId, target: process._id, property: 'process', oldValue: null, newValue: processSummary(process) });
    return process;
}



// ── BORRAR UNA ROTACIÓN GUARDADA (DELETE /rotation/id=) ───────────────
// Desde la pestaña «Registros» de Jarvis-express365. Solo la borra QUIEN LA GUARDÓ (pedido del usuario,
// 2026-11-28: «solo con la cuenta de la misma persona que la creó»), y no si Client365 ya la verificó: lo
// que dijo la verificación se perdería con ella. Una abierta es de Mesas, que tiene su propio DELETE.

// REMOVED_METHOD = «el aviso en vivo de una rotación borrada»: '<nombre del local>-delete', con su _id
export const REMOVED_METHOD = 'delete';

// ── LO QUE SE PUEDE CAMBIAR DE UNA ROTACIÓN ───────────────────────────
// Pedido del usuario (2026-11-29, en Mesas y en Registros; antes, desde el 2026-11-28, una verificada se bloqueaba
// entera):
//   · CUALQUIERA LA CAMBIA Y LA GUARDA, sea quien sea y desde el equipo que sea. Del 2026-11-29 a mediodía hubo un
//     candado de autor (y luego de autor o su mismo equipo), y se QUITÓ esa misma tarde por pedido del usuario («quita
//     todo el bloqueo para editar o guardar»): a los operadores se les deshacían las horas y los toques al subirlos.
//     Borrar una guardada sí sigue siendo solo de su autor (removalProblem). El equipo donde nació (deviceId) se sigue
//     apuntando, para saberlo, pero no decide nada.
//   · En cuanto la ÚLTIMA verificación de turno que la miró (la 2 si dijo algo; si no, la 1) CONFIRMA que está en el
//     video, ni él: su número de mesa y su Ocupa (VERIFIED_FIELDS) y cada toque confirmado quedan FIJOS. 423
//     (VERIFIED_LOCK_MESSAGE). Lo que la última dijo que NO está —no coincide— se puede corregir (pedido del usuario,
//     2026-12-05; antes, cualquier marca lo fijaba). Lo demás —1ra atención, Desocupa, Limpieza, tickets y toques
//     nuevos— sigue abierto siempre: una mesa en vivo se verifica mientras sigue ocupada, y hay que poder terminarla.
// Lo que cambia la propia verificación (corregir la mesa o un toque, recuperar uno del video) entra por su camino
// (/shift-verification), sin estas reglas: lo hace quien verifica, que no es el autor.

// VERIFIED_FIELDS = «lo de la rotación misma que la verificación deja fijo»
export const VERIFIED_FIELDS = ['tableNumber', 'hourOccupies'];

// VERIFIED_LOCK_MESSAGE = «por qué no se puede cambiar lo verificado»: lo que lee el operador
export const VERIFIED_LOCK_MESSAGE = 'Esta rotación ya se verificó en Client365: la mesa, Ocupa y los toques que están en el video ya no se cambian';

// DEVICE_HEADER = «la cabecera con el equipo de quien pide» (Jarvis-express365: libs/tickets/deviceId.js)
export const DEVICE_HEADER = 'x-jarvis-device';

// requestDevice = «el equipo de quien pide», de su cabecera: un texto corto, o null si no viene. Se apunta en la
// rotación que nace (syncRotation), y nada más.
export const requestDevice = (headers) => {
    const value = String(headers?.[DEVICE_HEADER] ?? '').trim();
    return value && value.length <= 64 ? value : null;
};

// entryOf = «lo que la verificación de turno anotó de esta rotación» (su entrada, marcada o no), o null si no está
export const entryOf = (verification, rotationId) => verification?.rotations?.find(item => String(item.rotation?._id ?? item.rotation) === String(rotationId)) ?? null;

// mergedEntryOf = «lo que anotaron de esta rotación todas las verificaciones que la tienen», en una sola entrada, o
// null si no está en ninguna. Una rotación que pasa a la noche está en la verificación de su turno y, heredada
// (`carried`), en la nocturna, cada una con los toques de su turno (pedido del usuario, 2026-12-06): la marca de la
// rotación es la de su turno, y los toques, los de las dos.
export function mergedEntryOf(verifications, rotationId) {
    const entries = (verifications ?? []).map(verification => entryOf(verification, rotationId)).filter(Boolean);
    if (entries.length === 0) return null;
    const owner = entries.find(entry => !entry.carried) ?? { first: null, second: null };
    return { ...owner, touches: entries.flatMap(entry => entry.touches ?? []) };
}

// confirmed = «la última verificación que lo miró dice que está en el video»: la 2 si dijo algo; si no, la 1 (como
// finalCheck en shiftVerification.lib.js). Lo que la última dijo que NO está —no coincide— se puede corregir
// (pedido del usuario, 2026-12-05; hasta entonces, cualquier marca lo dejaba fijo).
const confirmed = (item) => (item?.second ?? item?.first)?.status === 'confirmed';

// lockOf = «lo que la verificación dejó fijo en una rotación»: { verified, touches }. `verified` si la última
// verificación confirmó la rotación (su mesa y su Ocupa quedan fijas); `touches`, el Set de los _id de los toques que
// confirmó. Recibe su entrada (entryOf). Borrarla es otra regla (removalProblem): con cualquier marca, ya no.
export function lockOf(entry) {
    return {
        verified: confirmed(entry),
        touches: new Set((entry?.touches ?? []).filter(confirmed).map(touch => String(touch.touch))),
    };
}

// NO_LOCK = «nada fijo»: la rotación no está en ninguna verificación, o nadie la ha marcado
export const NO_LOCK = Object.freeze({ verified: false, touches: new Set() });

// editProblem = «por qué no se puede hacer este cambio en una rotación», { status, message }, o null si se puede: solo
// lo que la verificación dejó fijo (423). Quién lo pide y desde qué equipo ya no cuenta (ver arriba).
// Recibe lo fijo (lockOf), qué se toca ('rotation' | 'process' | 'touch', con su _id) y, en la rotación misma, qué
// propiedades.
export function editProblem({ lock = NO_LOCK, kind = 'rotation', targetId = null, fields = [] }) {
    if (kind === 'rotation' && lock.verified && fields.some(field => VERIFIED_FIELDS.includes(field))) return { status: 423, message: VERIFIED_LOCK_MESSAGE };
    if (kind === 'touch' && targetId && lock.touches.has(String(targetId))) return { status: 423, message: VERIFIED_LOCK_MESSAGE };
    return null;
}

// TOUCH_FIELDS = «lo de un toque que viaja de Mesas», lo que se compara y se devuelve al dejarlo fijo
const TOUCH_FIELDS = ['clientId', 'ref', 'name', 'hourTouch', 'hourTouchFinish', 'createdAt', 'recovered'];

// plainTouch = «un toque guardado, como lo sube Mesas» (sin su _id: keepIds se lo vuelve a poner por su clientId)
export const plainTouch = (touch) => Object.fromEntries(TOUCH_FIELDS.filter(field => touch?.[field] !== undefined).map(field => [field, touch[field]]));

// sameTouch = «un toque de Mesas dice lo mismo que el guardado» en lo que se ve: gerente y horas
export const sameTouch = (incoming, stored) => String(incoming?.ref ?? '') === String(stored?.ref ?? '') && (incoming?.name ?? '') === (stored?.name ?? '')
    && (incoming?.hourTouch ?? '') === (stored?.hourTouch ?? '') && (incoming?.hourTouchFinish ?? '') === (stored?.hourTouchFinish ?? '');

// holdVerified = «lo que sube Mesas, sin tocar lo que la verificación dejó fijo» (PUT /rotation/client=)
// Recibe la rotación guardada, lo que llega (ya validado) y lo fijo (lockOf). Devuelve { incoming, held }: lo que llega
// con la mesa y Ocupa de la guardada (si está verificada) y con cada toque marcado tal cual está guardado —también si
// Mesas lo quitó—, y `held` si hubo que dejar algo como estaba: entonces Mesas tiene que recibir la del servidor.
// Pasa en carreras: un cambio hecho sin internet, o antes de que a Mesas le llegara la marca.
export function holdVerified(rotation, incoming, lock = NO_LOCK) {
    let held = false;
    const kept = { ...incoming };

    if (lock.verified) {
        for (const field of VERIFIED_FIELDS) {
            if (kept[field] === undefined || kept[field] === rotation[field]) continue;
            kept[field] = rotation[field];
            held = true;
        }
    }

    if (Array.isArray(kept.touch) && lock.touches.size > 0) {
        const fixed = (rotation.touch ?? []).filter(touch => lock.touches.has(String(touch._id)));
        const byClient = new Map(fixed.filter(touch => touch.clientId).map(touch => [String(touch.clientId), touch]));
        const seen = new Set();

        kept.touch = kept.touch.map((touch) => {
            const stored = touch?.clientId ? byClient.get(String(touch.clientId)) : null;
            if (!stored) return touch;
            seen.add(String(stored._id));
            if (sameTouch(touch, stored)) return touch;
            held = true;
            return plainTouch(stored);
        });

        //  Los marcados que Mesas quitó vuelven
        for (const stored of fixed) {
            if (seen.has(String(stored._id))) continue;
            kept.touch.push(plainTouch(stored));
            held = true;
        }
    }

    return { incoming: held ? kept : incoming, held };
}

// verifiedEntryOf = «lo que dijo la verificación de esta rotación», si dijo algo: su entrada, con la marca de la 1 o de
// la 2. null si no está en la verificación o no la ha marcado nadie. Recibe la verificación de turno (plana o null).
export function verifiedEntryOf(verification, rotationId) {
    const entry = verification?.rotations?.find(item => String(item.rotation?._id ?? item.rotation) === String(rotationId)) ?? null;
    return entry && (entry.first || entry.second) ? entry : null;
}


// isAuthor = «quien pide es quien creó la rotación» (createdBy, poblado o no). Solo él la puede borrar (pedido del
// usuario, 2026-11-28).
export function isAuthor(rotation, userId) {
    const author = rotation?.createdBy?._id ?? rotation?.createdBy;
    return Boolean(author && userId) && String(author) === String(userId);
}

// removalProblem = «por qué no se puede borrar esta rotación», o null si se puede
// Recibe la rotación (createdBy poblado o no), el _id de quien la quiere borrar y la verificación de turno que
// la tiene (ShiftVerification, en objeto plano), o null si no está en ninguna. Devuelve { status, message }:
// 403 si no la guardó quien pide; 409 si sigue abierta en Mesas o si la verificación ya dijo algo de ella.
export function removalProblem(rotation, userId, verification = null) {

    if (!isAuthor(rotation, userId)) {
        return { status: 403, message: 'Solo quien guardó la rotación puede borrarla' };
    }

    if (rotation.status === 'open') {
        return { status: 409, message: 'Esta rotación sigue en Mesas: se quita desde allí' };
    }

    // entry = «lo que la verificación anotó de esta rotación»: si la revisó (first / second), si la recuperó ella
    // (origin 'verification') o si la verificación ya se cerró, borrarla dejaría la verificación coja
    const entry = verification?.rotations?.find(item => String(item.rotation?._id ?? item.rotation) === String(rotation._id)) ?? null;
    if (verification && (verification.firstClosedAt || (entry && (entry.first || entry.second || entry.origin === 'verification')))) {
        return { status: 409, message: 'Esta rotación ya se verificó en Client365: no se puede borrar' };
    }

    return null;
}
