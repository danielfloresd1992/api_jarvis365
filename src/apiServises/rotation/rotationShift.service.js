import SchedulesModel from '../schedules/schedule.model.js';
import { IsDaylightSavingTimeBoolean } from '../time/time.model.js';
import { stampShifts } from './rotationShift.lib.js';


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
    const [schedule, time] = await Promise.all([
        SchedulesModel.findOne({ idLocal: String(rotation.establishment) }).select('usesUsTimezone shiftChange shiftChangeWinter').lean(),
        IsDaylightSavingTimeBoolean.findOne().select('usWinterActive').lean(),
    ]);
    const stamped = stampShifts(rotation, { schedule, winterActive: time?.usWinterActive });
    return stamped.rotation || stamped.overruled > 0;
}
