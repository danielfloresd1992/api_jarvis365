import RotationModel from './rotation.model.js';
import RotationRemovalModel from './rotationRemoval.model.js';
import LocalModel from '../local/local.model.js';
import { rotationValidate, rotationQueryValidate, rotationTargetValidate, syncValidate, rotationRemoveValidate, rotationSummaryValidate, dayToDate } from './rotation.schema.js';
import { applyEdit, addTouchTo, removeTouchFrom, addProcessTo, abandonedOf, operationalDaysOf, syncOutcome, applySync, summaryOfRotations, removalProblem, stampServerChange, targetOf, mergedEntryOf, lockOf, editProblem, holdVerified, requestDevice, PEOPLE } from './rotation.lib.js';
import { emitRotation, emitRotationSync, emitRotationRemoved, notifyOpen } from './rotation.socket.js';
import ShiftVerificationModel from '../shiftVerification/shiftVerification.model.js';
import { decideServerFields, verificationsOf } from './touchRank.service.js';
import { LOCKED_CODE, closedMessage, createProblem, openRemovalProblem, shiftEditProblem, holdClosedShift, blankOf } from './shiftLock.lib.js';
import { lockStateOf } from './shiftLock.service.js';
import { operationalDateOf } from '../dvrFailure/dvrFailure.lib.js';
import { allowedLocalIds, canSeeLocalId, forbidden } from '../access/access.middleware.js';



// Los métodos no atrapan errores: las rutas los envuelven en asyncHandler, que
// traduce lo que falle (yup → 400, índice único → 409, Mongo caído → 503).

const controller = {};

// OPTIONS = «cómo se valida»: todos los errores juntos, y fuera lo que no esté en el esquema
const OPTIONS = { abortEarly: false, stripUnknown: true };

// lockFor = «lo que la verificación de turno dejó fijo en esta rotación» (lockOf), abierta o guardada: su mesa y su
// Ocupa si la marcó, y los toques que marcó (pedido del usuario, 2026-11-29). Con todas las verificaciones que la
// tengan: una que pasa a la noche está también, heredada, en la nocturna (mergedEntryOf). Con las verificaciones, si
// quien llama ya las trajo (verificationsOf).
const lockFor = async (rotation, verifications = null) => {
    const found = verifications ?? await verificationsOf(rotation._id);
    return lockOf(mergedEntryOf(found, rotation._id));
};

// REMOVED_MESSAGE = «por qué no se sube ni se guarda una rotación eliminada» (410), dicho al operador del otro equipo
const REMOVED_MESSAGE = 'Esta rotación se eliminó de Mesas: ya no se sube ni se guarda';

// removedRotation = «esa rotación se eliminó de Mesas» (rotationremovals): no se vuelve a crear
const wasRemoved = (establishment, clientId) => RotationRemovalModel.exists({ establishment, clientId });

// gone = «no se crea: se eliminó» (410). Jarvis-express365 la quita entonces también de su pantalla
const gone = (res, clientId) => res.status(410).json({ status: 410, error: 'Gone', message: REMOVED_MESSAGE, clientId, removed: true });

// refuse = «no se hace el cambio» (editProblem o shiftLock: 423), con el porqué y, si existe, la rotación como está:
// Jarvis la vuelve a poner en pantalla
const refuse = async (res, problem, rotation = null) => {
    const payload = {
        status: problem.status,
        error: problem.status === 403 ? 'Forbidden' : 'Locked',
        message: problem.message,
    };
    if (problem.code) payload.code = problem.code;
    if (problem.shift) payload.shift = problem.shift;
    if (problem.closedAt !== undefined) payload.closedAt = problem.closedAt;
    if (rotation) {
        await rotation.populate(PEOPLE);
        payload.rotation = rotation;
    }
    return res.status(problem.status).json(payload);
};

// heldPayload = «aviso extra cuando holdClosedShift dejó sin tocar lo de un turno cerrado» en la subida de Mesas
const heldPayload = (closure) => (closure
    ? { code: LOCKED_CODE, shift: closure.shift, closedAt: closure.at ?? null, message: closedMessage(closure, 'held') }
    : {});


// decideShift = «poner en la rotación, y en sus toques, lo que decide el servidor» (decideServerFields, en
// touchRank.service.js): el turno (pedido del usuario, 2026-12-05) —diurno o nocturno según la hora de Ocupa, y la de
// cada toque, y el cambio de turno del horario de su local, normal o de invierno— y, desde el 2026-12-06, si cada toque
// es el PRIMERO de la rotación o es otro, con lo que diga su verificación (`verifications`, si ya se trajeron).
// Devuelve true si Mesas pensaba otro turno para la rotación o para alguno de sus toques: entonces tiene que recibir la
// del servidor (`held`).
const decideShift = decideServerFields;


// syncContext = «lo que pone el servidor al guardar o subir una rotación de Mesas»: quién, su día operativo y, por si
// se cierra, la marca de abandonada (abandonedOf). Los días son los que vio el equipo con la hora de Windows (`day` y
// `today`, pedido del usuario); un Jarvis Express de antes no los manda, y salen de `date` y del reloj del servidor,
// en Caracas (operationalDaysOf).
const syncContext = (incoming, userId, now = new Date()) => {
    const { operationalDate, savedOperationalDate } = operationalDaysOf(incoming, {
        fromDate: operationalDateOf(incoming.date),
        fromNow: operationalDateOf(now),
    });
    return {
        userId,
        now,
        operationalDate,
        abandoned: abandonedOf({ operationalDate, savedOperationalDate, savedBy: userId, savedAt: now }),
    };
};



// POST /rotation — guarda una rotación
// El autor sale de la sesión, nunca del body. Una API key no tiene usuario
// detrás, así que no puede guardar (y la puerta de las llaves ya no deja escribir).
// Si Mesas ya la había subido abierta (PUT /rotation/client=), esto la CIERRA en vez de chocar con ella: es el
// disquete de un Jarvis-express365 que todavía no cierra por el PUT.
controller.setRotation = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para guardar una rotación hay que iniciar sesión' });
    }

    const rotationValidated = await rotationValidate.validate(req.body, OPTIONS);

    const open = await RotationModel.findOne({ establishment: rotationValidated.establishment, clientId: rotationValidated.clientId, status: 'open' });
    if (open) {
        const verifications = await verificationsOf(open._id);
        const lockState = await lockStateOf(open.establishment, open.operationalDate);
        const { incoming: afterVerified } = holdVerified(open, { ...rotationValidated, status: 'closed', clientUpdatedAt: null }, await lockFor(open, verifications));
        const { incoming: kept } = holdClosedShift(open, afterVerified, lockState);
        applySync(open, kept, syncContext(kept, req.session.userId));
        await decideShift(open, verifications);
        await open.save();
        emitRotationSync('upsert', { establishment: rotationValidated.establishment, clientId: rotationValidated.clientId, rotationId: open._id });
        emitRotation('post', open);
        return res.status(201).json(open);
    }

    //  Una que se eliminó de Mesas no se guarda desde otro equipo: no vuelve (rotationRemoval.model.js)
    if (rotationValidated.clientId && await wasRemoved(rotationValidated.establishment, rotationValidated.clientId)) {
        return gone(res, rotationValidated.clientId);
    }

    //  Su día operativo es el que vio el equipo, y 'abandoned' dice si se guarda después de él (syncContext). Los
    //  días mismos no se guardan aparte: ya están en operationalDate y en la marca.
    const { operationalDate, abandoned } = syncContext(rotationValidated, req.session.userId);
    const lockState = await lockStateOf(rotationValidated.establishment, operationalDate);
    const problem = createProblem(rotationValidated, lockState);
    if (problem) return refuse(res, problem);

    const { incoming: kept } = holdClosedShift(blankOf(rotationValidated, lockState), rotationValidated, lockState);
    const { day, today, ...fields } = kept;

    const rotation = new RotationModel({
        ...fields,
        operationalDate,
        createdBy: req.session.userId,
        abandoned,
    });
    await decideShift(rotation);
    await rotation.save();

    //  En vivo, a los que tienen abiertos los registros de ese local. Sin await: no retrasa la respuesta.
    emitRotation('post', rotation);

    return res.status(201).json(rotation);
};



// GET /rotation?establishment=<id>|name=<nombre>&from=AAAA-MM-DD&to=AAAA-MM-DD&status=closed|open — las rotaciones de unos días
// Ordenadas por la hora en que empezaron, con el nombre de quien las guardó y de
// quien hizo cada corrección (PEOPLE). Sin `status`, las guardadas (Registros): las
// de antes de existir el campo también lo son. Con status=open, las que siguen en
// Mesas; ahí las fechas son opcionales: sin ellas vienen todas las abiertas.
controller.getRotations = async (req, res) => {

    const { establishment, name, status, from, to = from } = await rotationQueryValidate.validate(req.query, OPTIONS);

    // local = «el establecimiento pedido»: por su id o, si no viene, por su nombre (único en Local)
    const local = await LocalModel.findOne(establishment ? { _id: establishment } : { name }).select('_id name').lean();
    if (!local) {
        return res.status(404).json({ status: 404, error: 'Not found', message: name && !establishment ? `No existe un establecimiento llamado «${name}»` : 'No existe ese establecimiento' });
    }
    // Solo los locales que puede ver quien llama (user.access)
    if (!(await canSeeLocalId(req.access, local._id))) return forbidden(res);

    // filter = «qué rotaciones»: las del local, las abiertas o las que no lo están, y en los días pedidos si se pidieron
    const filter = { establishment: local._id, status: status === 'open' ? 'open' : { $ne: 'open' } };
    if (from) filter.operationalDate = { $gte: dayToDate(from), $lte: dayToDate(to) };

    const documents = await RotationModel.find(filter)
        .sort({ date: 1 })
        .populate(PEOPLE)
        .lean();

    return res.status(200).json({ establishment: local._id, name: local.name, status, from: from ?? null, to: from ? to : null, total: documents.length, documents });
};


// GET /rotation/summary?day=AAAA-MM-DD — lo de un día operativo de CADA local, ya contado (summaryOfRotations)
// Para el tablero del lobby de Client365: una sola petición en vez de dos por local. Sin `day`, el día operativo de
// ahora, y entonces cuentan también las abiertas (en vivo), de cualquier día, como en el visor de mesas; con un día
// pasado, solo sus guardadas. Solo vienen los locales que tuvieron alguna rotación, ordenados por nombre.
controller.getRotationSummary = async (req, res) => {

    const { day, scope } = await rotationSummaryValidate.validate(req.query, OPTIONS);

    const today = operationalDateOf(new Date());
    const operationalDate = day ? dayToDate(day) : today;
    const isToday = operationalDate.getTime() === today.getTime();

    const saved = { status: { $ne: 'open' }, operationalDate };
    // Con scope=live solo cuentan las abiertas: lo que pasa ahora mismo, sin nada de lo ya guardado
    const filter = scope === 'live' ? { status: 'open' } : isToday ? { $or: [{ status: 'open' }, saved] } : saved;

    // Solo lo que se cuenta: ni horas ni personas
    const rotations = await RotationModel.find(filter)
        .select('establishment status takeOut tableNumber touch._id firstAttentionDelay cleaningDelay process.preparationDelay')
        .lean();

    // Solo los locales que puede ver quien llama (user.access); null es «todos»
    const allowed = await allowedLocalIds(req.access);
    const rows = summaryOfRotations(rotations).filter(row => allowed === null || allowed.has(row.establishment));
    // El nombre del local y el de su franquicia (franchiseReference; `franchise` suelto es el campo viejo)
    const locals = await LocalModel.find({ _id: { $in: rows.map(row => row.establishment) } }).select('_id name franchise franchiseReference.name_franchise').lean();
    const byId = new Map(locals.map(local => [String(local._id), local]));

    const establishments = rows
        .map(row => {
            const local = byId.get(row.establishment);
            return { ...row, name: local?.name ?? '', franchise: local?.franchiseReference?.name_franchise || local?.franchise || '' };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'es'));

    return res.status(200).json({ day: operationalDate.toISOString().slice(0, 10), scope, live: scope === 'live' || isToday, total: establishments.length, establishments });
};



// PUT /rotation/client=:clientId — Mesas sube una rotación mientras se trabaja, o la cierra
// El body es la rotación entera, como la del POST, con su local, su `status` ('open' sigue en Mesas; 'closed' la
// cierra: el disquete) y `clientUpdatedAt` (cuándo cambió en el equipo). Qué se hace lo decide syncOutcome
// (rotation.lib.js): crearla, reemplazarla, o no tocarla porque lo que llega es más viejo, es un reintento o ya
// está guardada. Responde { outcome, rotation }, la rotación como el GET: si no se tocó, la del servidor, para que
// Mesas adopte esa. 409 si ya está guardada y lo que llega la quiere abierta: es de Registros.
// Quien sube queda como el último que la cambió (updatedBy); quien la creó, como su autor (createdBy). Los dos salen
// de la sesión, nunca del body. Avisa en vivo a los demás equipos del local (emitRotationSync) y, si la cierra,
// también a Registros ('<local>-post', como el POST).
// La sube cualquiera, sea quien sea y desde el equipo que sea. Lo que la verificación dejó fijo —la mesa, Ocupa y los
// toques que marcó— no se pisa (holdVerified): se responde `held: true` y Mesas pone la del servidor. Una nueva apunta
// el equipo donde nació (deviceId, de la cabecera X-Jarvis-Device si el cuerpo no lo trae).
controller.syncRotation = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para subir una rotación hay que iniciar sesión' });
    }

    const incoming = await syncValidate.validate({ ...req.body, clientId: req.params.clientId }, OPTIONS);
    const { establishment, clientId } = incoming;

    let existing = await RotationModel.findOne({ establishment, clientId });
    let outcome = syncOutcome(existing, incoming);

    //  Dos subidas de una rotación NUEVA a la vez (dos equipos, o un reintento que se cruza con la primera): la
    //  segunda choca con el índice único (11000). Se relee la que ganó y se decide otra vez; sin esto saldría un
    //  409, que Mesas lee como «ya está guardada».
    //  Una que se eliminó de Mesas no se vuelve a crear: la sube otro equipo que todavía la tenía (rotationRemoval.model.js)
    if (outcome === 'create' && await wasRemoved(establishment, clientId)) return gone(res, clientId);

    if (outcome === 'create') {
        const context = syncContext(incoming, req.session.userId);
        const lockState = await lockStateOf(establishment, context.operationalDate);
        const problem = createProblem(incoming, lockState);
        if (problem) return refuse(res, problem);

        const { incoming: kept, held: shiftHeld, closure } = holdClosedShift(blankOf(incoming, lockState), incoming, lockState);
        const created = new RotationModel({ establishment, clientId, createdBy: req.session.userId });
        applySync(created, { ...kept, deviceId: kept.deviceId ?? requestDevice(req.headers) }, syncContext(kept, req.session.userId));
        const shiftDecided = await decideShift(created);
        try {
            await created.save();
            emitRotationSync('upsert', { establishment, clientId, rotationId: created._id });
            if (created.status === 'closed') emitRotation('post', created);
            await created.populate(PEOPLE);
            return res.status(201).json({ outcome, rotation: created, held: shiftHeld || shiftDecided, ...heldPayload(closure) });
        }
        catch (error) {
            if (error?.code !== 11000) throw error;
            existing = await RotationModel.findOne({ establishment, clientId });
            if (!existing) throw error;
            outcome = syncOutcome(existing, incoming);
        }
    }

    if (outcome === 'closed') {
        await existing.populate(PEOPLE);
        return res.status(409).json({ status: 409, error: 'Conflict', message: 'Esta rotación ya está guardada: ahora es de Registros', outcome, rotation: existing });
    }

    if (outcome === 'stale' || outcome === 'repeated') {
        await existing.populate(PEOPLE);
        return res.status(200).json({ outcome, rotation: existing });
    }

    const rotation = existing;
    const verifications = await verificationsOf(rotation._id);
    const lockState = await lockStateOf(rotation.establishment, rotation.operationalDate);
    const { incoming: afterVerified, held: verifiedHeld } = holdVerified(rotation, incoming, await lockFor(rotation, verifications));
    const { incoming: kept, held: shiftHeld, closure } = holdClosedShift(rotation, afterVerified, lockState);
    applySync(rotation, kept, syncContext(kept, req.session.userId));
    //  El turno lo decide el servidor: si Mesas mandó otro, recibe la del servidor (held), como con lo verificado. El
    //  primer toque también, con las mismas verificaciones
    const shiftDecided = await decideShift(rotation, verifications);
    await rotation.save();

    //  En vivo, sin esperar: a Mesas y a las verificaciones, y a Registros si se acaba de cerrar
    emitRotationSync('upsert', { establishment, clientId, rotationId: rotation._id });
    if (rotation.status === 'closed') emitRotation('post', rotation);

    await rotation.populate(PEOPLE);
    return res.status(200).json({ outcome, rotation, held: verifiedHeld || shiftHeld || shiftDecided, ...heldPayload(closure) });
};



// DELETE /rotation/client=:clientId?establishment=<id> — quita una rotación ABIERTA
// La que Mesas eliminó o dejó en blanco sin guardarla. Una que no existe responde 200 con removed: false (un
// reintento de un borrado que ya se hizo); una guardada no se quita: 409, se corrige desde Registros. Tampoco si la
// verificación de turno ya marcó algo de ella (423, con la del servidor, para que Mesas la vuelva a poner).
// La eliminada queda apuntada (rotationremovals): si otro equipo la vuelve a subir, la API ya no la crea (410).
controller.removeOpenRotation = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para quitar una rotación hay que iniciar sesión' });
    }

    const { establishment } = await rotationRemoveValidate.validate(req.query, OPTIONS);
    const clientId = String(req.params.clientId);

    // remember = «apuntarla como eliminada», una sola vez por rotación (la primera vez manda)
    const remember = (tableNumber = '') => RotationRemovalModel.updateOne(
        { establishment, clientId },
        { $setOnInsert: { tableNumber, removedBy: req.session.userId, removedAt: new Date() } },
        { upsert: true },
    );

    //  Una que no está se apunta igual: pudo no llegar nunca al servidor, y otro equipo subirla después
    const existing = await RotationModel.findOne({ establishment, clientId });
    if (!existing) {
        await remember();
        return res.status(200).json({ removed: false, clientId });
    }

    if (existing.status !== 'open') {
        return res.status(409).json({ status: 409, error: 'Conflict', message: 'Esta rotación ya está guardada: se corrige desde Registros', clientId });
    }

    const shiftProblem = openRemovalProblem(existing, await lockStateOf(existing.establishment, existing.operationalDate));
    if (shiftProblem) return refuse(res, shiftProblem, existing);

    const lock = await lockFor(existing);
    if (lock.verified || lock.touches.size > 0) {
        return refuse(res, { status: 423, message: 'Esta rotación ya se verificó en Client365: no se puede quitar de Mesas, se guarda con el disquete' }, existing);
    }

    //  Primero se apunta y después se borra: si el borrado fallara, lo apuntado no hace daño (la rotación seguiría y
    //  se vería); al revés, entre las dos cosas otro equipo podría volver a crearla
    await remember(existing.tableNumber ?? '');
    await existing.deleteOne();
    emitRotationSync('remove', { establishment, clientId });

    return res.status(200).json({ removed: true, clientId });
};



// PUT /rotation/id=:id — corrige una rotación guardada
// El id es el de lo que se corrige: la rotación, uno de sus procesos o uno de sus
// toques (cada uno tiene su _id). Lo de en medio lo hace applyEdit
// (rotation.lib.js): aplica el body y anota en `changes` cada propiedad que de
// verdad cambie, con quién, cuándo, y el valor de antes y el nuevo. Responde con
// la rotación entera, con los mismos nombres que el GET (PEOPLE).
// Cualquiera, salvo lo que la verificación dejó fijo: la mesa, Ocupa y los toques que marcó (423).
controller.editRotation = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para corregir una rotación hay que iniciar sesión' });
    }

    const id = await rotationTargetValidate.validate(req.params.id);

    const rotation = await RotationModel.findOne({ $or: [{ _id: id }, { 'process._id': id }, { 'touch._id': id }] });
    if (!rotation) {
        return res.status(404).json({ status: 404, error: 'Not found', message: 'No existe una rotación, un proceso o un toque con ese id' });
    }
    const pointed = targetOf(rotation, id);
    const shiftProblem = shiftEditProblem({
        rotation,
        kind: pointed?.kind,
        target: pointed?.target,
        body: req.body,
        lockState: await lockStateOf(rotation.establishment, rotation.operationalDate),
    });
    if (shiftProblem) return refuse(res, shiftProblem, rotation);

    const problem = editProblem({ lock: await lockFor(rotation), kind: pointed?.kind, targetId: id, fields: Object.keys(req.body ?? {}) });
    if (problem) return refuse(res, problem, rotation);

    const changes = await applyEdit(rotation, id, req.body, req.session.userId);

    //  Si se corrigió su Ocupa o la hora de un toque, el servidor vuelve a decidir los turnos (decideShift)
    if (changes.some(change => change.property === 'hourOccupies' || change.property === 'hourTouch')) await decideShift(rotation);

    //  Solo se guarda, y solo se avisa en vivo, si algo cambió de verdad. Una abierta avisa a Mesas (notifyOpen).
    if (changes.length > 0) {
        const open = stampServerChange(rotation, req.session.userId);
        await rotation.save();
        emitRotation('put', rotation);
        if (open) notifyOpen(rotation);
    }

    await rotation.populate(PEOPLE);
    return res.status(200).json(rotation);
};



// POST /rotation/id=:id/touch — apunta un toque nuevo en una rotación guardada
// El id es el de la rotación. Body: { ref, name, hourTouch, createdAt? }, como un toque al guardarla.
// Lo de en medio lo hace addTouchTo (rotation.lib.js), que lo anota en `changes`. Responde 201 con la
// rotación entera, como el GET, y avisa en vivo como una corrección ('put'). Cualquiera, también en una verificada:
// el toque nuevo no lo ha marcado nadie.
controller.addTouch = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para apuntar un toque hay que iniciar sesión' });
    }

    const id = await rotationTargetValidate.validate(req.params.id);

    const rotation = await RotationModel.findById(id);
    if (!rotation) {
        return res.status(404).json({ status: 404, error: 'Not found', message: 'No existe esa rotación' });
    }
    const shiftProblem = shiftEditProblem({
        rotation,
        kind: 'touch',
        body: req.body,
        lockState: await lockStateOf(rotation.establishment, rotation.operationalDate),
    });
    if (shiftProblem) return refuse(res, shiftProblem, rotation);

    await addTouchTo(rotation, req.body, req.session.userId);
    await decideShift(rotation);   //  el turno del toque nuevo, por su hora
    const open = stampServerChange(rotation, req.session.userId);
    await rotation.save();
    emitRotation('put', rotation);
    if (open) notifyOpen(rotation);

    await rotation.populate(PEOPLE);
    return res.status(201).json(rotation);
};



// DELETE /rotation/touch/id=:id — quita un toque de una rotación guardada
// El id es el del TOQUE, no el de la rotación: con el de la rotación no se borra nada. Lo de en medio lo
// hace removeTouchFrom (rotation.lib.js), que lo anota en `changes`. Responde con la rotación entera, como
// el GET, y avisa en vivo como una corrección ('put'). Cualquiera, salvo un toque que la verificación marcó (423).
controller.removeTouch = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para quitar un toque hay que iniciar sesión' });
    }

    const id = await rotationTargetValidate.validate(req.params.id);

    const rotation = await RotationModel.findOne({ 'touch._id': id });
    if (!rotation) {
        return res.status(404).json({ status: 404, error: 'Not found', message: 'No existe un toque con ese id' });
    }
    const shiftProblem = shiftEditProblem({
        rotation,
        kind: 'touch',
        target: rotation.touch.id(id),
        lockState: await lockStateOf(rotation.establishment, rotation.operationalDate),
    });
    if (shiftProblem) return refuse(res, shiftProblem, rotation);

    const problem = editProblem({ lock: await lockFor(rotation), kind: 'touch', targetId: id });
    if (problem) return refuse(res, problem, rotation);

    removeTouchFrom(rotation, id, req.session.userId);
    await decideShift(rotation);   //  si se quitó el primer toque, el siguiente pasa a serlo
    const open = stampServerChange(rotation, req.session.userId);
    await rotation.save();
    emitRotation('put', rotation);
    if (open) notifyOpen(rotation);

    await rotation.populate(PEOPLE);
    return res.status(200).json(rotation);
};



// POST /rotation/id=:id/process — añade un ticket a una rotación guardada (la pestaña «Registros» de Jarvis-express365)
// Cualquiera con sesión (pedido del usuario, 2026-11-28; el 2026-11-29 solo su autor unas horas, y se quitó), también
// en una ya verificada: los tickets no los fija la verificación. Body: { ticketNumber, dishType?, orderTaking?, markedReadyOnTablet?,
// readyInTheKitchen?, dishDelivery? }; sin número, o en un pedido para llevar, 400. Lo de en medio lo hace addProcessTo
// (rotation.lib.js), que lo anota en `changes` con quién lo añadió. Responde 201 con la rotación entera, como el GET, y
// avisa en vivo como una corrección ('put').
controller.addProcess = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para añadir un ticket hay que iniciar sesión' });
    }

    const id = await rotationTargetValidate.validate(req.params.id);

    const rotation = await RotationModel.findById(id);
    if (!rotation) {
        return res.status(404).json({ status: 404, error: 'Not found', message: 'No existe esa rotación' });
    }
    const shiftProblem = shiftEditProblem({
        rotation,
        kind: 'process',
        lockState: await lockStateOf(rotation.establishment, rotation.operationalDate),
    });
    if (shiftProblem) return refuse(res, shiftProblem, rotation);

    await addProcessTo(rotation, req.body, req.session.userId);
    const open = stampServerChange(rotation, req.session.userId);
    await rotation.save();
    emitRotation('put', rotation);
    if (open) notifyOpen(rotation);

    await rotation.populate(PEOPLE);
    return res.status(201).json(rotation);
};



// DELETE /rotation/id=:id — borra una rotación guardada (la pestaña «Registros» de Jarvis-express365)
// Solo quien la guardó, y no si Client365 ya la verificó: lo decide removalProblem (rotation.lib.js), que responde
// 403 o 409 con el porqué. Una que ya no existe responde 200 con removed: false: un reintento de un borrado que ya
// se hizo. Si estaba en una verificación sin revisar, sale también de ella, para no dejarla apuntando a nada.
// Avisa en vivo a Registros ('<local>-delete'), que la quita de su lista.
controller.removeRotation = async (req, res) => {

    if (!req.session?.userId) {
        return res.status(401).json({ status: 401, error: 'Unauthorized', message: 'Para borrar una rotación hay que iniciar sesión' });
    }

    const id = await rotationTargetValidate.validate(req.params.id);

    const rotation = await RotationModel.findById(id).select('establishment operationalDate status createdBy shift hourOccupies takeOut tableNumber');
    if (!rotation) return res.status(200).json({ removed: false, _id: id });

    //  Todas las que la tengan: una que pasa a la noche está también, heredada, en la nocturna
    const verifications = await ShiftVerificationModel.find({ 'rotations.rotation': rotation._id }).select('rotations firstClosedAt').lean();

    const problem = (verifications.length > 0 ? verifications : [null])
        .map(verification => removalProblem(rotation, req.session.userId, verification))
        .find(Boolean);
    if (problem) {
        return res.status(problem.status).json({ status: problem.status, error: problem.status === 403 ? 'Forbidden' : 'Conflict', message: problem.message });
    }

    const shiftProblem = shiftEditProblem({
        rotation,
        kind: 'process',
        lockState: await lockStateOf(rotation.establishment, rotation.operationalDate),
    });
    if (shiftProblem) return refuse(res, shiftProblem);

    await rotation.deleteOne();
    if (verifications.length > 0) {
        await ShiftVerificationModel.updateMany({ _id: { $in: verifications.map(verification => verification._id) } }, { $pull: { rotations: { rotation: rotation._id } } });
    }
    emitRotationRemoved(rotation);

    return res.status(200).json({ removed: true, _id: rotation._id });
};



export default controller;
