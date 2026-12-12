import ShiftVerificationModel from '../shiftVerification/shiftVerification.model.js';
import { shiftContextOf } from './rotationShift.service.js';
import { closedShiftsOf, NO_LOCK_STATE } from './shiftLock.lib.js';


/*  lockStateOf = «los turnos cerrados de un local un día operativo, y su reloj de turnos» (la regla: shiftLock.lib.js)
 *
 *  Los turnos con la verificación 1 cerrada (pedido del usuario, 2026-12-09), con quién la cerró, y el reloj de turnos
 *  del local ese día (shiftContextOf) para saber de qué turno es cada hora. Sin ningún turno cerrado no se lee el
 *  horario: es lo de casi siempre, y así no cuesta nada. Lo llama todo lo que el operador cambia de una rotación
 *  (rotation.controller.js).
 */
export async function lockStateOf(establishment, operationalDate) {
    if (!establishment || !operationalDate) return NO_LOCK_STATE;

    const verifications = await ShiftVerificationModel.find({
        establishment: establishment?._id ?? establishment,
        operationalDate,
        firstClosedAt: { $ne: null },
    })
        .select('shift firstClosedAt firstVerifier')
        .populate({ path: 'firstVerifier', select: 'name surName' })
        .lean();

    const closed = closedShiftsOf(verifications);
    if (closed.size === 0) return NO_LOCK_STATE;

    const { shiftOf } = await shiftContextOf(establishment?._id ?? establishment, operationalDate);
    return { closed, shiftOf };
}
