import { finalCheck, operationalSeconds } from '../shiftVerification/shiftVerification.lib.js';

export { TOUCH_RANKS } from './rotation.schema.js';


/*  EL PRIMER TOQUE DE CADA ROTACIÓN (pedido del usuario, 2026-12-06)
 *
 *  «Al ser el primer toque de la rotación se debe señalar como el primero, y los demás como los otros toques», «un
 *  primer toque por cada rotación», y que «en la creación y en la verificación se reafirme». Lo decide el servidor y
 *  queda en cada toque (Touch.rank, en rotation.model.js):
 *
 *      'first'   el primer toque de la rotación: uno solo, si tiene toques
 *      'other'   los demás
 *      null      la verificación dice que no está en el video: no cuenta (o un toque de antes de existir el campo)
 *
 *  El primero es el MÁS TEMPRANO de los que están, por su hora (hourTouch) en el orden del día operativo: la jornada
 *  abre a las 08:00, así que un toque a las 00:30 es de la misma noche y va después. Por eso, en una rotación diurna
 *  con toques nocturnos, el primero es siempre el diurno —es el que se dio antes— y los nocturnos son otros toques,
 *  también los que se recuperen después en la verificación nocturna (pedido del usuario: «el primero que se dio en el
 *  diurno siempre va a ser el primero»). Así reportes365, en el documento nocturno, cuenta los toques nocturnos de una
 *  rotación diurna como otros, sin sumar un primero que no es (cada toque lleva además su turno: Touch.shift).
 *
 *  «Los que están» = los que la verificación no ha dicho que NO están en el video: cuenta lo último que se dijo (la
 *  verificación 2 si dijo algo; si no, la 1). Si la que se quita es el primero, el siguiente pasa a serlo. Si la
 *  rotación entera no está, ninguno cuenta. Los toques sin hora van detrás (por su clic, createdAt, y si no por su
 *  orden): si hay toques, siempre hay un primero.
 *
 *  Se vuelve a decidir con cada cambio de la rotación —al crearla, al subirla Mesas, en las correcciones de Registros
 *  y de la verificación— y con cada marca de la verificación (decideTouchRanks y refreshTouchRanks, en
 *  touchRank.service.js). Mesas no lo manda: si lo mandara, syncValidate lo quita.
 */

// idOf = «el _id de un toque, o de lo que lo señala», en texto
const idOf = item => String(item?._id ?? item);


// goneTouchesOf = «los toques que la verificación dice que no están en el video»: un Set con sus _id.
// Recibe la entrada de la rotación en sus verificaciones (mergedEntryOf, en rotation.lib.js: la marca de la rotación es
// la de su turno, y los toques los de las dos) y los toques de la rotación. Sin entrada, ninguno.
export function goneTouchesOf(entry, touches = []) {
    if (!entry) return new Set();
    if (finalCheck(entry)?.status === 'notFound') return new Set(touches.map(idOf));
    return new Set((entry.touches ?? []).filter(item => finalCheck(item)?.status === 'notFound').map(item => idOf(item.touch)));
}


// orderKey = «dónde va un toque al buscar el primero»: su hora en el día operativo, su clic y su sitio en la lista. Lo
// que falta va al final
const orderKey = (touch, index) => [
    operationalSeconds(touch?.hourTouch) ?? Infinity,
    touch?.createdAt ? new Date(touch.createdAt).getTime() : Infinity,
    index,
];

// compareKeys = «cuál va antes», comparando las claves de orderKey una a una
const compareKeys = (one, other) => {
    for (let position = 0; position < one.length; position += 1) {
        if (one[position] < other[position]) return -1;
        if (one[position] > other[position]) return 1;
    }
    return 0;
};


// ranksOf = «qué es cada toque de una rotación»: un Map de su _id a 'first' | 'other' | null. Recibe sus toques y los
// que no están (goneTouchesOf).
export function ranksOf(touches = [], gone = new Set()) {
    const standing = touches
        .map((touch, index) => ({ touch, key: orderKey(touch, index) }))
        .filter(({ touch }) => !gone.has(idOf(touch)));
    const first = standing.sort((one, other) => compareKeys(one.key, other.key))[0]?.touch ?? null;
    return new Map(touches.map(touch => [idOf(touch), gone.has(idOf(touch)) ? null : (touch === first ? 'first' : 'other')]));
}


// stampRanks = «poner en cada toque de la rotación lo que es» (un documento de Mongoose o un objeto plano). Cambia la
// rotación que recibe y devuelve los toques que cambiaron, [{ _id, rank }] ([] si ya estaban bien).
export function stampRanks(rotation, gone = new Set()) {
    const ranks = ranksOf(rotation?.touch ?? [], gone);
    const changed = [];
    for (const touch of rotation?.touch ?? []) {
        const rank = ranks.get(idOf(touch)) ?? null;
        if ((touch.rank ?? null) === rank) continue;
        touch.rank = rank;
        changed.push({ _id: touch._id, rank });
    }
    return changed;
}
