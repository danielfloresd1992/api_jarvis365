import express from 'express';
import controller from './shiftVerification.controller.js';
import { asyncHandler } from '../../middleware/asyncHandler.js';
import { extendSession, validateSession } from '../../middleware/validateSessionAndUser.js';
import nameApi from '../../libs/name_api.js';
import { uploadVerificationPhoto, VERIFICATION_PHOTO_MAX_MB } from '../../util/multer.js';
const routerShiftVerification = express.Router();



// ══════════════════════════════════════════════════════════════════════
// LA VERIFICACIÓN DE UN TURNO — las rotaciones de Mesas comparadas con el video
// ══════════════════════════════════════════════════════════════════════
//
// Una por local, día operativo (08:00 a 07:00 en America/Caracas) y turno ('day' | 'night'). Lleva todas las
// rotaciones de mesa del turno y, en cada una y en cada uno de sus toques, lo que dijeron las DOS verificaciones:
// 'confirmed' (está en el video) o 'notFound' (no está). Lo que el operador no anotó se recupera. El modelo y las
// cuentas están en shiftVerification.model.js y shiftVerification.lib.js.
//
//   GET  /shift-verification?day=AAAA-MM-DD[&establishment=<id>]
//        Cómo va cada local ese día: { day, establishments: [{ establishment, shifts: [{ shift, rotations,
//        verification }] }] }. `rotations` son las de mesa de ese turno, guardadas o todavía abiertas en Mesas
//        (las abiertas también se verifican); `verification`, null si nadie la abrió, o { _id, operator, first,
//        second, totals } con { checked, total, closedAt, verifiedBy } en cada verificación.
//
//   GET  /shift-verification/id=<_id>
//        La verificación entera, sin guardarla y al día con las rotaciones de ahora: para quien mira mientras otra
//        persona la trabaja, y para el panel cuando Mesas cambia una rotación.
//
//   GET  /shift-verification/marks?establishment=<id>&day=AAAA-MM-DD
//        Para Mesas de Jarvis-express365: quién verificó cada rotación y cada toque de ese local ese día, con su
//        foto y con el clientId de Mesas. { establishment, day, verifications: [{ verification, shift, rotations:
//        [{ rotation, clientId, first, second, touches: [...] }] }] }. Lo que cambia llega por el socket
//        'verification-marks:<_id del local>', una verificación entera cada vez.
//
//   POST /shift-verification            body: { establishment, day, shift }
//        Abre la verificación: la crea (201) o la pone al día con lo guardado después (200). Responde la
//        verificación entera, con cada rotación poblada (sus horas, su mesa y sus toques) y `summary`: cómo va
//        cada verificación y el resultado de ahora.
//
//   PUT  /shift-verification/id=<_id>/check     body: { pass: 1|2, rotation, touch?, status, note? }
//        Marca una rotación —o, con `touch`, uno de sus toques— en esa verificación: 'confirmed', 'notFound',
//        o null para quitar la marca. Devolver en la 2 un toque que la 1 dio por «no está» va en multipart con
//        `photo`, la captura del video que lo muestra: obligatoria (400 sin ella), como la de un toque recuperado.
//        Se guarda en la marca (second.photo).
//
//   POST /shift-verification/id=<_id>/rotation  body: { pass, tableNumber, hourOccupies, hourFirstAttention?,
//                                                       breakUp?, tableCleaning? }
//        Recupera una rotación del video: se crea guardada (recovered: true) y entra en la verificación.
//
//   POST /shift-verification/id=<_id>/rotation=<_id>/touch    multipart: { pass, ref?, name, hourTouch, hourTouchFinish?,
//                                                                          photo }
//        Recupera un toque del video en esa rotación. `photo` es la foto de la verificación, la captura del video que
//        lo muestra: obligatoria (400 sin ella), una imagen PNG, JPG o WEBP de hasta 10 MB. Se guarda en el toque.
//
//   PUT  /shift-verification/id=<_id>/rotation=<_id>                    body: { pass, tableNumber }
//   PUT  /shift-verification/id=<_id>/rotation=<_id>/touch=<_id>        body: { pass, ref, name }
//   PUT  /shift-verification/id=<_id>/rotation=<_id>/touch=<_id>/time   body: { pass, hourTouch, hourTouchFinish? }
//   PUT  /shift-verification/id=<_id>/rotation=<_id>/time                body: { pass, field, value }
//        Las correcciones del verificador (pedido del usuario): el número de mesa de una rotación, el gerente de un
//        toque y sus horas, y la hora de Ocupa, Desocupa o Limpieza (field: hourOccupies | breakUp | tableCleaning;
//        en orden entre ellas, y una Ocupa que se lleve la rotación al otro turno es 409). Se guardan en la rotación
//        de verdad (con su línea en `changes`, y el aviso a Registros y, si sigue abierta, a Mesas) y dejan su línea
//        en el historial, con el antes y el después: correctTable, correctManager, correctTouchTime,
//        correctOccupies, correctBreakUp, correctCleaning.
//
//   PUT  /shift-verification/id=<_id>/close     body: { pass }
//        Cierra esa verificación: tiene que estar todo marcado. Quien la cierra queda como su verificador.
//
//   POST   /shift-verification/id=<_id>/comment                   body: { pass, rotation?, text }
//   PUT    /shift-verification/id=<_id>/comment=<_id>             body: { text }
//   DELETE /shift-verification/id=<_id>/comment=<_id>
//        Los comentarios de cada verificación: dejar uno en la 1 o en la 2 (con `rotation`, apunta a esa rotación),
//        cambiar su texto o borrarlo. Editar y borrar, solo su autor (403). Comentar no pide tener la verificación
//        tomada y se puede con ella cerrada.
//
// Todos menos el primer GET responden con la verificación entera, que lleva su historial (quién hizo qué), sus
// comentarios y, desde el primer cierre, sus demoras. 409 cuando la verificación está cerrada, cuando se intenta la
// 2 con la 1 abierta, o cuando se cierra con algo sin marcar. Para marcar, recuperar o cerrar hay que TENER la
// verificación (POST /verification-session): si no, 423 con quién la tiene. Quien verifica sale de la sesión.



routerShiftVerification.get(`${nameApi}/shift-verification`, extendSession, validateSession, asyncHandler(controller.getSummary));

routerShiftVerification.get(`${nameApi}/shift-verification/id=:id`, extendSession, validateSession, asyncHandler(controller.getVerification));

routerShiftVerification.get(`${nameApi}/shift-verification/marks`, extendSession, validateSession, asyncHandler(controller.getMarks));

routerShiftVerification.post(`${nameApi}/shift-verification`, extendSession, validateSession, asyncHandler(controller.openVerification));

// photoUpload = «la foto de la verificación, que llega en multipart (campo `photo`)». Lo que multer rechace —no es una
// imagen, pesa demasiado, viene más de una— sale 400 con su motivo, como cualquier error de entrada, y no como un error
// del servidor. Que falte lo responde el controlador (recoverTouch, y check cuando la marca la pide). Una petición en
// JSON pasa sin tocarla: multer solo lee el multipart.
const photoUpload = (req, res, next) => uploadVerificationPhoto.single('photo')(req, res, (error) => {
    if (!error) return next();
    const message = error.code === 'LIMIT_FILE_SIZE'
        ? `La foto de la verificación pesa más de ${VERIFICATION_PHOTO_MAX_MB} MB`
        : error.name === 'MulterError' ? 'Va una sola foto, en el campo «photo»' : error.message;
    return res.status(400).json({ status: 400, error: 'Bad request', message });
});

routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/check`, extendSession, validateSession, photoUpload, asyncHandler(controller.check));

routerShiftVerification.post(`${nameApi}/shift-verification/id=:id/rotation`, extendSession, validateSession, asyncHandler(controller.recoverRotation));

routerShiftVerification.post(`${nameApi}/shift-verification/id=:id/rotation=:rotationId/touch`, extendSession, validateSession, photoUpload, asyncHandler(controller.recoverTouch));

// Las correcciones del verificador: el número de mesa de una rotación, el gerente de un toque y sus horas (pedido del usuario)
routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/rotation=:rotationId`, extendSession, validateSession, asyncHandler(controller.correctTable));
routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/rotation=:rotationId/touch=:touchId`, extendSession, validateSession, asyncHandler(controller.correctManager));
routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/rotation=:rotationId/touch=:touchId/time`, extendSession, validateSession, asyncHandler(controller.correctTouchTime));
// … y las horas de Ocupa, Desocupa y Limpieza de una rotación (pedido del usuario, 2026-12-05)
routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/rotation=:rotationId/time`, extendSession, validateSession, asyncHandler(controller.correctMomentTime));

routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/close`, extendSession, validateSession, asyncHandler(controller.closeVerification));

routerShiftVerification.post(`${nameApi}/shift-verification/id=:id/comment`, extendSession, validateSession, asyncHandler(controller.addComment));

routerShiftVerification.put(`${nameApi}/shift-verification/id=:id/comment=:commentId`, extendSession, validateSession, asyncHandler(controller.editComment));

routerShiftVerification.delete(`${nameApi}/shift-verification/id=:id/comment=:commentId`, extendSession, validateSession, asyncHandler(controller.deleteComment));



export { routerShiftVerification };
