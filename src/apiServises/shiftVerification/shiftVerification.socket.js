import { io } from '../../services/socket/io.js';
import { verificationMarksEvent } from './shiftVerification.lib.js';



// ══════════════════════════════════════════════════════════════════════
// LAS MARCAS DE LA VERIFICACIÓN, EN VIVO PARA MESAS
// ══════════════════════════════════════════════════════════════════════
// Cada vez que una verificación marca una rotación o un toque (o recupera uno del video), Mesas de Jarvis-express365
// lo ve al momento: la foto de quien lo verificó, en la rotación y en el toque (pedido del usuario, 2026-11-28).
//
//     'verification-marks:<_id del local>'   las marcas de esa verificación entera (marksOf, en shiftVerification.lib.js)
//
// Va a todos (io.emit), como el resto de avisos de esta API, y cada Mesas escucha solo el de su local.

// emitVerificationMarks = «mandar a Mesas las marcas de una verificación» (lo de marksOf). Nunca lanza: un aviso que
// falla no deshace la marca.
export function emitVerificationMarks(payload) {
    try {
        io.emit(verificationMarksEvent(payload.establishment), payload);
    }
    catch (error) {
        console.log('[shiftVerification] No se pudieron avisar las marcas:', error?.message ?? error);
    }
}
