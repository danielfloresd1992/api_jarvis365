import SchedulesModel from '../schedules/schedule.model.js';
import { IsDaylightSavingTimeBoolean } from '../time/time.model.js';
import { localShiftChangeOf, shiftAtTime, stampShifts } from './rotationShift.lib.js';


/*  decideShifts = «poner en una rotación, y en cada uno de sus toques, el turno que decide el servidor»
 *  (pedido del usuario, 2026-12-05)
 *
 *  Trae lo que la regla necesita —el horario del local (sus cambios de turno, normal y de invierno) y el interruptor
 *  del invierno de USA— y la aplica con stampShifts (rotationShift.lib.js, donde está explicada). No guarda: lo hace
 *  quien llama, que es todo lo que cambia una rotación o sus toques —Mesas (setRotation, syncRotation), las
 *  correcciones y los toques de Registros (rotation.controller.js), y los de la verificación de turno
 *  (shiftVerification.controller.js)—.
 *
 *  Devuelve true si Mesas pensaba otra cosa —el turno de la rotación, o el de alguno de sus toques que trajera uno—:
 *  entonces tiene que recibir la del servidor (`held`), como con el de la rotación. Mesas lo calcula igual, así que
 *  solo pasa cuando el horario de invierno del local no es el normal más una hora.
 */
export async function decideShifts(rotation) {
    const { schedule, winterActive } = await shiftRuleOf(rotation.establishment);
    const stamped = stampShifts(rotation, { schedule, winterActive });
    return stamped.rotation || stamped.overruled > 0;
}


// shiftRuleOf = «lo que la regla del turno necesita de un local»: su horario (cambios de turno, normal y de invierno)
// y si el invierno de USA está en vigor
async function shiftRuleOf(establishment) {
    const [schedule, time] = await Promise.all([
        SchedulesModel.findOne({ idLocal: String(establishment?._id ?? establishment) }).select('usesUsTimezone shiftChange shiftChangeWinter').lean(),
        IsDaylightSavingTimeBoolean.findOne().select('usWinterActive').lean(),
    ]);
    return { schedule, winterActive: Boolean(time?.usWinterActive) };
}


/*  shiftClockOf = «el reloj de turnos de un local un día operativo»: una función (hora) → 'day' | 'night' | null que
 *  dice de qué turno es cualquier hora de ese día, con la misma regla que decideShifts. Para la efectividad de la
 *  verificación, que necesita saber si la Desocupa o la Limpieza de una rotación cayeron en el otro turno.
 */
export async function shiftClockOf(establishment, operationalDate) {
    return (await shiftContextOf(establishment, operationalDate)).shiftOf;
}


/*  shiftContextOf = «el reloj de turnos de un local un día operativo y su cambio de turno»: { shiftOf, change }.
 *  shiftOf, como shiftClockOf; change, la hora del LOCAL a la que empieza el nocturno ('HH:MM', o null sin horario:
 *  localShiftChangeOf). Para la verificación de turno, que enseña desde qué hora es de la noche (pedido del usuario,
 *  2026-12-06: «se puede hacer uso del horario para poder tener más clara esta información»).
 */
export async function shiftContextOf(establishment, operationalDate) {
    const { schedule, winterActive } = await shiftRuleOf(establishment);
    return {
        shiftOf: (time) => shiftAtTime({ time, operationalDate, schedule, winterActive }),
        change: localShiftChangeOf({ operationalDate, schedule, winterActive }),
    };
}
