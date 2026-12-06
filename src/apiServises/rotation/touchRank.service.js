import RotationModel from './rotation.model.js';
import ShiftVerificationModel from '../shiftVerification/shiftVerification.model.js';
import { mergedEntryOf } from './rotation.lib.js';
import { decideShifts } from './rotationShift.service.js';
import { goneTouchesOf, stampRanks } from './touchRank.lib.js';


/*  EL PRIMER TOQUE DE CADA ROTACIÓN, con lo que dice la verificación (la regla: touchRank.lib.js)
 *
 *  decideTouchRanks lo pone en una rotación que alguien va a guardar —Mesas (setRotation, syncRotation), las
 *  correcciones y los toques de Registros (rotation.controller.js), y los de la verificación de turno
 *  (shiftVerification.controller.js)—, junto al turno (decideShifts). No guarda.
 *
 *  refreshTouchRanks lo vuelve a decidir cuando lo que cambia es una MARCA de la verificación (la rotación no se toca):
 *  guarda solo lo que cambió, toque a toque por su _id, para no chocar con una subida de Mesas que llegue a la vez.
 */


// verificationsOf = «las verificaciones de turno que tienen esta rotación»: una que pasa a la noche está en las dos
export const verificationsOf = rotationId => ShiftVerificationModel.find({ 'rotations.rotation': rotationId }).select('rotations').lean();


// decideTouchRanks = «poner en cada toque si es el primero o es otro», con lo que dicen sus verificaciones (las que se
// le pasen, si quien llama ya las trajo). Una rotación nueva no está en ninguna. Devuelve los toques que cambiaron.
export async function decideTouchRanks(rotation, verifications = null) {
    const found = verifications ?? (rotation.isNew ? [] : await verificationsOf(rotation._id));
    const gone = goneTouchesOf(mergedEntryOf(found, rotation._id), rotation.touch ?? []);
    return stampRanks(rotation, gone);
}


// decideServerFields = «lo que decide el servidor de una rotación que se va a guardar»: el turno de ella y de sus toques
// (decideShifts, en rotationShift.service.js) y si cada toque es el primero o es otro (decideTouchRanks). Lo llama todo
// lo que cambia una rotación o sus toques. Devuelve lo de decideShifts: true si Mesas pensaba otro turno (entonces
// tiene que recibir la del servidor, `held`).
export async function decideServerFields(rotation, verifications = null) {
    const shiftDecided = await decideShifts(rotation);
    await decideTouchRanks(rotation, verifications);
    return shiftDecided;
}


// refreshTouchRanks = «volver a decidirlo después de una marca de la verificación». Devuelve la rotación (documento de
// Mongoose, sin guardar nada más) si algún toque cambió, para avisar en vivo; null si no cambió nada o no existe.
export async function refreshTouchRanks(rotationId) {
    const rotation = await RotationModel.findById(rotationId);
    if (!rotation) return null;
    const changed = await decideTouchRanks(rotation);
    if (changed.length === 0) return null;

    //  $[toqueN] = «el toque con ese _id», esté donde esté en la lista
    const set = {};
    const arrayFilters = [];
    changed.forEach(({ _id, rank }, index) => {
        set[`touch.$[toque${index}].rank`] = rank;
        arrayFilters.push({ [`toque${index}._id`]: _id });
    });
    await RotationModel.updateOne({ _id: rotation._id }, { $set: set }, { arrayFilters });
    return rotation;
}
