import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import nameApi from '../../libs/name_api.js';
import ShiftVerificationModel from './shiftVerification.model.js';
import RotationModel from '../rotation/rotation.model.js';
import LocalModel from '../local/local.model.js';
import VerificationSessionModel from '../verificationSession/verificationSession.model.js';
import UserModel from '../user/user.model.js';
import { dayToDate } from '../rotation/rotation.schema.js';
import { addTouchTo, applyEdit, correctTouchManager, correctTouchTime, stampServerChange } from '../rotation/rotation.lib.js';
import { decideShifts, shiftContextOf } from '../rotation/rotationShift.service.js';
import { decideServerFields, refreshTouchRanks } from '../rotation/touchRank.service.js';
import { emitRotation, notifyOpen } from '../rotation/rotation.socket.js';
import { guardDecision, PEOPLE as SESSION_PEOPLE } from '../verificationSession/verificationSession.lib.js';
import { emitSession, emitVerificationSync } from '../verificationSession/verificationSession.socket.js';
import { emitVerificationMarks } from './shiftVerification.socket.js';
import {
    summaryQueryValidate, marksQueryValidate, openValidate, verificationIdValidate, rotationIdValidate,
    checkValidate, recoveredRotationValidate, recoveredTouchValidate, closeValidate,
    commentValidate, commentEditValidate, commentIdValidate,
    touchIdValidate, tableCorrectionValidate, managerCorrectionValidate, touchTimeCorrectionValidate,
    momentTimeCorrectionValidate, momentOrderProblem, MOMENT_ACTIONS, MOMENT_NAMES,
} from './shiftVerification.schema.js';
import {
    majorityCreator, syncEntries, setEntries, operatorRotations, findEntry, passKey, checkOf,
    passProblem, closeProblem, totalsOf, withSummary, summarizeDay, operationalInstant, dayKeyOf, PEOPLE,
    historyEntry, limitsOf, delaysOf, commentProblem, commentOf, commentOwnerProblem, checkersOf, marksOf,
    effectivenessOf, firstPassEffectivenessOf, scopeOf, carriedProblem, mergeCarriedMarks,
    PHOTO_REQUIRED_MESSAGE, touchPhotoOf, RESTORE_PHOTO_MESSAGE, restorePhotoNeeded, restorePhotoOf,
} from './shiftVerification.lib.js';



// Los métodos no atrapan errores: las rutas los envuelven en asyncHandler, que
// traduce lo que falle (yup → 400, índice único → 409, Mongo caído → 503).

const controller = {};

// OPTIONS = «cómo se valida»: todos los errores juntos, y fuera lo que no esté en el esquema
const OPTIONS = { abortEarly: false, stripUnknown: true };

// ROTATION_FIELDS = «lo que se lee de una rotación para saber si es del turno, si pasa al siguiente (sus toques con su
// turno, su Desocupa y su Limpieza) y quién la creó»
const ROTATION_FIELDS = '_id establishment createdBy date shift hourOccupies breakUp tableCleaning takeOut tableNumber touch._id touch.shift touch.hourTouch';


// unauthorized = «la respuesta sin sesión»
const unauthorized = (res, what) => res.status(401).json({ status: 401, error: 'Unauthorized', message: `Para ${what} hay que iniciar sesión` });

// notFound / conflict = «las respuestas de lo que no está y de lo que no se puede ahora»
const notFound = (res, message) => res.status(404).json({ status: 404, error: 'Not found', message });
const conflict = (res, message) => res.status(409).json({ status: 409, error: 'Conflict', message });

// respond = «la verificación entera, como la devuelve la API»: poblada (PEOPLE) y con su resumen (withSummary), que
// lleva la efectividad del operador de ahora mismo (la guardada en `effectiveness` es la del último cierre) y, cerrada
// la 1, la de la verificación 1 según lo que lleva hecho la 2 (firstPassEffectiveness; null antes)
// Lleva también `shiftChange`: a qué hora del local empieza el nocturno ese día, según su horario (o null), para que el
// panel diga desde cuándo es de la noche (pedido del usuario, 2026-12-06).
const respond = async (res, status, verification) => {
    await verification.populate(PEOPLE);
    const shown = verification.toObject();
    const { shiftOf, change } = await shiftContextOf(shown.establishment, shown.operationalDate);
    const scored = { entries: shown.rotations, history: shown.history, shift: shown.shift, shiftOf };
    const effectiveness = effectivenessOf(scored);
    const firstPassEffectiveness = shown.firstClosedAt ? firstPassEffectivenessOf(scored) : null;
    return res.status(status).json(withSummary(shown, { effectiveness, firstPassEffectiveness, shiftChange: change }));
};

// shiftRotations = «las rotaciones de mesa de un local, un día operativo y un turno»: las guardadas y TAMBIÉN las que
// siguen abiertas en Mesas (pedido del usuario, 2026-11-28: «que las rotaciones que están en vivo también entren en la
// verificación»). Cada una con cómo entra (`scope`, scopeOf): las del turno ('own') y, en la nocturna, las diurnas que
// siguen en la noche ('carried': pedido del usuario, 2026-12-06). `shiftOf`, el reloj de turnos del local ese día.
const shiftRotations = async (establishment, operationalDate, shift, shiftOf) => {
    const rotations = await RotationModel.find({ establishment, operationalDate }).select(ROTATION_FIELDS).lean();
    return rotations
        .map(rotation => ({ ...rotation, scope: scopeOf(rotation, shift, shiftOf) }))
        .filter(rotation => rotation.scope);
};

// refreshEntries = «poner la verificación al día con sus rotaciones de ahora» (syncEntries), sin guardarla: entran las
// que acaban de nacer en Mesas y sus toques nuevos, salen las que se quitaron, y lo ya marcado se queda. Una con las
// dos verificaciones cerradas ya no cambia. Se llama antes de enseñarla y antes de escribir en ella: con las
// rotaciones en vivo, la verificación cambia mientras se verifica. Con setEntries: lo que se marque después dentro de
// un toque también llega a la base.
// Cada rotación trae solo los toques de este turno, y las heredadas entran marcadas (syncEntries). Devuelve el reloj de
// turnos del local ese día ({ shiftOf, change }: shiftContextOf), que necesitan las reglas de lo heredado.
const refreshEntries = async (verification) => {
    const context = await shiftContextOf(verification.establishment, verification.operationalDate);
    if (verification.secondClosedAt) return context;
    const { shift } = verification;
    const rotations = await shiftRotations(verification.establishment, verification.operationalDate, shift, context.shiftOf);
    const { entries } = syncEntries(verification.rotations.map(entry => (entry.toObject ? entry.toObject() : entry)), rotations, { shift, shiftOf: context.shiftOf });
    setEntries(verification, entries);
    verification.operator = majorityCreator(operatorRotations(entries, rotations)) ?? verification.operator;
    return context;
};

// carriedRefusal = «responder 409 si esa verificación no puede cambiar eso de esa rotación» (carriedProblem: lo
// heredado del turno anterior, o lo que cae en el otro turno), con el porqué. null si puede.
const carriedRefusal = (res, { verification, rotationId, rotation = null, context, change }) => {
    const found = findEntry(verification.rotations, rotationId);
    const problem = carriedProblem({ entry: found?.entry, rotation, shift: verification.shift, shiftOf: context.shiftOf, change });
    return problem ? conflict(res, problem) : null;
};

// loadVerification = «la verificación de la ruta», o null
const loadVerification = async (req) => ShiftVerificationModel.findById(await verificationIdValidate.validate(req.params.id));

// marksPayload = «las marcas de una verificación, para Mesas» (marksOf), con lo que hay que leer de la base: el
// clientId de sus rotaciones y de sus toques, y el nombre y la foto de quien marcó. Sola puede traer una rotación
// heredada que Mesas también recibe de la de su turno: se manda siempre por marksPayloads.
const marksPayload = async (verification) => {
    const entries = verification.rotations ?? [];
    const [rotations, people] = await Promise.all([
        RotationModel.find({ _id: { $in: entries.map(entry => entry.rotation?._id ?? entry.rotation) } }).select('clientId touch._id touch.clientId').lean(),
        UserModel.find({ _id: { $in: checkersOf(entries) } }).select('name surName img').lean(),
    ]);
    return marksOf(verification, rotations, people);
};

// marksPayloads = «las marcas de varias verificaciones, para Mesas», con cada rotación una sola vez: los toques de una
// heredada van en la entrada de la verificación de su turno (mergeCarriedMarks)
const marksPayloads = async (verifications) => mergeCarriedMarks(await Promise.all(verifications.map(marksPayload)));

// announceMarks = «avisar a Mesas de las marcas de esta verificación» ('verification-marks:<local>'), con las de la
// otra del mismo día: una rotación que pasa a la noche está en las dos, y lo que cambia en una mueve lo que Mesas
// tiene que leer de la otra. Sin esperarla: el aviso es un extra, y si falla la marca ya está guardada.
const announceMarks = (verification) => {
    ShiftVerificationModel.find({ establishment: verification.establishment, operationalDate: verification.operationalDate, _id: { $ne: verification._id } })
        .select('establishment operationalDate shift rotations').lean()
        .then(siblings => marksPayloads([verification, ...siblings]))
        .then(payloads => payloads.forEach(emitVerificationMarks))
        .catch(error => console.log('[shiftVerification] No se pudieron preparar las marcas:', error?.message ?? error));
};


// lockedOut = «responder 423 si quien escribe no tiene esa verificación» (la 1 o la 2): la tiene que haber tomado al
// abrir el panel (POST /verification-session). Con quién la tiene, para decirlo. null si puede escribir.
const lockedOut = async (res, verification, pass, userId) => {
    const held = await VerificationSessionModel.findOne({ verification: verification._id, pass, status: 'active' }).populate(SESSION_PEOPLE).lean();
    const decision = guardDecision(held, userId);
    if (!decision) return null;
    return res.status(423).json({ status: 423, error: 'Locked', code: decision.code, message: decision.message, session: held ?? null });
};

// tableNote = «la mesa de una rotación, para el historial»: 'Mesa 12 a las 13:05:00'
const tableNote = (rotation) => (rotation ? `Mesa ${rotation.tableNumber}${rotation.hourOccupies ? ` a las ${rotation.hourOccupies}` : ''}` : '');



// SUMMARY_VERIFIERS = «quién cerró cada verificación», con su nombre y su foto: la lista de /verifications los enseña
// bajo «Verificada» (pedido del usuario)
const SUMMARY_VERIFIERS = [
    { path: 'firstVerifier', select: 'name surName img' },
    { path: 'secondVerifier', select: 'name surName img' },
];

// GET /shift-verification?day=AAAA-MM-DD[&establishment=<id>]
// Cómo va la verificación de cada local ese día, turno por turno: cuántas rotaciones de mesa tiene cada turno y
// cómo van sus dos verificaciones (null si nadie la abrió), con quién cerró cada una (`verifiedBy`: nombre,
// apellido y foto). Es lo que pinta la lista de /verifications.
controller.getSummary = async (req, res) => {

    const { day, establishment } = await summaryQueryValidate.validate(req.query, OPTIONS);
    const operationalDate = dayToDate(day);
    const byLocal = establishment ? { establishment } : {};

    //  Las abiertas en Mesas también cuentan: también se verifican (shiftRotations)
    const [rotations, verifications] = await Promise.all([
        RotationModel.find({ ...byLocal, operationalDate }).select('establishment shift hourOccupies date takeOut tableNumber').lean(),
        ShiftVerificationModel.find({ ...byLocal, operationalDate }).select('-history -delays -comments').populate(SUMMARY_VERIFIERS).lean(),
    ]);

    //  Quién marcó en cada verificación, con su nombre y su foto: la lista enseña cuánto verificó cada uno
    const people = await UserModel.find({ _id: { $in: checkersOf(verifications.flatMap(verification => verification.rotations ?? [])) } })
        .select('name surName img').lean();

    return res.status(200).json({ day, establishments: summarizeDay(rotations, verifications, people) });
};



// GET /shift-verification/id=:id — la verificación entera, sin guardarla: la pide quien la está mirando mientras
// otra persona la trabaja, cada vez que llega su aviso en vivo ('verification-sync:<_id>'), y el panel de quien
// verifica cuando Mesas cambia una rotación ('rotation-sync:<local>'). Sale al día con las rotaciones de ahora
// (refreshEntries): las que acaban de nacer en Mesas ya se ven, aunque no se guarden hasta que se marque algo.
controller.getVerification = async (req, res) => {

    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');
    await refreshEntries(verification);
    return respond(res, 200, verification);
};



// GET /shift-verification/marks?establishment=<id>&day=AAAA-MM-DD — las marcas de un local un día, para Mesas
// Quién verificó cada rotación y cada toque, con su foto, de las verificaciones de ese día (las de los dos turnos):
// { establishment, day, verifications: [marksOf…] }. Mesas lo pide al abrirse y al volver la conexión; luego le
// llegan por el socket ('verification-marks:<local>').
// Van también las de CUALQUIER OTRO DÍA que tengan alguna rotación que siga ABIERTA en Mesas (pedido del usuario,
// 2026-12-01): una que se verificó ayer y luego se «trajo a hoy» sigue verificada —no se puede quitar de Mesas—, y
// sin sus marcas Mesas no lo sabía: dejaba borrarla, la API lo negaba y volvía a aparecer. Con ellas sale con su
// candado, y el disquete la guarda aunque le falte Ocupa.
controller.getMarks = async (req, res) => {

    const { establishment, day } = await marksQueryValidate.validate(req.query, OPTIONS);
    const openIds = await RotationModel.find({ establishment, status: 'open' }).distinct('_id');
    const verifications = await ShiftVerificationModel.find({
        establishment,
        $or: [{ operationalDate: dayToDate(day) }, { 'rotations.rotation': { $in: openIds } }],
    })
        .select('establishment operationalDate shift rotations').lean();

    return res.status(200).json({ establishment, day, verifications: await marksPayloads(verifications) });
};



// POST /shift-verification — abre la verificación de un local, un día y un turno
// La crea la primera vez y, las siguientes, la pone al día: entran las rotaciones que se guardaron después (y sus
// toques), y lo ya marcado se queda. Una con las dos verificaciones cerradas ya no cambia. El operador es quien
// creó la mayoría de las rotaciones que anotó. Responde con la verificación entera. Abrirla NO la toma: eso es
// POST /verification-session.
controller.openVerification = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'verificar');

    const { establishment, day, shift } = await openValidate.validate(req.body, OPTIONS);

    const local = await LocalModel.findById(establishment).select('_id').lean();
    if (!local) return notFound(res, 'No existe ese establecimiento');

    const operationalDate = dayToDate(day);

    //  Dos que la abren a la vez chocan en el índice único: el segundo vuelve a leer la que creó el primero
    for (let attempt = 0; attempt < 2; attempt++) {
        const verification = await ShiftVerificationModel.findOne({ establishment, operationalDate, shift })
            ?? new ShiftVerificationModel({ establishment, operationalDate, shift });

        await refreshEntries(verification);

        // created = «es la primera vez que se abre»: después de guardar, isNew ya no lo dice
        const created = verification.isNew;
        try {
            await verification.save();
            return await respond(res, created ? 201 : 200, verification);
        }
        catch (error) {
            if (error?.code !== 11000 || attempt > 0) throw error;
        }
    }
    return conflict(res, 'No se pudo abrir la verificación: inténtalo otra vez');
};



// PUT /shift-verification/id=:id/check — marca una rotación, o uno de sus toques, en una de las dos verificaciones
// Body: { pass, rotation, touch?, status: 'confirmed' | 'notFound' | null, note? }. null quita la marca. 409 si esa
// verificación está cerrada, o si es la 2 y la 1 sigue abierta; 423 si la tiene otra persona. Queda en el historial.
// Devolver en la 2 un toque que la 1 dio por «no está» pide la captura del video (pedido del usuario, 2026-12-06): va
// en multipart con `photo`, y sin ella es 400 (restorePhotoNeeded). Se guarda en la marca. Lo demás va en JSON, como
// siempre; una foto que llegue sin hacer falta se borra.
controller.check = async (req, res) => {

    dropPhotoIfRefused(req, res);
    if (!req.session?.userId) return unauthorized(res, 'verificar');

    const body = await checkValidate.validate(req.body, OPTIONS);
    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');

    const problem = passProblem(verification, body.pass);
    if (problem) return conflict(res, problem);
    if (await lockedOut(res, verification, body.pass, req.session.userId)) return undefined;

    //  Al día antes de buscarla: la rotación (o el toque) puede haber nacido en Mesas después de abrir el panel
    const context = await refreshEntries(verification);
    const found = findEntry(verification.rotations, body.rotation, body.touch);
    if (!found) return notFound(res, body.touch ? 'Ese toque no está en esta verificación' : 'Esa rotación no está en esta verificación');
    if (!body.touch && carriedRefusal(res, { verification, rotationId: body.rotation, context, change: { kind: 'check' } })) return undefined;

    const target = found.touchEntry ?? found.entry;
    const key = passKey(body.pass);
    const before = target[key]?.status ?? null;

    //  La 1 dijo que ese toque no está y la 2 dice que sí: con la captura del video que lo muestra
    const needsPhoto = restorePhotoNeeded({ ...body, touchEntry: found.touchEntry });
    const now = new Date();
    const uploaded = needsPhoto ? touchPhotoOf(req.file, { pass: body.pass, userId: req.session.userId, now, baseUrl: publicApi() }) : null;
    const kept = target[key]?.photo;
    const photo = needsPhoto ? restorePhotoOf(uploaded, target[key] && { status: target[key].status, photo: typeof kept?.toObject === 'function' ? kept.toObject() : kept }) : null;
    if (needsPhoto && !photo) return res.status(400).json({ status: 400, error: 'Bad request', message: RESTORE_PHOTO_MESSAGE });
    if (!uploaded && req.file?.path) fs.promises.unlink(req.file.path).catch(() => undefined);

    target[key] = checkOf({ ...body, photo }, req.session.userId, now);

    const rotation = await RotationModel.findById(body.rotation).select('tableNumber hourOccupies touch').lean();
    const touch = body.touch ? rotation?.touch?.find(item => String(item._id) === String(body.touch)) : null;
    const touchNote = touch ? `Toque de ${touch.name || 'gerente'} a las ${touch.hourTouch || 'sin hora'}, ${tableNote(rotation).toLowerCase()}` : '';
    verification.history.push(historyEntry({
        action: 'mark',
        userId: req.session.userId,
        pass: body.pass,
        rotation: body.rotation,
        touch: body.touch,
        from: before,
        to: body.status,
        note: touch ? `${touchNote}${uploaded ? ' · con la foto del video' : ''}` : tableNote(rotation),
    }));

    await verification.save();

    //  Con la marca, el primer toque se reafirma (pedido del usuario, 2026-12-06): si la verificación dice que el primero
    //  no está en el video, el siguiente pasa a serlo; si lo devuelve, vuelve a ser el primero (touchRank.lib.js)
    const reranked = await refreshTouchRanks(body.rotation);
    if (reranked) emitRotation('put', reranked);

    emitVerificationSync(verification._id, body.pass);
    announceMarks(verification);
    return respond(res, 200, verification);
};



// POST /shift-verification/id=:id/rotation — una rotación que el operador no anotó y aparece en el video
// Se crea como rotación de verdad, guardada, recuperada (recovered: true), con el verificador de autor, en el día y
// el turno de la verificación, y SIN marca de abandonada: no se dejó en Mesas, se encontró después. Entra con
// origin 'verification', ya marcada como en el video por la verificación que la recupera. Avisa en vivo a
// Registros, como cualquier rotación guardada. Queda en el historial. Responde 201 con la verificación entera.
controller.recoverRotation = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'recuperar una rotación');

    const body = await recoveredRotationValidate.validate(req.body, OPTIONS);
    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');

    const problem = passProblem(verification, body.pass);
    if (problem) return conflict(res, problem);
    if (await lockedOut(res, verification, body.pass, req.session.userId)) return undefined;

    //  Al día ANTES de crear la rotación: después, la puesta al día ya la encontraría y la metería otra vez, como del
    //  operador y sin marcar (se creaban dos, hasta el 2026-11-29)
    const context = await refreshEntries(verification);
    //  Su turno lo decide su Ocupa (la regla del horario): una mesa ocupada en el otro turno se recupera en la otra
    //  verificación. Sin esto, la nocturna creaba con turno nocturno una mesa de las 16:50 (2026-12-06)
    if (carriedRefusal(res, { verification, rotationId: null, context, change: { kind: 'occupies', hourOccupies: body.hourOccupies } })) return undefined;

    const date = operationalInstant(dayKeyOf(verification.operationalDate), body.hourOccupies);
    const now = new Date();

    const rotation = await RotationModel.create({
        establishment: verification.establishment,
        createdBy: req.session.userId,
        clientId: `verificacion-${randomUUID()}`,
        date,
        operationalDate: verification.operationalDate,
        shift: verification.shift,
        recovered: true,
        status: 'closed',
        closedAt: now,
        tableNumber: body.tableNumber,
        hourOccupies: body.hourOccupies,
        hourFirstAttention: body.hourFirstAttention,
        breakUp: body.breakUp,
        tableCleaning: body.tableCleaning,
    });

    verification.rotations.push({
        rotation: rotation._id,
        origin: 'verification',
        [passKey(body.pass)]: checkOf({ status: 'confirmed', note: 'Recuperada del video' }, req.session.userId, now),
        touches: [],
    });
    verification.history.push(historyEntry({ action: 'recoverRotation', userId: req.session.userId, pass: body.pass, rotation: rotation._id, note: tableNote(rotation), now }));
    await verification.save();
    emitRotation('post', rotation);
    emitVerificationSync(verification._id, body.pass);
    announceMarks(verification);

    return respond(res, 201, verification);
};



// publicApi = «la dirección pública de la API, con su prefijo»: de donde se sirven sus imágenes, como las de las
// novedades (multimedia/routes.index.ts)
const publicApi = () => `${process.env.NODE_ENV === 'development' ? 'https://amazona365.ddns.net:3006' : 'https://amazona365.ddns.net'}${nameApi}`;

// dropPhotoIfRefused = «si el toque no se recupera, la foto subida sobra»: multer la deja en el disco antes de que se
// mire nada, así que cualquier respuesta que no sea un éxito (400, 404, 409, 423…) la borra, para no dejar huérfanas
const dropPhotoIfRefused = (req, res) => {
    const path = req.file?.path;
    if (!path) return;
    res.on('finish', () => {
        if (res.statusCode >= 300) fs.promises.unlink(path).catch(() => undefined);
    });
};


// POST /shift-verification/id=:id/rotation=:rotationId/touch — un toque que el operador no anotó
// Se apunta en la rotación (addTouchTo, de rotation.lib.js: queda en su lista de cambios), recuperado, y entra en la
// verificación con origin 'verification', ya marcado como en el video. 409 si esa verificación dice que la rotación
// no existe. Queda en el historial. Responde 201 con la verificación entera.
// Llega en multipart con la FOTO DE LA VERIFICACIÓN (campo `photo`, pedido del usuario, 2026-12-06): la captura del
// video que muestra el toque. Es obligatoria —sin ella, 400— y se guarda en el propio toque (Touch.photo).
controller.recoverTouch = async (req, res) => {

    dropPhotoIfRefused(req, res);
    if (!req.session?.userId) return unauthorized(res, 'recuperar un toque');
    if (!req.file) return res.status(400).json({ status: 400, error: 'Bad request', message: PHOTO_REQUIRED_MESSAGE });

    const body = await recoveredTouchValidate.validate(req.body, OPTIONS);
    const rotationId = await rotationIdValidate.validate(req.params.rotationId);
    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');

    const problem = passProblem(verification, body.pass);
    if (problem) return conflict(res, problem);
    if (await lockedOut(res, verification, body.pass, req.session.userId)) return undefined;

    const context = await refreshEntries(verification);
    const found = findEntry(verification.rotations, rotationId);
    if (!found) return notFound(res, 'Esa rotación no está en esta verificación');
    if (found.entry[passKey(body.pass)]?.status === 'notFound') return conflict(res, 'Esa rotación está marcada como que no está en el video: no lleva toques');
    //  El toque se verifica en el turno de su hora: uno de la otra no entraría en esta verificación
    if (carriedRefusal(res, { verification, rotationId, context, change: { kind: 'touch', hourTouch: body.hourTouch } })) return undefined;

    const rotation = await RotationModel.findById(rotationId);
    if (!rotation) return notFound(res, 'No existe esa rotación');

    //  Si la rotación sigue abierta en Mesas, el toque le llega allí al momento (notifyOpen) y no lo pisa su próxima subida
    const now = new Date();
    const { pass, ...touch } = body;
    const added = await addTouchTo(rotation, { ...touch, recovered: true, createdAt: now }, req.session.userId);
    added.photo = touchPhotoOf(req.file, { pass, userId: req.session.userId, now, baseUrl: publicApi() });
    await decideServerFields(rotation);   //  el turno del toque recuperado, por su hora, y si es el primer toque (touchRank.service.js)
    const open = stampServerChange(rotation, req.session.userId, now);
    await rotation.save();
    if (open) notifyOpen(rotation);

    found.entry.touches.push({
        touch: added._id,
        origin: 'verification',
        [passKey(pass)]: checkOf({ status: 'confirmed', note: 'Recuperado del video' }, req.session.userId, now),
    });
    verification.history.push(historyEntry({
        action: 'recoverTouch',
        userId: req.session.userId,
        pass,
        rotation: rotation._id,
        touch: added._id,
        note: `Toque de ${added.name} a las ${added.hourTouch}, ${tableNote(rotation).toLowerCase()}`,
        now,
    }));
    await verification.save();
    emitRotation('put', rotation);
    emitVerificationSync(verification._id, pass);
    announceMarks(verification);

    return respond(res, 201, verification);
};



// ── LAS CORRECCIONES DE LA VERIFICACIÓN (pedido del usuario, 2026-11-29) ──────────────────────────────────
// Lo que el operador anotó mal y se ve en el video: el número de mesa de una rotación, o el gerente de un toque («por
// si alguien colocó un gerente erróneo»). Las hace quien tiene la verificación (lockedOut), mientras esté abierta
// (passProblem). Se corrige la rotación de verdad: queda en su lista de cambios (`changes`, con quién y cuándo, como
// las correcciones de Registros), avisa en vivo a Registros y, si sigue abierta, a Mesas (notifyOpen); y en el
// historial de la verificación, con lo de antes y lo de después. Registros bloquea editar una rotación verificada
// (lockedByVerification): esto no, porque lo corrige la propia verificación. Sin cambio de verdad, no se escribe
// nada. Responden con la verificación entera.

// correctionContext = «lo que comparten las dos»: la verificación, que se pueda escribir en ella, que la rotación
// sea suya (y el toque, si se pide), la rotación de verdad y el reloj de turnos del local (refreshEntries). Si algo
// falla, ya respondió y devuelve null.
const correctionContext = async (req, res, pass, rotationId, touchId = null) => {
    const verification = await loadVerification(req);
    if (!verification) { notFound(res, 'No existe esa verificación'); return null; }

    const problem = passProblem(verification, pass);
    if (problem) { conflict(res, problem); return null; }
    if (await lockedOut(res, verification, pass, req.session.userId)) return null;

    const shiftContext = await refreshEntries(verification);
    if (!findEntry(verification.rotations, rotationId, touchId)) {
        notFound(res, touchId ? 'Ese toque no está en esta verificación' : 'Esa rotación no está en esta verificación');
        return null;
    }

    const rotation = await RotationModel.findById(rotationId);
    if (!rotation) { notFound(res, 'No existe esa rotación'); return null; }
    return { verification, rotation, shiftContext };
};

// saveCorrection = «guardar una corrección que cambió algo»: la rotación (con su aviso a Registros y, si sigue
// abierta, a Mesas) y la línea del historial (action: 'correctTable' | 'correctManager' | 'correctTouchTime')
const saveCorrection = async ({ action, verification, rotation, pass, userId, touch = null, from, to, note }) => {
    const now = new Date();
    await decideServerFields(rotation);   //  una hora corregida —la de un toque o la Ocupa— puede cambiar su turno, y cuál es el primer toque
    const open = stampServerChange(rotation, userId, now);
    await rotation.save();
    emitRotation('put', rotation);
    if (open) notifyOpen(rotation);

    verification.history.push(historyEntry({ action, userId, pass, rotation: rotation._id, touch, from, to, note, now }));
    await verification.save();
    emitVerificationSync(verification._id, pass);
    announceMarks(verification);
};


// PUT /shift-verification/id=:id/rotation=:rotationId — corrige el número de mesa de una rotación
// Body: { pass, tableNumber }. 409 si esa verificación está cerrada; 423 si la tiene otra persona.
controller.correctTable = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'corregir una rotación');

    const body = await tableCorrectionValidate.validate(req.body, OPTIONS);
    const rotationId = await rotationIdValidate.validate(req.params.rotationId);
    const context = await correctionContext(req, res, body.pass, rotationId);
    if (!context) return undefined;
    const { verification, rotation, shiftContext } = context;
    if (carriedRefusal(res, { verification, rotationId, rotation, context: shiftContext, change: { kind: 'table' } })) return undefined;

    const before = rotation.tableNumber;
    const changes = await applyEdit(rotation, rotation._id, { tableNumber: body.tableNumber }, req.session.userId);
    if (changes.length > 0) {
        await saveCorrection({
            action: 'correctTable', verification, rotation, pass: body.pass, userId: req.session.userId,
            from: before, to: rotation.tableNumber,
            note: `Mesa ${before} → ${rotation.tableNumber}${rotation.hourOccupies ? `, la de las ${rotation.hourOccupies}` : ''}`,
        });
    }
    return respond(res, 200, verification);
};


// PUT /shift-verification/id=:id/rotation=:rotationId/touch=:touchId — corrige el gerente de un toque
// Body: { pass, ref, name } (ref: el gerente del local, o null si no tiene botón). 409 si esa verificación está
// cerrada; 423 si la tiene otra persona.
controller.correctManager = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'corregir un toque');

    const body = await managerCorrectionValidate.validate(req.body, OPTIONS);
    const rotationId = await rotationIdValidate.validate(req.params.rotationId);
    const touchId = await touchIdValidate.validate(req.params.touchId);
    const context = await correctionContext(req, res, body.pass, rotationId, touchId);
    if (!context) return undefined;
    const { verification, rotation } = context;

    const touch = rotation.touch.id(touchId);
    const before = touch?.name ?? '';
    const changes = correctTouchManager(rotation, touchId, { ref: body.ref, name: body.name }, req.session.userId);
    if (changes.length > 0) {
        await saveCorrection({
            action: 'correctManager', verification, rotation, pass: body.pass, userId: req.session.userId, touch: touchId,
            from: before, to: body.name,
            note: `Gerente del toque de las ${touch?.hourTouch || 'sin hora'}, ${tableNote(rotation).toLowerCase()}: ${before || 'sin gerente'} → ${body.name}`,
        });
    }
    return respond(res, 200, verification);
};



// touchSpan = «las dos horas de un toque en una línea», para el historial: '12:57:49–12:58:31'; sin fin, solo el inicio
const touchSpan = (start, end) => (end ? `${start}–${end}` : start || 'sin hora');

// PUT /shift-verification/id=:id/rotation=:rotationId/touch=:touchId/time — corrige las horas de un toque
// Body: { pass, hourTouch, hourTouchFinish? }. 409 si esa verificación está cerrada; 423 si la tiene otra persona.
controller.correctTouchTime = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'corregir un toque');

    const body = await touchTimeCorrectionValidate.validate(req.body, OPTIONS);
    const rotationId = await rotationIdValidate.validate(req.params.rotationId);
    const touchId = await touchIdValidate.validate(req.params.touchId);
    const context = await correctionContext(req, res, body.pass, rotationId, touchId);
    if (!context) return undefined;
    const { verification, rotation, shiftContext } = context;
    //  Llevarlo a una hora del otro turno lo sacaría de esta verificación
    if (carriedRefusal(res, { verification, rotationId, rotation, context: shiftContext, change: { kind: 'touch', hourTouch: body.hourTouch } })) return undefined;

    const touch = rotation.touch.id(touchId);
    const before = touchSpan(touch?.hourTouch ?? '', touch?.hourTouchFinish ?? '');
    const changes = correctTouchTime(rotation, touchId, { hourTouch: body.hourTouch, hourTouchFinish: body.hourTouchFinish }, req.session.userId);
    if (changes.length > 0) {
        const after = touchSpan(body.hourTouch, body.hourTouchFinish);
        await saveCorrection({
            action: 'correctTouchTime', verification, rotation, pass: body.pass, userId: req.session.userId, touch: touchId,
            from: before, to: after,
            note: `Toque de ${touch?.name || 'gerente'}, ${tableNote(rotation).toLowerCase()}: ${before} → ${after}`,
        });
    }
    return respond(res, 200, verification);
};



// PUT /shift-verification/id=:id/rotation=:rotationId/time — corrige la hora de Ocupa, Desocupa o Limpieza
// (pedido del usuario, 2026-12-05: «poder corregir el tiempo del Ocupa de la rotación y dejar una marca de la
// corrección, antes y después»). Body: { pass, field, value }, con field 'hourOccupies' | 'breakUp' | 'tableCleaning'.
// La hora tiene que ir en orden con las otras (Ocupa ≤ Desocupa ≤ Limpieza): si no, 400. Una Ocupa que se lleva la
// rotación al otro turno tampoco: dejaría de ser de esta verificación (409, sin guardar nada). 409 si esa
// verificación está cerrada; 423 si la tiene otra persona.
controller.correctMomentTime = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'corregir una rotación');

    const body = await momentTimeCorrectionValidate.validate(req.body, OPTIONS);
    const rotationId = await rotationIdValidate.validate(req.params.rotationId);
    const context = await correctionContext(req, res, body.pass, rotationId);
    if (!context) return undefined;
    const { verification, rotation, shiftContext } = context;
    //  Lo heredado: ni la Ocupa ni lo de antes del cambio de turno; y lo que cae en el otro turno es de la otra
    if (carriedRefusal(res, { verification, rotationId, rotation, context: shiftContext, change: { kind: 'moment', field: body.field, value: body.value } })) return undefined;

    const orderProblem = momentOrderProblem(rotation, body.field, body.value);
    if (orderProblem) return res.status(400).json({ status: 400, error: 'Bad request', message: orderProblem });

    const before = rotation[body.field] ?? '';
    const changes = await applyEdit(rotation, rotation._id, { [body.field]: body.value }, req.session.userId);
    if (changes.length === 0) return respond(res, 200, verification);

    //  La Ocupa decide el turno de la rotación: si se va al otro, no es de esta verificación
    if (body.field === 'hourOccupies') {
        await decideShifts(rotation);
        if (rotation.shift && rotation.shift !== verification.shift) {
            const other = rotation.shift === 'night' ? 'nocturno' : 'diurno';
            return conflict(res, `Con Ocupa a las ${body.value} la rotación sería del turno ${other}, no de este: no se corrigió`);
        }
    }

    await saveCorrection({
        action: MOMENT_ACTIONS[body.field], verification, rotation, pass: body.pass, userId: req.session.userId,
        from: before, to: body.value,
        note: `${MOMENT_NAMES[body.field]} de la mesa ${rotation.tableNumber}: ${before || 'sin hora'} → ${body.value}`,
    });
    return respond(res, 200, verification);
};



// PUT /shift-verification/id=:id/close — cierra una de las dos verificaciones
// Body: { pass }. Hace falta que esté todo marcado en ella (closeProblem) y tenerla tomada. Quien la cierra queda
// como su verificador; el resultado y las DEMORAS del turno (contra los tiempos de referencia del local de ese
// momento) se congelan; su sesión termina. 409 si falta algo o ya estaba cerrada; 423 si la tiene otra persona.
controller.closeVerification = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'cerrar una verificación');

    const { pass } = await closeValidate.validate(req.body, OPTIONS);
    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');

    //  Al día antes de mirar si falta algo: una rotación que acaba de nacer en Mesas también hay que marcarla
    const { shiftOf } = await refreshEntries(verification);
    const problem = closeProblem(verification, pass);
    if (problem) return conflict(res, problem);
    if (await lockedOut(res, verification, pass, req.session.userId)) return undefined;

    const [local, rotations] = await Promise.all([
        LocalModel.findById(verification.establishment).select('timeServices').populate('timeServices').lean(),
        RotationModel.find({ _id: { $in: verification.rotations.map(entry => entry.rotation) } })
            .select('shift hourOccupies hourFirstAttention breakUp tableCleaning firstAttentionDelay cleaningDelay status touch._id touch.hourTouch touch.shift').lean(),
    ]);

    const now = new Date();
    const key = passKey(pass);
    verification[`${key}Verifier`] = req.session.userId;
    verification[`${key}ClosedAt`] = now;
    verification.totals = totalsOf(verification.rotations);
    verification.delays = delaysOf(verification.rotations, rotations, limitsOf(local?.timeServices), { shift: verification.shift, shiftOf });
    const scored = { entries: verification.rotations, rotations, history: verification.history, shift: verification.shift, shiftOf };
    verification.effectiveness = effectivenessOf(scored);
    //  La de la verificación 1 la da la 2: se congela al cerrar la 2
    if (Number(pass) === 2) verification.firstPassEffectiveness = firstPassEffectivenessOf(scored);
    verification.history.push(historyEntry({ action: 'close', userId: req.session.userId, pass, now }));
    await verification.save();

    //  Cerrada, ya nadie la tiene: su sesión termina
    const session = await VerificationSessionModel.findOneAndUpdate(
        { verification: verification._id, pass, status: 'active' },
        { status: 'closed', endedAt: now, endedBy: req.session.userId },
        { new: true },
    );
    if (session) emitSession('close', session._id);
    emitVerificationSync(verification._id, pass);

    return respond(res, 200, verification);
};



// ── LOS COMENTARIOS DE CADA VERIFICACIÓN (pedido del usuario) ─────────
// Se escriben con $push / $set / $pull sobre `comments`, sin guardar el documento entero: un comentario no pisa una
// marca que esté guardando a la vez quien verifica. Comentar no pide tener la verificación tomada (no es verificar)
// y se puede con ella cerrada. Responden con la verificación entera, como las demás.

// commentFilter = «el comentario de la ruta, si es de quien escribe»: el $elemMatch que deja usar comments.$
const commentFilter = (verificationId, commentId, userId) => ({
    _id: verificationId,
    comments: { $elemMatch: { _id: commentId, user: userId } },
});

// loadComment = «la verificación y el comentario de la ruta», o responder lo que falte (404 / 403). null si ya respondió.
const loadComment = async (req, res) => {
    const commentId = await commentIdValidate.validate(req.params.commentId);
    const verification = await loadVerification(req);
    if (!verification) { notFound(res, 'No existe esa verificación'); return null; }
    const comment = commentOf(verification, commentId);
    if (!comment) { notFound(res, 'Ese comentario no existe (o ya se borró)'); return null; }
    const problem = commentOwnerProblem(comment, req.session.userId);
    if (problem) { res.status(403).json({ status: 403, error: 'Forbidden', message: problem }); return null; }
    return { verification, commentId };
};


// POST /shift-verification/id=:id/comment — deja un comentario en la verificación 1 o en la 2
// Body: { pass, rotation?, text }. Con `rotation`, apunta a esa rotación (tiene que ser de la verificación: si no,
// 404). Responde 201 con la verificación entera.
controller.addComment = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'comentar');

    const body = await commentValidate.validate(req.body, OPTIONS);
    const verification = await loadVerification(req);
    if (!verification) return notFound(res, 'No existe esa verificación');

    const problem = commentProblem(verification, body);
    if (problem) return notFound(res, problem);

    const updated = await ShiftVerificationModel.findByIdAndUpdate(
        verification._id,
        { $push: { comments: { pass: body.pass, rotation: body.rotation, text: body.text, user: req.session.userId, at: new Date() } } },
        { new: true },
    );
    emitVerificationSync(verification._id, body.pass);

    return respond(res, 201, updated);
};


// PUT /shift-verification/id=:id/comment=:commentId — cambia el texto de un comentario
// Body: { text }. Solo su autor (403 si no). Queda la hora del cambio (`editedAt`). Responde con la verificación entera.
controller.editComment = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'editar un comentario');

    const { text } = await commentEditValidate.validate(req.body, OPTIONS);
    const found = await loadComment(req, res);
    if (!found) return undefined;

    const updated = await ShiftVerificationModel.findOneAndUpdate(
        commentFilter(found.verification._id, found.commentId, req.session.userId),
        { $set: { 'comments.$.text': text, 'comments.$.editedAt': new Date() } },
        { new: true },
    );
    if (!updated) return notFound(res, 'Ese comentario no existe (o ya se borró)');
    emitVerificationSync(updated._id, null);

    return respond(res, 200, updated);
};


// DELETE /shift-verification/id=:id/comment=:commentId — borra un comentario
// Solo su autor (403 si no). Responde con la verificación entera.
controller.deleteComment = async (req, res) => {

    if (!req.session?.userId) return unauthorized(res, 'borrar un comentario');

    const found = await loadComment(req, res);
    if (!found) return undefined;

    const updated = await ShiftVerificationModel.findOneAndUpdate(
        { _id: found.verification._id },
        { $pull: { comments: { _id: found.commentId, user: req.session.userId } } },
        { new: true },
    );
    if (!updated) return notFound(res, 'No existe esa verificación');
    emitVerificationSync(updated._id, null);

    return respond(res, 200, updated);
};



export default controller;
