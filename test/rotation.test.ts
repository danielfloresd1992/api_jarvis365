import test from 'node:test';
import assert from 'node:assert/strict';
import { rotationValidate, rotationQueryValidate, rotationTargetValidate, dayToDate, MAX_RANGE_DAYS, SHIFTS, ROTATION_STATUSES, syncValidate, rotationRemoveValidate, editableValidate } from '../src/apiServises/rotation/rotation.schema.js';
import { applyEdit, correctTouchManager, correctTouchTime, targetOf, isTakeOutTable, rotationEvent, ROTATION_METHODS, PEOPLE, addTouchTo, removeTouchFrom, abandonedOf, operationalDaysOf, syncOutcome, applySync, SYNC_ACTIONS, rotationSyncEvent } from '../src/apiServises/rotation/rotation.lib.js';
import { LOCKED_CODE, closedShiftsOf, createProblem, openRemovalProblem, shiftEditProblem, holdClosedShift, blankOf } from '../src/apiServises/rotation/shiftLock.lib.js';
import RotationModel from '../src/apiServises/rotation/rotation.model.js';
import { operationalDateOf } from '../src/apiServises/dvrFailure/dvrFailure.lib.ts';

// ══════════════════════════════════════════════════════════════════════
// EL CICLO DE LA ROTACIÓN: lo que entra y cómo se pide por fechas
// ══════════════════════════════════════════════════════════════════════
// Lo que se prueba es lo que no se ve desde fuera hasta que los datos no cuadran:
// que el autor no se pueda mandar en el body, que una hora mal escrita se rechace
// en vez de guardarse, y que el rango de fechas caiga en los mismos días que
// guarda el modelo.

const OPC = { abortEarly: false, stripUnknown: true };
const ID = '507f1f77bcf86cd799439011';

const ROTACION = {
    establishment: ID,
    clientId: '0414fbd2-da42-4c41-829c-f21dd4271d23',
    date: '2026-10-11T14:02:10.000Z',
    tableNumber: '30',
    hourOccupies: '10:09:12',
    process: [{ ticketNumber: '118', dishType: 'PF', orderTaking: '10:05:10', markedReadyOnTablet: '10:19:40' }],
    touch: [{ ref: ID, name: 'Daylin Acosta', hourTouch: '10:03:07', createdAt: '2026-10-11T14:03:07.412Z' }],
};


test('una rotación completa pasa, con los campos que faltan en su valor por defecto', async () => {
    const valida = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(valida.tableNumber, '30');
    assert.equal(valida.breakUp, '');
    assert.equal(valida.process[0].dishDelivery, '');
    assert.equal(valida.touch[0].name, 'Daylin Acosta');
});

test('el autor no se puede mandar en el body: sale de la sesión', async () => {
    const valida = await rotationValidate.validate({ ...ROTACION, createdBy: ID, operationalDate: '2020-01-01' }, OPC);
    assert.equal('createdBy' in valida, false);
    assert.equal('operationalDate' in valida, false);
});

test('un toque sin gerente de Manager (botón de las cantidades) pasa con ref null', async () => {
    const valida = await rotationValidate.validate({ ...ROTACION, touch: [{ ref: null, name: 'G1', hourTouch: '10:03:07' }] }, OPC);
    assert.equal(valida.touch[0].ref, null);
    assert.equal(valida.touch[0].createdAt, null);
});

test('rechaza una hora mal escrita, sin mesa, o un establecimiento que no es ObjectId', async () => {
    await assert.rejects(rotationValidate.validate({ ...ROTACION, hourOccupies: '25:00:00' }, OPC), /HH:MM:SS/);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, process: [{ orderTaking: '10:5' }] }, OPC), /HH:MM:SS/);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, tableNumber: '  ' }, OPC), /número de mesa/);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, establishment: 'local-30' }, OPC), /ObjectId/);
});


test('la consulta por fechas: un día, o un rango con los dos extremos incluidos', async () => {
    const unDia = await rotationQueryValidate.validate({ establishment: ID, from: '2026-10-11' }, OPC);
    assert.equal(unDia.from, '2026-10-11');
    assert.equal(unDia.to, undefined);   // el controlador lo toma como `from`

    const rango = await rotationQueryValidate.validate({ establishment: ID, from: '2026-10-01', to: '2026-10-11' }, OPC);
    assert.equal(rango.to, '2026-10-11');
});

test('la consulta por fechas acepta el establecimiento por su nombre, en vez de su id', async () => {
    const porNombre = await rotationQueryValidate.validate({ name: ' Bucare ', from: '2026-10-11' }, OPC);
    assert.equal(porNombre.name, 'Bucare');
    assert.equal(porNombre.establishment, undefined);
});

test('la consulta rechaza días que no existen, un rango al revés y uno demasiado largo', async () => {
    await assert.rejects(rotationQueryValidate.validate({ establishment: ID, from: '2026-02-30' }, OPC), /from/);
    await assert.rejects(rotationQueryValidate.validate({ establishment: ID, from: '11-10-2026' }, OPC), /from/);
    await assert.rejects(rotationQueryValidate.validate({ establishment: ID, from: '2026-10-11', to: '2026-10-01' }, OPC), /rango/);
    await assert.rejects(rotationQueryValidate.validate({ establishment: ID, from: '2026-01-01', to: '2026-12-31' }, OPC), new RegExp(String(MAX_RANGE_DAYS)));
    await assert.rejects(rotationQueryValidate.validate({ from: '2026-10-11' }, OPC), /establecimiento/);
});

test('el día pedido es el mismo que guarda el modelo: una mesa de las 02:00 es del día anterior', () => {
    // 14:02 en Caracas del 11 → día operativo 11; 02:30 en Caracas del 12 → todavía el 11
    assert.deepEqual(operationalDateOf('2026-10-11T18:02:00.000Z'), dayToDate('2026-10-11'));
    assert.deepEqual(operationalDateOf('2026-10-12T06:30:00.000Z'), dayToDate('2026-10-11'));
});


test('el modelo: referencias, autor inmutable y la misma rotación una sola vez por establecimiento', () => {
    const esquema = RotationModel.schema;
    assert.equal(esquema.path('establishment').options.ref, 'Local');
    assert.equal(esquema.path('createdBy').options.ref, 'user');
    assert.equal(esquema.path('createdBy').options.immutable, true);
    assert.equal(esquema.path('touch').schema.path('ref').options.ref, 'Manager');

    const unico = esquema.indexes().find(([campos]) => campos.establishment === 1 && campos.clientId === 1);
    assert.ok(unico, 'falta el índice de establishment + clientId');
    assert.equal(unico[1].unique, true);
});

test('los cambios: nacen vacíos, no se mandan en el body, y procesos y toques tienen _id para señalarlos', async () => {
    const valida = await rotationValidate.validate({ ...ROTACION, changes: [{ user: ID, property: 'tableNumber' }] }, OPC);
    assert.equal('changes' in valida, false);

    const rotacion = new RotationModel({ ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID });
    assert.deepEqual(rotacion.changes.toObject(), []);
    assert.ok(rotacion.process[0]._id, 'el proceso no tiene _id');
    assert.ok(rotacion.touch[0]._id, 'el toque no tiene _id');

    const cambio = RotationModel.schema.path('changes').schema;
    assert.equal(cambio.path('user').options.ref, 'user');
    assert.deepEqual(Object.keys(cambio.paths).sort(), ['changedAt', 'newValue', 'oldValue', 'property', 'target', 'user']);
});



// ── PUT /rotation/id=:id — corregir lo guardado (applyEdit, sin Mongo) ──

const OTRO = '507f1f77bcf86cd799439022';

// guardada = «una rotación como la que devuelve findOne»: un documento de Mongoose, con _id en sus procesos y toques
const guardada = async () => {
    const valida = await rotationValidate.validate(ROTACION, OPC);
    return new RotationModel({ ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID });
};


test('corregir la rotación: cambia la propiedad y anota quién, en qué, y el antes y el después', async () => {
    const rotacion = await guardada();
    const cambios = await applyEdit(rotacion, String(rotacion._id), { tableNumber: ' 33 ', hourOccupies: '10:09:12' }, OTRO);

    assert.equal(rotacion.tableNumber, '33');
    assert.equal(cambios.length, 1, 'Ocupa no cambió: no se anota');
    assert.equal(rotacion.changes.length, 1);

    const linea = rotacion.changes[0];
    assert.equal(String(linea.user), OTRO);
    assert.equal(String(linea.target), String(rotacion._id));
    assert.equal(linea.property, 'tableNumber');
    assert.equal(linea.oldValue, '30');
    assert.equal(linea.newValue, '33');
    assert.ok(linea.changedAt instanceof Date);
});

test('corregir un proceso o un toque por su _id, sin tocar lo demás', async () => {
    const rotacion = await guardada();
    const proceso = rotacion.process[0];
    const toque = rotacion.touch[0];

    await applyEdit(rotacion, String(proceso._id), { dishDelivery: '10:59:00', dishType: 'POSTRE' }, OTRO);
    await applyEdit(rotacion, String(toque._id), { hourTouch: '10:45:00' }, OTRO);

    assert.equal(proceso.dishDelivery, '10:59:00');
    assert.equal(proceso.dishType, 'POSTRE');
    assert.equal(proceso.ticketNumber, '118', 'lo que no se mandó sigue igual');
    assert.equal(toque.hourTouch, '10:45:00');
    assert.deepEqual(rotacion.changes.map(linea => [linea.property, linea.oldValue, linea.newValue]), [
        ['dishDelivery', '', '10:59:00'],
        ['dishType', 'PF', 'POSTRE'],
        ['hourTouch', '10:03:07', '10:45:00'],
    ]);
    assert.equal(String(rotacion.changes[2].target), String(toque._id));
});

test('lo que identifica no se corrige: el local, el clientId, la fecha, el gerente y el momento del toque', async () => {
    const rotacion = await guardada();
    const local = String(rotacion.establishment);
    await applyEdit(rotacion, String(rotacion._id), { establishment: OTRO, clientId: 'otro', tableNumber: '31' }, OTRO);
    assert.equal(String(rotacion.establishment), local);
    assert.equal(rotacion.clientId, ROTACION.clientId);
    assert.deepEqual(rotacion.changes.map(linea => linea.property), ['tableNumber']);

    const toque = rotacion.touch[0];
    await assert.rejects(applyEdit(rotacion, String(toque._id), { ref: OTRO, createdAt: '2020-01-01' }, OTRO), /nada que corregir/);
    assert.equal(String(toque.ref), ID);
});

test('rechaza un valor que no vale, un body sin nada que corregir, la mesa vacía y un id ajeno', async () => {
    const rotacion = await guardada();
    await assert.rejects(applyEdit(rotacion, String(rotacion._id), { hourOccupies: '25:00:00' }, OTRO), /HH:MM:SS/);
    await assert.rejects(applyEdit(rotacion, String(rotacion._id), { tableNumber: '   ' }, OTRO), /número de mesa/);
    await assert.rejects(applyEdit(rotacion, String(rotacion._id), {}, OTRO), /nada que corregir/);
    await assert.rejects(applyEdit(rotacion, OTRO, { tableNumber: '31' }, OTRO), /no es de esta rotación/);
    assert.equal(rotacion.changes.length, 0, 'nada rechazado deja rastro');

    assert.equal(targetOf(rotacion, OTRO), null);
    await assert.rejects(rotationTargetValidate.validate('mesa-30'), /ObjectId/);
});


test('pedido para llevar: la mesa con «#» delante es un ticket, no una mesa', () => {
    assert.equal(isTakeOutTable('#110'), true);
    assert.equal(isTakeOutTable(' #110 '), true);
    assert.equal(isTakeOutTable('33'), false);
    assert.equal(isTakeOutTable('B7'), false);
    assert.equal(isTakeOutTable(''), false);
    assert.equal(isTakeOutTable(undefined), false);
});

test('takeOut sale de la mesa al validar: no se manda, y no puede contradecirla', async () => {
    const paraLlevar = await rotationValidate.validate({ ...ROTACION, tableNumber: '#110', hourOccupies: '' }, OPC);
    const rotacion = new RotationModel({ ...paraLlevar, operationalDate: operationalDateOf(paraLlevar.date), createdBy: ID });
    assert.equal(rotacion.takeOut, false, 'nace en false');
    await rotacion.validate();
    assert.equal(rotacion.takeOut, true);

    const mentirosa = new RotationModel({ ...paraLlevar, tableNumber: '30', takeOut: true, operationalDate: operationalDateOf(paraLlevar.date), createdBy: ID });
    await mentirosa.validate();
    assert.equal(mentirosa.takeOut, false, 'una mesa de verdad no es para llevar aunque el body diga que sí');

    const valida = await rotationValidate.validate({ ...ROTACION, takeOut: true }, OPC);
    assert.equal('takeOut' in valida, false, 'el body no lo trae: lo decide la mesa');
});

test('corregir la mesa cambia takeOut con ella', async () => {
    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion._id), { tableNumber: '#110' }, OTRO);
    await rotacion.validate();
    assert.equal(rotacion.takeOut, true);

    await applyEdit(rotacion, String(rotacion._id), { tableNumber: '28' }, OTRO);
    await rotacion.validate();
    assert.equal(rotacion.takeOut, false);
});

test('el aviso en vivo: un evento por local y por método, con las personas del GET', () => {
    assert.deepEqual(ROTATION_METHODS, ['post', 'put']);
    assert.equal(rotationEvent('post', 'Francisca Doral'), 'Francisca Doral-post');
    assert.equal(rotationEvent('put', 'Francisca Doral'), 'Francisca Doral-put');
    assert.deepEqual(PEOPLE.map(person => person.path), ['createdBy', 'updatedBy', 'changes.user', 'abandoned.savedBy']);
});

test('añadir un toque a una rotación guardada: con su _id, su momento y su línea en los cambios', async () => {
    const rotacion = await guardada();
    const toque = await addTouchTo(rotacion, { ref: ID, name: 'Daniel Flores', hourTouch: '10:45:00', createdBy: OTRO }, OTRO);

    assert.equal(rotacion.touch.length, 2);
    assert.ok(toque._id, 'nace con _id, para poder corregirlo o quitarlo');
    assert.ok(toque.createdAt instanceof Date, 'sin createdAt se toma ahora');
    assert.deepEqual(rotacion.changes.map(linea => [linea.property, linea.oldValue, linea.newValue, String(linea.target)]), [
        ['touch', null, 'Daniel Flores · 10:45:00', String(toque._id)],
    ]);
});

test('no se añade un toque sin hora, ni a un pedido para llevar', async () => {
    const rotacion = await guardada();
    await assert.rejects(addTouchTo(rotacion, { name: 'Daniel Flores' }, OTRO), /hora del toque/);
    await assert.rejects(addTouchTo(rotacion, { name: 'Daniel Flores', hourTouch: '25:00:00' }, OTRO), /HH:MM:SS/);

    rotacion.tableNumber = '#110';
    await assert.rejects(addTouchTo(rotacion, { name: 'Daniel Flores', hourTouch: '10:45:00' }, OTRO), /para llevar/);
    assert.equal(rotacion.touch.length, 1);
    assert.equal(rotacion.changes.length, 0, 'nada rechazado deja rastro');
});

test('quitar un toque: sale de la lista y deja su línea en los cambios; uno ajeno no se quita', async () => {
    const rotacion = await guardada();
    const toque = rotacion.touch[0];

    assert.throws(() => removeTouchFrom(rotacion, OTRO, OTRO), /no es de esta rotación/);
    assert.equal(rotacion.changes.length, 0);

    removeTouchFrom(rotacion, String(toque._id), OTRO);
    assert.equal(rotacion.touch.length, 0);
    assert.deepEqual(rotacion.changes.map(linea => [linea.property, linea.oldValue, linea.newValue, String(linea.target)]), [
        ['touch', 'Daylin Acosta · 10:03:07', null, String(toque._id)],
    ]);
});

test('el turno: solo «day» o «night», y sin mandarlo queda en null', async () => {
    assert.deepEqual(SHIFTS, ['day', 'night']);

    assert.equal((await rotationValidate.validate({ ...ROTACION, shift: 'day' }, OPC)).shift, 'day');
    assert.equal((await rotationValidate.validate({ ...ROTACION, shift: 'night' }, OPC)).shift, 'night');
    assert.equal((await rotationValidate.validate(ROTACION, OPC)).shift, null, 'sin mandarlo');
    assert.equal((await rotationValidate.validate({ ...ROTACION, shift: null }, OPC)).shift, null);

    for (const malo of ['nigth', 'Day', 'tarde', '']) {
        await assert.rejects(rotationValidate.validate({ ...ROTACION, shift: malo }, OPC), /turno solo puede ser/, JSON.stringify(malo));
    }
});

test('el turno en el modelo: el enum rechaza lo que no sea day o night, y se corrige con el PUT', async () => {
    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };

    const sinTurno = new RotationModel(base);
    assert.equal(sinTurno.shift, null);
    await sinTurno.validate();

    await new RotationModel({ ...base, shift: 'night' }).validate();
    await assert.rejects(new RotationModel({ ...base, shift: 'nigth' }).validate(), /shift/);

    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion._id), { shift: 'night' }, OTRO);
    assert.equal(rotacion.shift, 'night');
    assert.deepEqual(rotacion.changes.map(linea => [linea.property, linea.oldValue, linea.newValue]), [['shift', null, 'night']]);
    await assert.rejects(applyEdit(rotacion, String(rotacion._id), { shift: 'tarde' }, OTRO), /turno solo puede ser/);
});

test('recovered: una marca de la rotación y de cada toque, false si no se manda', async () => {
    const sinMarca = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinMarca.recovered, false, 'la rotación, sin mandarla');
    assert.equal(sinMarca.touch[0].recovered, false, 'el toque, sin mandarla');

    const conMarca = await rotationValidate.validate({ ...ROTACION, recovered: true, touch: [{ ...ROTACION.touch[0], recovered: true }] }, OPC);
    assert.equal(conMarca.recovered, true);
    assert.equal(conMarca.touch[0].recovered, true);

    await assert.rejects(rotationValidate.validate({ ...ROTACION, recovered: 'quizás' }, OPC), /recovered» de la rotación/);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, touch: [{ ...ROTACION.touch[0], recovered: 'quizás' }] }, OPC), /recovered» del toque/);
});

test('recovered en el modelo: nace en false, se guarda, y se corrige con el PUT en la rotación y en el toque', async () => {
    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };

    const { recovered, touch, ...sinMarcas } = base;
    const vieja = new RotationModel({ ...sinMarcas, touch: touch.map(({ recovered: marca, ...resto }) => resto) });
    assert.equal(vieja.recovered, false, 'una rotación que llega sin el campo');
    assert.equal(vieja.touch[0].recovered, false, 'un toque que llega sin el campo');

    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion._id), { recovered: true }, OTRO);
    assert.equal(rotacion.recovered, true);

    const toque = rotacion.touch[0];
    await applyEdit(rotacion, String(toque._id), { recovered: true }, OTRO);
    assert.equal(rotacion.touch[0].recovered, true);
    assert.deepEqual(rotacion.changes.map(linea => [linea.property, linea.oldValue, linea.newValue]), [['recovered', false, true], ['recovered', false, true]]);

    const nuevo = await addTouchTo(rotacion, { name: 'G1', hourTouch: '10:50:00', recovered: true }, OTRO);
    assert.equal(nuevo.recovered, true, 'un toque añadido después también la lleva');
});

test('hourTouchFinish: la hora de fin del toque, se guarda, se valida y se corrige con el PUT', async () => {
    const sinFin = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinFin.touch[0].hourTouchFinish, '', 'sin mandarla, vacía');

    const conFin = await rotationValidate.validate({ ...ROTACION, touch: [{ ...ROTACION.touch[0], hourTouchFinish: '10:31:15' }] }, OPC);
    assert.equal(conFin.touch[0].hourTouchFinish, '10:31:15');
    await assert.rejects(rotationValidate.validate({ ...ROTACION, touch: [{ ...ROTACION.touch[0], hourTouchFinish: '25:00:00' }] }, OPC), /HH:MM:SS/);

    const base = { ...conFin, operationalDate: operationalDateOf(conFin.date), createdBy: ID };
    assert.equal(new RotationModel(base).touch[0].hourTouchFinish, '10:31:15', 'el modelo la guarda');

    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion.touch[0]._id), { hourTouchFinish: '10:32:00' }, OTRO);
    assert.equal(rotacion.touch[0].hourTouchFinish, '10:32:00', 'se corrige con el PUT');

    const nuevo = await addTouchTo(rotacion, { name: 'G1', hourTouch: '10:50:00', hourTouchFinish: '10:50:40' }, OTRO);
    assert.equal(nuevo.hourTouchFinish, '10:50:40', 'un toque añadido después también la lleva');
});

test('las demoras reportadas: firstAttentionDelay y cleaningDelay referencian Noveltie y nacen en null', async () => {
    for (const campo of ['firstAttentionDelay', 'cleaningDelay']) {
        const ruta = RotationModel.schema.path(campo);
        assert.equal(ruta.instance.toLowerCase(), 'objectid', campo);   //  Mongoose 6 lo llama 'ObjectID'
        assert.equal(ruta.options.ref, 'Noveltie', campo);
    }

    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };

    const sinDemoras = new RotationModel(base);
    assert.equal(sinDemoras.firstAttentionDelay, null);
    assert.equal(sinDemoras.cleaningDelay, null);
    await sinDemoras.validate();

    const conDemoras = new RotationModel({ ...base, firstAttentionDelay: ID, cleaningDelay: OTRO });
    await conDemoras.validate();
    assert.equal(String(conDemoras.firstAttentionDelay), ID);
    assert.equal(String(conDemoras.cleaningDelay), OTRO);
    await assert.rejects(new RotationModel({ ...base, cleaningDelay: 'no-es-un-id' }).validate(), /cleaningDelay/);

    //  El POST las acepta (las apunta Jarvis-express365 al enviar la alerta), sin mandarlas son null, y un id falso no pasa
    const mandadas = await rotationValidate.validate({ ...ROTACION, firstAttentionDelay: ID, cleaningDelay: OTRO }, OPC);
    assert.equal(mandadas.firstAttentionDelay, ID);
    assert.equal(mandadas.cleaningDelay, OTRO);
    const sinMandar = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinMandar.firstAttentionDelay, null);
    assert.equal(sinMandar.cleaningDelay, null);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, cleaningDelay: 'novedad-12' }, OPC), /demora de limpieza/);

    //  Y se corrigen con el PUT, con su línea en los cambios
    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion._id), { firstAttentionDelay: ID }, OTRO);
    assert.equal(String(rotacion.firstAttentionDelay), ID);
    assert.deepEqual(rotacion.changes.map(linea => linea.property), ['firstAttentionDelay']);
});

test('los avisos: firstAttentionWarning y cleaningWarning referencian Noveltie y nacen en null, como las demoras', async () => {
    for (const campo of ['firstAttentionWarning', 'cleaningWarning']) {
        const ruta = RotationModel.schema.path(campo);
        assert.equal(ruta.instance.toLowerCase(), 'objectid', campo);
        assert.equal(ruta.options.ref, 'Noveltie', campo);
    }

    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };

    const sinAvisos = new RotationModel(base);
    assert.equal(sinAvisos.firstAttentionWarning, null);
    assert.equal(sinAvisos.cleaningWarning, null);
    await sinAvisos.validate();

    const conAvisos = new RotationModel({ ...base, firstAttentionWarning: ID, cleaningWarning: OTRO });
    await conAvisos.validate();
    assert.equal(String(conAvisos.firstAttentionWarning), ID);
    assert.equal(String(conAvisos.cleaningWarning), OTRO);
    await assert.rejects(new RotationModel({ ...base, cleaningWarning: 'no-es-un-id' }).validate(), /cleaningWarning/);

    //  El POST los acepta (los apunta Jarvis-express365 al enviar el aviso), sin mandarlos son null, y un id falso no pasa
    const mandados = await rotationValidate.validate({ ...ROTACION, firstAttentionWarning: ID, cleaningWarning: OTRO }, OPC);
    assert.equal(mandados.firstAttentionWarning, ID);
    assert.equal(mandados.cleaningWarning, OTRO);
    const sinMandar = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinMandar.firstAttentionWarning, null);
    assert.equal(sinMandar.cleaningWarning, null);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, firstAttentionWarning: 'aviso-3' }, OPC), /aviso de primera atención/);

    //  Un aviso no es una demora: cada uno va a su propiedad
    const ambos = await rotationValidate.validate({ ...ROTACION, firstAttentionDelay: ID, firstAttentionWarning: OTRO }, OPC);
    assert.equal(ambos.firstAttentionDelay, ID);
    assert.equal(ambos.firstAttentionWarning, OTRO);

    //  Y se corrigen con el PUT, con su línea en los cambios
    const rotacion = await guardada();
    await applyEdit(rotacion, String(rotacion._id), { cleaningWarning: ID }, OTRO);
    assert.equal(String(rotacion.cleaningWarning), ID);
    assert.deepEqual(rotacion.changes.map(linea => linea.property), ['cleaningWarning']);
});

test('la demora de preparación: preparationDelay del proceso referencia Noveltie, nace en null y se corrige con el PUT', async () => {
    const ruta = RotationModel.schema.path('process').schema.path('preparationDelay');
    assert.equal(ruta.instance.toLowerCase(), 'objectid');
    assert.equal(ruta.options.ref, 'Noveltie');

    //  Sin mandarla, null; mandada, se queda; un id falso no pasa
    const sinMandar = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinMandar.process[0].preparationDelay, null);
    const conDemora = { ...ROTACION, process: [{ ...ROTACION.process[0], preparationDelay: ID }] };
    const mandada = await rotationValidate.validate(conDemora, OPC);
    assert.equal(mandada.process[0].preparationDelay, ID);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, process: [{ ...ROTACION.process[0], preparationDelay: 'demora-1' }] }, OPC), /demora de preparación/);

    //  En el modelo
    const base = { ...sinMandar, operationalDate: operationalDateOf(sinMandar.date), createdBy: ID };
    const nueva = new RotationModel(base);
    assert.equal(nueva.process[0].preparationDelay, null);
    await nueva.validate();

    //  Y se corrige con el PUT del proceso, con su línea en los cambios
    const rotacion = await guardada();
    const proceso = rotacion.process[0];
    await applyEdit(rotacion, String(proceso._id), { preparationDelay: OTRO }, OTRO);
    assert.equal(String(rotacion.process[0].preparationDelay), OTRO);
    assert.deepEqual(rotacion.changes.map(linea => linea.property), ['preparationDelay']);
});

test('«marcada antes de estar listo»: earlyMarkDelay del proceso referencia Noveltie, nace en null y se corrige con el PUT', async () => {
    const ruta = RotationModel.schema.path('process').schema.path('earlyMarkDelay');
    assert.equal(ruta.instance.toLowerCase(), 'objectid');
    assert.equal(ruta.options.ref, 'Noveltie');

    //  Sin mandarla, null; mandada, se queda (y no toca la de preparación); un id falso no pasa
    const sinMandar = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinMandar.process[0].earlyMarkDelay, null);
    const conMarca = { ...ROTACION, process: [{ ...ROTACION.process[0], earlyMarkDelay: ID }] };
    const mandada = await rotationValidate.validate(conMarca, OPC);
    assert.equal(mandada.process[0].earlyMarkDelay, ID);
    assert.equal(mandada.process[0].preparationDelay, null);
    await assert.rejects(rotationValidate.validate({ ...ROTACION, process: [{ ...ROTACION.process[0], earlyMarkDelay: 'marca-1' }] }, OPC), /Marcada antes de estar listo/);

    //  En el modelo
    const base = { ...sinMandar, operationalDate: operationalDateOf(sinMandar.date), createdBy: ID };
    const nueva = new RotationModel(base);
    assert.equal(nueva.process[0].earlyMarkDelay, null);
    await nueva.validate();

    //  Y se corrige con el PUT del proceso, con su línea en los cambios
    const rotacion = await guardada();
    const proceso = rotacion.process[0];
    await applyEdit(rotacion, String(proceso._id), { earlyMarkDelay: OTRO }, OTRO);
    assert.equal(String(rotacion.process[0].earlyMarkDelay), OTRO);
    assert.deepEqual(rotacion.changes.map(linea => linea.property), ['earlyMarkDelay']);
});

// marcar = «la marca de una rotación que empezó en 'cuando' y se guarda en 'ahora'», como la calcula el POST
const marcar = (cuando, ahora) => abandonedOf({ operationalDate: operationalDateOf(cuando), savedOperationalDate: operationalDateOf(ahora), savedBy: ID, savedAt: ahora });

test('abandonedOf: la marca de una rotación guardada fuera de su día operativo, calculada por el servidor', () => {
    //  El día operativo va de 08:00 a 07:00 en Caracas (UTC-4): las 19:00 del 16 de octubre son las 23:00 UTC
    const del16 = new Date('2026-10-16T23:00:00.000Z');

    //  Guardada el mismo día operativo, también de madrugada (las 02:00 del 17 aún son del 16): no se marca
    assert.equal(marcar(del16, new Date('2026-10-17T00:30:00.000Z')), null);
    assert.equal(marcar(del16, new Date('2026-10-17T06:00:00.000Z')), null);

    //  Guardada cinco días después
    const tarde = new Date('2026-10-21T23:04:12.000Z');
    const marca = marcar(del16, tarde);
    assert.equal(marca.operationalDate.toISOString(), '2026-10-16T00:00:00.000Z');
    assert.equal(marca.savedOperationalDate.toISOString(), '2026-10-21T00:00:00.000Z');
    assert.equal(marca.daysLate, 5);
    assert.equal(marca.savedAt, tarde);
    assert.equal(marca.savedBy, ID);

    //  A las 08:00 del 17 ya es otro día operativo: un día tarde
    assert.equal(marcar(del16, new Date('2026-10-17T12:00:00.000Z')).daysLate, 1);

    //  Una rotación con fecha del futuro (un reloj mal puesto) no se marca
    assert.equal(marcar(new Date('2026-10-25T23:00:00.000Z'), tarde), null);
});

test('abandoned en el modelo: nace en null, guarda la marca entera y el body no la puede traer', async () => {
    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };

    const aTiempo = new RotationModel(base);
    assert.equal(aTiempo.abandoned, null);
    await aTiempo.validate();

    const marca = marcar(new Date('2026-10-16T23:00:00.000Z'), new Date('2026-10-21T23:04:12.000Z'));
    const tarde = new RotationModel({ ...base, abandoned: marca });
    await tarde.validate();
    assert.equal(tarde.abandoned.daysLate, 5);
    assert.equal(String(tarde.abandoned.savedBy), ID);
    await assert.rejects(new RotationModel({ ...base, abandoned: { ...marca, daysLate: 0 } }).validate(), /daysLate/);

    //  El body no la trae: el esquema del POST no la tiene, y stripUnknown la quita
    const mandada = await rotationValidate.validate({ ...ROTACION, abandoned: marca }, OPC);
    assert.equal('abandoned' in mandada, false);

    //  Ni el PUT la corrige
    const rotacion = await guardada();
    await assert.rejects(applyEdit(rotacion, String(rotacion._id), { abandoned: marca }, OTRO), /No hay nada que corregir/);
});



// ══════════════════════════════════════════════════════════════════════
// MESAS EN VIVO: la rotación abierta que se sube mientras se trabaja
// ══════════════════════════════════════════════════════════════════════

const CAMBIO = '2026-10-11T14:05:00.000Z';
const ABIERTA = {
    ...ROTACION,
    status: 'open',
    clientUpdatedAt: CAMBIO,
    process: [{ ...ROTACION.process[0], clientId: 'p-1', key: 'tk-118·pf', edited: ['dishType'] }],
    touch: [{ ...ROTACION.touch[0], clientId: 't-1' }],
};


test('la subida de Mesas: abierta si no se dice, con los ids de cliente de procesos y toques, y sin autor en el body', async () => {
    assert.deepEqual(ROTATION_STATUSES, ['open', 'closed']);

    const sinEstado = await syncValidate.validate(ROTACION, OPC);
    assert.equal(sinEstado.status, 'open');
    assert.equal(sinEstado.clientUpdatedAt, null);

    const valida = await syncValidate.validate({ ...ABIERTA, createdBy: ID, updatedBy: ID }, OPC);
    assert.equal(valida.status, 'open');
    assert.equal(valida.clientUpdatedAt.toISOString(), CAMBIO);
    assert.equal(valida.process[0].clientId, 'p-1');
    assert.equal(valida.process[0].key, 'tk-118·pf');
    assert.deepEqual(valida.process[0].edited, ['dishType']);
    assert.equal(valida.touch[0].clientId, 't-1');
    assert.equal('createdBy' in valida, false);
    assert.equal('updatedBy' in valida, false);

    assert.equal((await syncValidate.validate({ ...ABIERTA, status: 'closed' }, OPC)).status, 'closed');
    await assert.rejects(syncValidate.validate({ ...ABIERTA, status: 'pendiente' }, OPC), /El estado solo puede ser/);
});


test('los ids de cliente, el pedido de la tablet y lo corregido a mano no se corrigen con el PUT', () => {
    for (const campo of ['clientId', 'key', 'edited']) assert.equal(campo in editableValidate.process.fields, false, campo);
    assert.equal('clientId' in editableValidate.touch.fields, false);
    assert.equal('ticketNumber' in editableValidate.process.fields, true);
});


test('la consulta separa Mesas de Registros: sin status, las guardadas; con status=open, las abiertas y sin fechas', async () => {
    const guardadas = await rotationQueryValidate.validate({ establishment: ID, from: '2026-10-11' }, OPC);
    assert.equal(guardadas.status, 'closed');

    const abiertas = await rotationQueryValidate.validate({ establishment: ID, status: 'open' }, OPC);
    assert.equal(abiertas.status, 'open');
    assert.equal(abiertas.from, undefined);

    await assert.rejects(rotationQueryValidate.validate({ establishment: ID }, OPC), /Falta la fecha «from»/);
    await assert.rejects(rotationQueryValidate.validate({ establishment: ID, status: 'todas', from: '2026-10-11' }, OPC), /El estado solo puede ser/);
});


test('syncOutcome: crear, reemplazar, o no tocar la más nueva, la repetida y la ya guardada', () => {
    const abierta = { status: 'open', clientUpdatedAt: new Date(CAMBIO) };
    const antes = new Date('2026-10-11T14:00:00.000Z');
    const despues = new Date('2026-10-11T14:10:00.000Z');

    assert.equal(syncOutcome(null, { status: 'open' }), 'create');
    assert.equal(syncOutcome(abierta, { status: 'open', clientUpdatedAt: despues }), 'update');
    assert.equal(syncOutcome(abierta, { status: 'open', clientUpdatedAt: new Date(CAMBIO) }), 'update');
    assert.equal(syncOutcome(abierta, { status: 'open', clientUpdatedAt: antes }), 'stale');
    assert.equal(syncOutcome(abierta, { status: 'closed', clientUpdatedAt: despues }), 'update');
    assert.equal(syncOutcome(abierta, { status: 'open', clientUpdatedAt: null }), 'update');
    assert.equal(syncOutcome({ status: 'open', clientUpdatedAt: null }, { status: 'open', clientUpdatedAt: antes }), 'update');

    assert.equal(syncOutcome({ status: 'closed' }, { status: 'closed' }), 'repeated');
    assert.equal(syncOutcome({ status: 'closed' }, { status: 'open' }), 'closed');
    //  Las de antes de existir el campo están guardadas
    assert.equal(syncOutcome({}, { status: 'open' }), 'closed');
});


test('applySync: reemplaza lo anotado, apunta quién y cuándo, y no toca el autor ni el historial', async () => {
    const dia = operationalDateOf(new Date(ROTACION.date));
    const rotacion = new RotationModel({ establishment: ID, clientId: ABIERTA.clientId, createdBy: ID });

    applySync(rotacion, await syncValidate.validate(ABIERTA, OPC), { userId: OTRO, operationalDate: dia });
    await rotacion.validate();
    assert.equal(rotacion.status, 'open');
    assert.equal(rotacion.tableNumber, '30');
    assert.equal(String(rotacion.createdBy), ID);
    assert.equal(String(rotacion.updatedBy), OTRO);
    assert.equal(rotacion.clientUpdatedAt.toISOString(), CAMBIO);
    assert.equal(rotacion.process[0].clientId, 'p-1');
    assert.equal(rotacion.touch[0].clientId, 't-1');
    assert.equal(rotacion.closedAt, null);
    assert.equal(rotacion.abandoned, null);
    assert.equal(rotacion.changes.length, 0);

    //  La siguiente subida reemplaza la lista de procesos entera
    applySync(rotacion, await syncValidate.validate({ ...ABIERTA, tableNumber: '31', process: [] }, OPC), { userId: ID, operationalDate: dia });
    assert.equal(rotacion.tableNumber, '31');
    assert.equal(rotacion.process.length, 0);
    assert.equal(String(rotacion.updatedBy), ID);

    //  Cerrarla: cuándo, y la marca de abandonada que le toque
    const ahora = new Date('2026-10-12T15:00:00.000Z');
    const marca = abandonedOf({ operationalDate: dia, savedOperationalDate: operationalDateOf(ahora), savedBy: ID, savedAt: ahora });
    applySync(rotacion, await syncValidate.validate({ ...ABIERTA, status: 'closed' }, OPC), { userId: ID, operationalDate: dia, abandoned: marca, now: ahora });
    await rotacion.validate();
    assert.equal(rotacion.status, 'closed');
    assert.equal(rotacion.closedAt.toISOString(), ahora.toISOString());
    assert.equal(rotacion.abandoned.daysLate, 1);
});


test('el estado en el modelo: nace guardada, solo open o closed, y con índice para pedir las abiertas de un local', async () => {
    const esquema = RotationModel.schema;
    assert.equal(esquema.path('updatedBy').options.ref, 'user');
    assert.ok(esquema.indexes().find(([campos]) => campos.establishment === 1 && campos.status === 1), 'falta el índice de establishment + status');

    const valida = await rotationValidate.validate(ROTACION, OPC);
    const base = { ...valida, operationalDate: operationalDateOf(valida.date), createdBy: ID };
    const rotacion = new RotationModel(base);
    assert.equal(rotacion.status, 'closed');
    assert.equal(rotacion.updatedBy, null);
    assert.equal(rotacion.process[0].clientId, '');
    assert.deepEqual([...rotacion.process[0].edited], []);
    assert.equal(rotacion.touch[0].clientId, '');
    await assert.rejects(new RotationModel({ ...base, status: 'borrador' }).validate(), /status/);
});


test('el aviso en vivo de Mesas: un evento por _id de local, para subir y para quitar', async () => {
    assert.deepEqual(SYNC_ACTIONS, ['upsert', 'remove']);
    assert.equal(rotationSyncEvent(ID), `rotation-sync:${ID}`);

    assert.equal((await rotationRemoveValidate.validate({ establishment: ID }, OPC)).establishment, ID);
    await assert.rejects(rotationRemoveValidate.validate({}, OPC), /Falta el establecimiento/);
    await assert.rejects(rotationRemoveValidate.validate({ establishment: 'nada' }, OPC), /ObjectId/);
});



//  ── LOS DÍAS DEL EQUIPO: la rotación trabaja con la hora de Windows (pedido del usuario, 2026-11-14) ──

test('los días del equipo: day y today se aceptan como días AAAA-MM-DD que existen, y sin mandarlos quedan en null', async () => {
    const valida = await rotationValidate.validate({ ...ROTACION, day: '2026-11-14', today: '2026-11-15' }, OPC);
    assert.equal(valida.day, '2026-11-14');
    assert.equal(valida.today, '2026-11-15');

    const sinDias = await rotationValidate.validate(ROTACION, OPC);
    assert.equal(sinDias.day, null);
    assert.equal(sinDias.today, null);

    await assert.rejects(rotationValidate.validate({ ...ROTACION, day: '2026-02-30' }, OPC), /AAAA-MM-DD y existir/);
    await assert.rejects(syncValidate.validate({ ...ROTACION, today: '14/11/2026' }, OPC), /«today»/);
});

test('los días del equipo no se corrigen con el PUT de Registros', () => {
    const fields = Object.keys(editableValidate.rotation.fields);
    assert.equal(fields.includes('day'), false);
    assert.equal(fields.includes('today'), false);
});

test('operationalDaysOf: mandan los días del equipo; sin ellos, los que calcula el servidor', () => {
    const fromDate = dayToDate('2026-11-13');
    const fromNow = dayToDate('2026-11-13');

    //  Un equipo en otra zona horaria: para él ya es el 14, y en Caracas todavía el 13. Vale lo suyo.
    assert.deepEqual(
        operationalDaysOf({ day: '2026-11-14', today: '2026-11-14' }, { fromDate, fromNow }),
        { operationalDate: dayToDate('2026-11-14'), savedOperationalDate: dayToDate('2026-11-14') },
    );

    //  Un Jarvis Express de antes, sin días: los del servidor
    assert.deepEqual(operationalDaysOf({ day: null, today: null }, { fromDate, fromNow }), { operationalDate: fromDate, savedOperationalDate: fromNow });
    assert.deepEqual(operationalDaysOf(undefined, { fromDate, fromNow }), { operationalDate: fromDate, savedOperationalDate: fromNow });
});

test('abandonada según los días del equipo: cerrada en su día no se marca, aunque en Caracas ya fuera el siguiente', () => {
    const enSuDia = operationalDaysOf({ day: '2026-11-13', today: '2026-11-13' }, { fromDate: dayToDate('2026-11-13'), fromNow: dayToDate('2026-11-14') });
    assert.equal(abandonedOf({ ...enSuDia, savedBy: ID }), null);

    const tarde = operationalDaysOf({ day: '2026-11-13', today: '2026-11-15' }, { fromDate: dayToDate('2026-11-13'), fromNow: dayToDate('2026-11-13') });
    assert.equal(abandonedOf({ ...tarde, savedBy: ID }).daysLate, 2);
});

test('applySync no apunta los días del equipo en la rotación: ya están en operationalDate', async () => {
    const rotacion = new RotationModel({ establishment: ID, clientId: ABIERTA.clientId, createdBy: ID });
    applySync(rotacion, await syncValidate.validate({ ...ABIERTA, day: '2026-11-14', today: '2026-11-14' }, OPC), { userId: OTRO, operationalDate: dayToDate('2026-11-14') });
    await rotacion.validate();
    assert.equal(rotacion.operationalDate.toISOString(), '2026-11-14T00:00:00.000Z');
    assert.equal(rotacion.get('day'), undefined);
    assert.equal(rotacion.get('today'), undefined);
});



// ══════════════════════════════════════════════════════════════════════
// EL RESUMEN DEL DÍA DE CADA LOCAL (GET /rotation/summary, el tablero del lobby de Client365)
// ══════════════════════════════════════════════════════════════════════

const DORAL = '637a7ae31a8ed7ed7d7e71e0';
const MIAMI = '637a7b961a8ed7ed7d7e71eb';
const NOVEDAD = '507f1f77bcf86cd799439099';

test('summaryOfRotations cuenta por local en vivo, guardadas, toques y demoras reportadas', async () => {
    const { summaryOfRotations } = await import('../src/apiServises/rotation/rotation.lib.js');
    const filas = summaryOfRotations([
        //  Doral: una abierta con dos toques y demora de primera atención
        { establishment: DORAL, status: 'open', tableNumber: '36', touch: [{}, {}], firstAttentionDelay: NOVEDAD, process: [] },
        //  Doral: una guardada sin toques, con limpieza y dos pedidos con demora de preparación
        { establishment: DORAL, status: 'closed', tableNumber: '22', touch: [], cleaningDelay: NOVEDAD, process: [{ preparationDelay: NOVEDAD }, { preparationDelay: null }, { preparationDelay: NOVEDAD }] },
        //  Doral: un pedido para llevar no cuenta en nada, aunque traiga toques y demoras
        { establishment: DORAL, status: 'closed', tableNumber: '#110', takeOut: true, touch: [{}], firstAttentionDelay: NOVEDAD },
        { establishment: DORAL, status: 'open', tableNumber: '  #111' },
        //  Miami: una guardada con un toque
        { establishment: MIAMI, status: 'closed', tableNumber: '4', touch: [{}] },
    ]);

    const doral = filas.find(fila => fila.establishment === DORAL);
    const miami = filas.find(fila => fila.establishment === MIAMI);
    assert.equal(filas.length, 2);
    assert.deepEqual(doral, {
        establishment: DORAL, live: 1, saved: 1, rotations: 2, firsts: 1, others: 1,
        delays: { attention: 1, cleaning: 1, preparation: 2, total: 4 },
    });
    assert.deepEqual(miami, {
        establishment: MIAMI, live: 0, saved: 1, rotations: 1, firsts: 1, others: 0,
        delays: { attention: 0, cleaning: 0, preparation: 0, total: 0 },
    });
});

test('summaryOfRotations: sin rotaciones no hay filas, y un local solo con pedidos para llevar no aparece', async () => {
    const { summaryOfRotations } = await import('../src/apiServises/rotation/rotation.lib.js');
    assert.deepEqual(summaryOfRotations([]), []);
    assert.deepEqual(summaryOfRotations(undefined), []);
    assert.deepEqual(summaryOfRotations([{ establishment: DORAL, status: 'open', tableNumber: '#5' }]), []);
});

test('el resumen se pide sin día (el de ahora) o con un día que exista', async () => {
    const { rotationSummaryValidate } = await import('../src/apiServises/rotation/rotation.schema.js');
    assert.deepEqual(await rotationSummaryValidate.validate({}, OPC), { scope: 'day' });
    assert.equal((await rotationSummaryValidate.validate({ scope: 'live' }, OPC)).scope, 'live');
    await assert.rejects(rotationSummaryValidate.validate({ scope: 'todo' }, OPC), /alcance/);
    assert.equal((await rotationSummaryValidate.validate({ day: '2026-11-26' }, OPC)).day, '2026-11-26');
    await assert.rejects(rotationSummaryValidate.validate({ day: '2026-02-30' }, OPC), /«day» debe ser un día AAAA-MM-DD que exista/);
    await assert.rejects(rotationSummaryValidate.validate({ day: 'hoy' }, OPC), /«day»/);
});


// ── BORRAR UNA ROTACIÓN GUARDADA: solo quien la guardó, y no si ya se verificó ──

test('removalProblem: solo la borra quien la guardó, con createdBy poblado o no', async () => {
    const { removalProblem, REMOVED_METHOD, rotationEvent: event } = await import('../src/apiServises/rotation/rotation.lib.js');
    const AUTOR = '6650a1b2c3d4e5f6a7b8c9d0';
    const OTRO = '6650a1b2c3d4e5f6a7b8c9d1';
    const guardada = { _id: ID, status: 'closed', createdBy: AUTOR };

    assert.equal(removalProblem(guardada, AUTOR), null);
    assert.equal(removalProblem({ ...guardada, createdBy: { _id: AUTOR, name: 'Humberto' } }, AUTOR), null);
    //  Las de antes de existir `status` cuentan como guardadas
    assert.equal(removalProblem({ _id: ID, createdBy: AUTOR }, AUTOR), null);

    assert.deepEqual(removalProblem(guardada, OTRO), { status: 403, message: 'Solo quien guardó la rotación puede borrarla' });
    assert.equal(removalProblem({ ...guardada, createdBy: null }, AUTOR).status, 403);
    assert.equal(removalProblem(guardada, undefined).status, 403);

    //  El aviso en vivo es '<local>-delete', con el mismo armado que los demás
    assert.equal(event(REMOVED_METHOD, 'Francisca Doral'), 'Francisca Doral-delete');
});

test('removalProblem: una abierta es de Mesas, y una que la verificación ya tocó no se borra', async () => {
    const { removalProblem } = await import('../src/apiServises/rotation/rotation.lib.js');
    const AUTOR = '6650a1b2c3d4e5f6a7b8c9d0';
    const guardada = { _id: ID, status: 'closed', createdBy: AUTOR };
    const entrada = { rotation: ID, origin: 'operator', first: null, second: null, touches: [] };
    const otraRotacion = { ...entrada, rotation: '6650a1b2c3d4e5f6a7b8c9ff', first: { status: 'confirmed' } };

    assert.equal(removalProblem({ ...guardada, status: 'open' }, AUTOR).status, 409);

    //  En una verificación sin revisarla todavía: se puede (el controlador la saca también de ella)
    assert.equal(removalProblem(guardada, AUTOR, { rotations: [entrada, otraRotacion], firstClosedAt: null }), null);
    //  Revisada en la primera o en la segunda, recuperada por la verificación, o con la verificación ya cerrada: no
    const verificada = /ya se verificó en Client365/;
    assert.match(removalProblem(guardada, AUTOR, { rotations: [{ ...entrada, first: { status: 'confirmed' } }] }).message, verificada);
    assert.match(removalProblem(guardada, AUTOR, { rotations: [{ ...entrada, second: { status: 'notFound' } }] }).message, verificada);
    assert.match(removalProblem(guardada, AUTOR, { rotations: [{ ...entrada, origin: 'verification' }] }).message, verificada);
    assert.equal(removalProblem(guardada, AUTOR, { rotations: [entrada], firstClosedAt: new Date() }).status, 409);
    //  La entrada con la rotación poblada también se reconoce
    assert.equal(removalProblem(guardada, AUTOR, { rotations: [{ ...entrada, rotation: { _id: ID }, first: { status: 'confirmed' } }] }).status, 409);
    //  Quien no la guardó oye 403 antes que nada: no se le dice si está verificada
    assert.equal(removalProblem(guardada, '6650a1b2c3d4e5f6a7b8c9d1', { rotations: [{ ...entrada, first: { status: 'confirmed' } }] }).status, 403);
});


// ── LAS ROTACIONES ABIERTAS TAMBIÉN SE VERIFICAN: sus toques no cambian de _id, y lo que cambia el servidor le llega a Mesas ──

test('applySync conserva el _id de cada proceso y cada toque que vuelve a subir Mesas (por su clientId)', async () => {
    const { keepIds } = await import('../src/apiServises/rotation/rotation.lib.js');
    const dia = operationalDateOf(new Date(ROTACION.date));
    const rotacion = new RotationModel({ establishment: ID, clientId: ABIERTA.clientId, createdBy: ID });

    applySync(rotacion, await syncValidate.validate(ABIERTA, OPC), { userId: OTRO, operationalDate: dia });
    const toque = String(rotacion.touch[0]._id);
    const proceso = String(rotacion.process[0]._id);

    //  La siguiente subida trae el mismo toque (t-1) con otra hora y uno nuevo (t-2): t-1 conserva su _id
    const segundo = { ref: null, name: 'G2', hourTouch: '10:20:00', clientId: 't-2' };
    applySync(rotacion, await syncValidate.validate({ ...ABIERTA, touch: [{ ...ABIERTA.touch[0], hourTouch: '10:04:00' }, segundo] }, OPC), { userId: OTRO, operationalDate: dia });
    await rotacion.validate();
    assert.equal(String(rotacion.touch[0]._id), toque, 'el toque que vuelve conserva su _id');
    assert.equal(rotacion.touch[0].hourTouch, '10:04:00');
    assert.notEqual(String(rotacion.touch[1]._id), toque, 'el nuevo, uno suyo');
    assert.equal(String(rotacion.process[0]._id), proceso, 'el proceso también');

    //  keepIds, suelta: sin clientId no hay con qué emparejar
    const actuales = [{ _id: 'a', clientId: 'x' }, { _id: 'b', clientId: '' }];
    assert.deepEqual(keepIds(actuales, [{ clientId: 'x', name: 'uno' }, { clientId: '', name: 'dos' }, { clientId: 'z' }]), [
        { clientId: 'x', name: 'uno', _id: 'a' }, { clientId: '', name: 'dos' }, { clientId: 'z' },
    ]);
    assert.deepEqual(keepIds(undefined, [{ clientId: 'x' }]), [{ clientId: 'x' }]);
});

test('un toque añadido en el servidor nace con clientId, para que Mesas lo suba con el mismo id', async () => {
    const rotacion = await guardada();
    const toque = await addTouchTo(rotacion, { name: 'G1', hourTouch: '10:50:00', recovered: true }, OTRO);
    assert.match(toque.clientId, /^[0-9a-f-]{36}$/);
    const propio = await addTouchTo(rotacion, { name: 'G1', hourTouch: '10:51:00', clientId: 'mesas-1' }, OTRO);
    assert.equal(propio.clientId, 'mesas-1', 'el que lo trae, lo conserva');
});

test('stampServerChange: una abierta queda como cambiada ahora (después de lo último que se sabe); una guardada, no', async () => {
    const { stampServerChange } = await import('../src/apiServises/rotation/rotation.lib.js');
    const ahora = new Date('2026-11-28T17:00:00.000Z');

    const abierta = { status: 'open', clientUpdatedAt: new Date('2026-11-28T16:00:00.000Z'), updatedBy: ID };
    assert.equal(stampServerChange(abierta, OTRO, ahora), true);
    assert.equal(abierta.clientUpdatedAt.toISOString(), ahora.toISOString());
    assert.equal(abierta.updatedBy, OTRO);

    //  Si Mesas va adelantada (su último cambio es posterior al reloj del servidor), justo después del suyo
    const adelantada = { status: 'open', clientUpdatedAt: new Date('2026-11-28T17:05:00.000Z') };
    stampServerChange(adelantada, OTRO, ahora);
    assert.equal(adelantada.clientUpdatedAt.toISOString(), '2026-11-28T17:05:00.001Z');

    //  Y una que remonta a una subida de Mesas posterior a la corrección es 'stale': la corrección no se pisa
    assert.equal(syncOutcome(adelantada, { status: 'open', clientUpdatedAt: '2026-11-28T17:04:00.000Z' }), 'stale');

    const cerrada = { status: 'closed', clientUpdatedAt: null };
    assert.equal(stampServerChange(cerrada, OTRO, ahora), false);
    assert.equal(cerrada.clientUpdatedAt, null);
});


// ── AÑADIR UN TICKET A UNA ROTACIÓN GUARDADA: solo quien la guardó ──

test('isAuthor: quien la guardó, con createdBy poblado o no; nadie más', async () => {
    const { isAuthor } = await import('../src/apiServises/rotation/rotation.lib.js');
    assert.equal(isAuthor({ createdBy: ID }, ID), true);
    assert.equal(isAuthor({ createdBy: { _id: ID, name: 'Humberto' } }, ID), true);
    assert.equal(isAuthor({ createdBy: ID }, OTRO), false);
    assert.equal(isAuthor({ createdBy: null }, ID), false);
    assert.equal(isAuthor({ createdBy: ID }, undefined), false);
});

test('añadir un ticket: con su _id, su clientId y su línea en los cambios; el número no puede faltar', async () => {
    const { addProcessTo } = await import('../src/apiServises/rotation/rotation.lib.js');
    const rotacion = await guardada();
    const antes = rotacion.process.length;

    const ticket = await addProcessTo(rotacion, { ticketNumber: ' 15 ', dishType: 'plato fuerte', orderTaking: '12:40:00', key: 'tk-15', preparationDelay: ID }, ID);
    await rotacion.validate();
    assert.equal(rotacion.process.length, antes + 1);
    assert.ok(ticket._id, 'nace con _id, para poder corregirlo');
    assert.match(ticket.clientId, /^[0-9a-f-]{36}$/);
    assert.equal(ticket.ticketNumber, '15', 'el número sin espacios');
    assert.equal(ticket.orderTaking, '12:40:00');
    assert.equal(ticket.key, '', 'lo de la tablet no se manda a mano');
    assert.equal(ticket.preparationDelay, null, 'ni las demoras');
    assert.deepEqual(rotacion.changes.at(-1) && [rotacion.changes.at(-1).property, rotacion.changes.at(-1).oldValue, rotacion.changes.at(-1).newValue, String(rotacion.changes.at(-1).target)],
        ['process', null, 'Ticket 15 · plato fuerte', String(ticket._id)]);

    await assert.rejects(addProcessTo(rotacion, { ticketNumber: '  ' }, ID), /Falta el número del ticket/);
    await assert.rejects(addProcessTo(rotacion, { ticketNumber: '16', orderTaking: '25:00:00' }, ID), /HH:MM:SS/);

    const paraLlevar = await guardada();
    paraLlevar.tableNumber = '#78';
    await assert.rejects(addProcessTo(paraLlevar, { ticketNumber: '79' }, ID), /pedido para llevar/);
});


// ── UNA ROTACIÓN GUARDADA YA VERIFICADA NO SE CORRIGE ──

test('verifiedEntryOf: bloquea la que la verificación marcó (está o no está, en la 1 o en la 2); no la que solo está en ella', async () => {
    const { verifiedEntryOf, VERIFIED_LOCK_MESSAGE } = await import('../src/apiServises/rotation/rotation.lib.js');
    const marca = (status) => ({ status, checkedBy: OTRO, checkedAt: new Date() });
    const verificacion = {
        rotations: [
            { rotation: 'r1', origin: 'operator', first: marca('confirmed'), second: null },
            { rotation: { _id: 'r2' }, origin: 'operator', first: null, second: marca('notFound') },
            { rotation: 'r3', origin: 'operator', first: null, second: null },
        ],
    };
    assert.equal(verifiedEntryOf(verificacion, 'r1')?.first.status, 'confirmed');
    assert.equal(verifiedEntryOf(verificacion, 'r2')?.second.status, 'notFound', 'la poblada también, y la negada también');
    assert.equal(verifiedEntryOf(verificacion, 'r3'), null, 'sin marcar todavía: se corrige');
    assert.equal(verifiedEntryOf(verificacion, 'r9'), null, 'no está en la verificación');
    assert.equal(verifiedEntryOf(null, 'r1'), null, 'no hay verificación');
    assert.match(VERIFIED_LOCK_MESSAGE, /ya se verificó/);
});


// ── SOLO SU AUTOR LA CAMBIA, Y LO VERIFICADO QUEDA FIJO (pedido del usuario, 2026-11-29) ──

test('lockOf: la mesa y Ocupa si la verificación marcó la rotación, y los toques que marcó', async () => {
    const { lockOf, entryOf } = await import('../src/apiServises/rotation/rotation.lib.js');
    const marca = { status: 'confirmed' };
    const verificacion = {
        rotations: [
            { rotation: 'r1', first: marca, second: null, touches: [{ touch: 't1', first: null, second: marca }, { touch: 't2', first: null, second: null }] },
            { rotation: { _id: 'r2' }, first: null, second: null, touches: [{ touch: 't3', first: marca, second: null }] },
        ],
    };
    const primera = lockOf(entryOf(verificacion, 'r1'));
    assert.equal(primera.verified, true);
    assert.deepEqual([...primera.touches], ['t1']);

    const segunda = lockOf(entryOf(verificacion, 'r2'));
    assert.equal(segunda.verified, false, 'sin marca en la rotación, su mesa se cambia');
    assert.deepEqual([...segunda.touches], ['t3'], 'pero el toque marcado no');

    const ninguna = lockOf(entryOf(null, 'r1'));
    assert.equal(ninguna.verified, false);
    assert.equal(ninguna.touches.size, 0);
});

test('lockOf: lo que la ÚLTIMA verificación dice que no está se puede corregir (pedido del usuario, 2026-12-05)', async () => {
    const { lockOf, entryOf, editProblem, removalProblem } = await import('../src/apiServises/rotation/rotation.lib.js');
    const esta = { status: 'confirmed' };
    const noEsta = { status: 'notFound' };
    const verificacion = {
        rotations: [
            { rotation: 'r1', first: noEsta, second: null, touches: [{ touch: 't1', first: noEsta, second: null }, { touch: 't2', first: esta, second: null }] },
            { rotation: 'r2', first: esta, second: noEsta, touches: [{ touch: 't3', first: esta, second: noEsta }] },
            { rotation: 'r3', first: noEsta, second: esta, touches: [{ touch: 't4', first: noEsta, second: esta }] },
        ],
    };

    const soloNoEsta = lockOf(entryOf(verificacion, 'r1'));
    assert.equal(soloNoEsta.verified, false, 'la 1 dijo que no está: su mesa y Ocupa se corrigen');
    assert.deepEqual([...soloNoEsta.touches], ['t2'], 'el toque que no está se corrige; el que está, no');
    assert.equal(editProblem({ lock: soloNoEsta, fields: ['tableNumber', 'hourOccupies'] }), null);
    assert.equal(editProblem({ lock: soloNoEsta, kind: 'touch', targetId: 't1' }), null);
    assert.equal(editProblem({ lock: soloNoEsta, kind: 'touch', targetId: 't2' }).status, 423);

    const laSegundaNiega = lockOf(entryOf(verificacion, 'r2'));
    assert.equal(laSegundaNiega.verified, false, 'la 2 manda: dijo que no está, aunque la 1 dijera que sí');
    assert.equal(laSegundaNiega.touches.size, 0);

    const laSegundaConfirma = lockOf(entryOf(verificacion, 'r3'));
    assert.equal(laSegundaConfirma.verified, true, 'la 2 manda: dijo que está, aunque la 1 dijera que no');
    assert.deepEqual([...laSegundaConfirma.touches], ['t4']);

    //  Borrarla sigue sin poderse: la verificación ya la cuenta, diga lo que diga
    const guardada = { _id: 'r1', status: 'closed', createdBy: 'autor' };
    assert.equal(removalProblem(guardada, 'autor', verificacion)?.status, 409);
});

test('editProblem: cualquiera la cambia, sea quien sea y desde el equipo que sea; lo verificado, nadie', async () => {
    const { editProblem, VERIFIED_LOCK_MESSAGE } = await import('../src/apiServises/rotation/rotation.lib.js');
    const fijo = { verified: true, touches: new Set(['t1']) };

    assert.equal(editProblem({ fields: ['tableNumber', 'hourOccupies', 'breakUp'] }), null, 'sin verificar, todo');
    assert.deepEqual(editProblem({ lock: fijo, fields: ['tableNumber'] }), { status: 423, message: VERIFIED_LOCK_MESSAGE });
    assert.equal(editProblem({ lock: fijo, fields: ['hourOccupies'] }).status, 423);
    assert.equal(editProblem({ lock: fijo, fields: ['hourFirstAttention', 'breakUp', 'tableCleaning'] }), null, 'lo demás de la mesa, sí');
    assert.equal(editProblem({ lock: fijo, kind: 'touch', targetId: 't1', fields: ['hourTouch'] }).status, 423);
    assert.equal(editProblem({ lock: fijo, kind: 'touch', targetId: 't2', fields: ['hourTouch'] }), null, 'un toque sin marcar, sí');
    assert.equal(editProblem({ lock: fijo, kind: 'process', targetId: 'p1', fields: ['dishType'] }), null, 'los tickets no los fija');
    assert.match(VERIFIED_LOCK_MESSAGE, /ya se verificó/);
});

test('el equipo donde nació: se apunta al crearla y no cambia; una de antes del campo se queda sin él', async () => {
    const { requestDevice, DEVICE_HEADER } = await import('../src/apiServises/rotation/rotation.lib.js');
    assert.equal(requestDevice({ [DEVICE_HEADER]: '  pc-caja ' }), 'pc-caja');
    assert.equal(requestDevice({}), null);
    assert.equal(requestDevice({ [DEVICE_HEADER]: 'x'.repeat(65) }), null, 'uno de más de 64 no vale');

    const valida = await syncValidate.validate({ ...ROTACION, deviceId: 'pc-caja', status: 'open' }, OPC);
    const nueva = new RotationModel({ establishment: ID, clientId: valida.clientId, createdBy: ID });
    applySync(nueva, valida, { userId: ID, operationalDate: new Date('2026-10-11T00:00:00.000Z') });
    assert.equal(nueva.deviceId, 'pc-caja', 'al crearla');

    const guardada = RotationModel.hydrate({ _id: '507f1f77bcf86cd799439031', establishment: ID, clientId: 'x', createdBy: ID, deviceId: 'pc-caja', touch: [], process: [], changes: [] });
    applySync(guardada, { ...valida, clientId: 'x', deviceId: 'pc-sala' }, { userId: OTRO, operationalDate: new Date('2026-10-11T00:00:00.000Z') });
    assert.equal(guardada.deviceId, 'pc-caja', 'subirla desde otro equipo no se la lleva');

    const vieja = RotationModel.hydrate({ _id: '507f1f77bcf86cd799439032', establishment: ID, clientId: 'vieja', createdBy: ID, touch: [], process: [], changes: [] });
    applySync(vieja, { ...valida, clientId: 'vieja', deviceId: 'pc-sala' }, { userId: ID, operationalDate: new Date('2026-10-11T00:00:00.000Z') });
    assert.equal(vieja.deviceId ?? null, null, 'una de antes del campo no se la queda nadie');
});


test('holdVerified: lo que sube Mesas no pisa la mesa, Ocupa ni los toques marcados; lo demás entra', async () => {
    const { holdVerified } = await import('../src/apiServises/rotation/rotation.lib.js');
    const rotacion = await guardada();
    rotacion.touch[0].clientId = 'toque-1';
    rotacion.touch.push({ clientId: 'toque-2', name: 'G2', hourTouch: '10:20:00', hourTouchFinish: '10:20:30' });
    const fijo = { verified: true, touches: new Set([String(rotacion.touch[0]._id)]) };
    const llega = { tableNumber: '31', hourOccupies: '10:10:00', breakUp: '11:00:00', touch: [{ clientId: 'toque-2', name: 'G2', hourTouch: '10:21:00', hourTouchFinish: '10:21:30' }] };

    const { incoming, held } = holdVerified(rotacion, llega, fijo);
    assert.equal(held, true);
    assert.deepEqual([incoming.tableNumber, incoming.hourOccupies, incoming.breakUp], ['30', '10:09:12', '11:00:00'], 'la mesa y Ocupa se quedan; Desocupa entra');
    assert.deepEqual(incoming.touch.map(touch => [touch.clientId, touch.hourTouch]), [['toque-2', '10:21:00'], ['toque-1', '10:03:07']], 'el toque sin marcar cambia; el marcado que Mesas quitó vuelve');
    assert.equal(llega.tableNumber, '31', 'no cambia lo que recibe');

    const cambiado = holdVerified(rotacion, { touch: [{ clientId: 'toque-1', name: 'Otro', hourTouch: '09:00:00' }] }, fijo);
    assert.equal(cambiado.held, true);
    assert.deepEqual([cambiado.incoming.touch[0].name, cambiado.incoming.touch[0].hourTouch], ['Daylin Acosta', '10:03:07'], 'el marcado vuelve a como está guardado');

    const igual = { tableNumber: '30', hourOccupies: '10:09:12', touch: [{ clientId: 'toque-1', ref: ID, name: 'Daylin Acosta', hourTouch: '10:03:07', hourTouchFinish: rotacion.touch[0].hourTouchFinish }] };
    const quieto = holdVerified(rotacion, igual, fijo);
    assert.equal(quieto.held, false);
    assert.equal(quieto.incoming, igual, 'lo mismo que lo guardado: tal cual');

    assert.equal(holdVerified(rotacion, llega).incoming, llega, 'sin nada fijo, todo entra');
});


// ── La verificación corrige el gerente de un toque (correctTouchManager, sin Mongo) ──
// Cambia el ref y el nombre (la placa se busca primero por el ref), y lo anota en `changes`.

test('corregir el gerente de un toque: cambia el ref y el nombre, y lo anota', async () => {
    const rotacion = await guardada();
    const toque = rotacion.touch[0];
    const antes = toque.name;
    const GERENTE = '507f1f77bcf86cd799439055';

    const cambios = correctTouchManager(rotacion, toque._id, { ref: GERENTE, name: ' Ana Pérez ' }, OTRO);
    assert.equal(cambios.length, 1);
    assert.equal(String(toque.ref), GERENTE);
    assert.equal(toque.name, 'Ana Pérez');
    const linea = rotacion.changes.at(-1);
    assert.deepEqual({ property: linea.property, oldValue: linea.oldValue, newValue: linea.newValue, user: String(linea.user), target: String(linea.target) },
        { property: 'name', oldValue: antes, newValue: 'Ana Pérez', user: OTRO, target: String(toque._id) });

    assert.deepEqual(correctTouchManager(rotacion, toque._id, { ref: GERENTE, name: 'Ana Pérez' }, OTRO), [], 'el mismo gerente no anota nada');
    const sinBoton = correctTouchManager(rotacion, toque._id, { ref: null, name: 'Ana Pérez' }, OTRO);
    assert.equal(sinBoton.length, 1, 'quitarle el botón (ref) también es un cambio');
    assert.equal(toque.ref, null);
});

test('corregir el gerente: un toque que no es de la rotación, o sin gerente, es un 400', async () => {
    const rotacion = await guardada();
    assert.throws(() => correctTouchManager(rotacion, '507f1f77bcf86cd799439099', { name: 'Ana' }, OTRO), /no es de esta rotación/);
    assert.throws(() => correctTouchManager(rotacion, rotacion.touch[0]._id, { name: '   ' }, OTRO), /Falta el gerente/);
});


// ── La verificación corrige las horas de un toque (correctTouchTime, sin Mongo) ──
// Una línea en `changes` por cada hora que cambia; el clic de verdad (createdAt) no se toca.

test('corregir las horas de un toque: anota solo las que cambian y no toca el clic de verdad', async () => {
    const rotacion = await guardada();
    const toque = rotacion.touch[0];
    toque.set({ hourTouch: '12:57:49', hourTouchFinish: '12:58:31' });
    const clic = toque.createdAt;
    const antes = rotacion.changes.length;

    const cambios = correctTouchTime(rotacion, toque._id, { hourTouch: '12:50:00', hourTouchFinish: '12:50:42' }, OTRO);
    assert.deepEqual(cambios.map(linea => [linea.property, linea.oldValue, linea.newValue, String(linea.user), String(linea.target)]), [
        ['hourTouch', '12:57:49', '12:50:00', OTRO, String(toque._id)],
        ['hourTouchFinish', '12:58:31', '12:50:42', OTRO, String(toque._id)],
    ]);
    assert.equal(rotacion.changes.length, antes + 2);
    assert.deepEqual([toque.hourTouch, toque.hourTouchFinish], ['12:50:00', '12:50:42']);
    assert.equal(toque.createdAt, clic);

    const soloFin = correctTouchTime(rotacion, toque._id, { hourTouch: '12:50:00', hourTouchFinish: '12:51:00' }, OTRO);
    assert.deepEqual(soloFin.map(linea => linea.property), ['hourTouchFinish'], 'si solo cambia el fin, una línea');
    assert.deepEqual(correctTouchTime(rotacion, toque._id, { hourTouch: '12:50:00', hourTouchFinish: '12:51:00' }, OTRO), [], 'las mismas horas no anotan nada');
});

test('corregir las horas: un toque que no es de la rotación, o sin inicio, es un 400', async () => {
    const rotacion = await guardada();
    assert.throws(() => correctTouchTime(rotacion, '507f1f77bcf86cd799439099', { hourTouch: '12:00:00' }, OTRO), /no es de esta rotación/);
    assert.throws(() => correctTouchTime(rotacion, rotacion.touch[0]._id, { hourTouch: '' }, OTRO), /Falta la hora de inicio/);
});


// ── EL TURNO LO DECIDE EL SERVIDOR, CON EL HORARIO DEL LOCAL (pedido del usuario, 2026-12-05) ──

// HORARIO_DORAL = «el horario de Francisca Doral» como está en la base: el cambio de turno a las 17:00 del servidor (16:45 el
// lunes) y, en invierno, a las 18:00 (17:45 el lunes)
const HORARIO_DORAL = {
    usesUsTimezone: true,
    shiftChange: [0, 1, 2, 3, 4, 5, 6].map(day => ({ dayMonitoring: day, at: day === 1 ? '16:45' : '17:00' })),
    shiftChangeWinter: [0, 1, 2, 3, 4, 5, 6].map(day => ({ dayMonitoring: day, at: day === 1 ? '17:45' : '18:00' })),
};

test('turno: en horario normal, Ocupa desde las 17:00 del servidor es nocturna', async () => {
    const { shiftOfRotation } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');
    const turno = (hourOccupies) => shiftOfRotation({ hourOccupies, operationalDate: viernes, schedule: HORARIO_DORAL, winterActive: false });
    assert.equal(turno('12:30:00'), 'day');
    assert.equal(turno('16:59:59'), 'day');
    assert.equal(turno('17:00:00'), 'night');
    assert.equal(turno('22:10:00'), 'night');
    assert.equal(turno('00:40:00'), 'night', 'pasada la medianoche sigue siendo la noche de su día operativo');
});

test('turno: en invierno el servidor corta a las 18:00, que en el local son las 17:00', async () => {
    const { shiftOfRotation } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');
    const turno = (hourOccupies) => shiftOfRotation({ hourOccupies, operationalDate: viernes, schedule: HORARIO_DORAL, winterActive: true });
    assert.equal(turno('16:59:00'), 'day', '17:59 del servidor');
    assert.equal(turno('17:00:00'), 'night', '18:00 del servidor');
    assert.equal(turno('17:55:00'), 'night');

    const local = { ...HORARIO_DORAL, usesUsTimezone: false };
    assert.equal(shiftOfRotation({ hourOccupies: '17:30:00', operationalDate: viernes, schedule: local, winterActive: true }), 'night', 'un local que no es de USA no cambia en invierno');
});

test('turno: cada día con su cambio de turno (el lunes, 16:45)', async () => {
    const { shiftOfRotation, weekdayOf } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    assert.equal(weekdayOf('2026-11-30'), 1);
    assert.equal(weekdayOf(dayToDate('2026-12-06')), 0);
    const lunes = dayToDate('2026-11-30');
    assert.equal(shiftOfRotation({ hourOccupies: '16:44:00', operationalDate: lunes, schedule: HORARIO_DORAL }), 'day');
    assert.equal(shiftOfRotation({ hourOccupies: '16:45:00', operationalDate: lunes, schedule: HORARIO_DORAL }), 'night');
    assert.equal(shiftOfRotation({ hourOccupies: '16:44:00', operationalDate: lunes, schedule: HORARIO_DORAL, winterActive: true }), 'day', '17:44 del servidor, antes de las 17:45');
    assert.equal(shiftOfRotation({ hourOccupies: '16:45:00', operationalDate: lunes, schedule: HORARIO_DORAL, winterActive: true }), 'night', '17:45 del servidor');
});

test('turno: sin Ocupa, sin horario o sin cambio de turno ese día, no decide (null)', async () => {
    const { shiftOfRotation } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');
    assert.equal(shiftOfRotation({ hourOccupies: '', operationalDate: viernes, schedule: HORARIO_DORAL }), null, 'un pedido para llevar no lleva Ocupa');
    assert.equal(shiftOfRotation({ hourOccupies: '18:00:00', operationalDate: viernes, schedule: null }), null);
    assert.equal(shiftOfRotation({ hourOccupies: '18:00:00', operationalDate: viernes, schedule: { shiftChange: [] } }), null);
    assert.equal(shiftOfRotation({ hourOccupies: '18:00:00', operationalDate: null, schedule: HORARIO_DORAL }), null);
    assert.equal(shiftOfRotation({ hourOccupies: '25:00:00', operationalDate: viernes, schedule: HORARIO_DORAL }), null);
});


test('turno de los toques: cada toque por su propia hora, con la misma regla que Ocupa', async () => {
    const { stampShifts, shiftAtTime } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');
    assert.equal(shiftAtTime({ time: '17:10:00', operationalDate: viernes, schedule: HORARIO_DORAL }), 'night');

    //  Una mesa sentada a las 16:50 (diurna) con un toque de antes del corte y otro de después
    const mesa = {
        operationalDate: viernes, hourOccupies: '16:50:00', shift: null,
        touch: [{ name: 'G1', hourTouch: '16:55:00' }, { name: 'A2', hourTouch: '17:10:00', shift: 'day' }, { name: 'G1', hourTouch: '00:20:00' }],
    };
    const changed = stampShifts(mesa, { schedule: HORARIO_DORAL, winterActive: false });
    assert.equal(mesa.shift, 'day');
    assert.deepEqual(mesa.touch.map(touch => touch.shift), ['day', 'night', 'night'], 'el de las 17:10 es nocturno aunque la mesa sea diurna, y el de pasada la medianoche también');
    assert.deepEqual(changed, { rotation: true, touches: 3, overruled: 1 }, 'el «day» que mandó Mesas en el toque de las 17:10 no cuenta, y Mesas lo tiene que saber');

    //  Sellar otra vez no cambia nada
    assert.deepEqual(stampShifts(mesa, { schedule: HORARIO_DORAL, winterActive: false }), { rotation: false, touches: 0, overruled: 0 });

    //  En invierno, igual en la hora del local: el corte del servidor a las 18:00 son las 17:00 del local
    const invierno = { operationalDate: viernes, hourOccupies: '16:50:00', shift: null, touch: [{ hourTouch: '16:59:00' }, { hourTouch: '17:00:00' }] };
    stampShifts(invierno, { schedule: HORARIO_DORAL, winterActive: true });
    assert.deepEqual(invierno.touch.map(touch => touch.shift), ['day', 'night']);
});

test('turno de los toques: sin hora que decida, el de su rotación; sin horario, nada se inventa', async () => {
    const { stampShifts } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');

    const sinHora = { operationalDate: viernes, hourOccupies: '17:20:00', shift: null, touch: [{ hourTouch: '' }] };
    stampShifts(sinHora, { schedule: HORARIO_DORAL });
    assert.equal(sinHora.touch[0].shift, 'night', 'el de su rotación');

    //  Sin horario: la rotación se queda con el que trajo, y el toque toma ese
    const sinHorario = { operationalDate: viernes, hourOccupies: '17:20:00', shift: 'day', touch: [{ hourTouch: '18:00:00' }] };
    assert.deepEqual(stampShifts(sinHorario, { schedule: null }), { rotation: false, touches: 1, overruled: 0 }, 'llegó sin turno: no se lo lleva la contraria a nadie');
    assert.equal(sinHorario.shift, 'day');
    assert.equal(sinHorario.touch[0].shift, 'day');

    //  Sin horario y sin turno en la rotación: null
    const nada = { operationalDate: viernes, hourOccupies: '', shift: null, touch: [{ hourTouch: '12:00:00' }] };
    stampShifts(nada, { schedule: null });
    assert.equal(nada.touch[0].shift ?? null, null, 'ningún turno inventado');
});

test('turno de los toques: el modelo lo guarda, y solo «day», «night» o null', async () => {
    const { default: RotationModel } = await import('../src/apiServises/rotation/rotation.model.js');
    const rotation = new RotationModel({ establishment: '507f1f77bcf86cd799439011', clientId: 'c1', tableNumber: '5', touch: [{ name: 'G1', hourTouch: '17:10:00', shift: 'night' }, { name: 'G2', hourTouch: '12:00:00' }] });
    assert.equal(rotation.touch[0].shift, 'night');
    assert.equal(rotation.touch[1].shift, null, 'por defecto, null');
    rotation.touch[1].shift = 'tarde';
    const error = rotation.validateSync();
    assert.ok(error?.errors?.['touch.1.shift'], 'un turno que no existe no se guarda');
});


test('turno de los toques: Mesas lo manda como lo calculó, y uno que no existe es un 400', async () => {
    const { touchValidate } = await import('../src/apiServises/rotation/rotation.schema.js');
    const OPC = { abortEarly: false, stripUnknown: true };
    assert.equal((await touchValidate.validate({ hourTouch: '17:10:00', shift: 'night' }, OPC)).shift, 'night');
    assert.equal((await touchValidate.validate({ hourTouch: '17:10:00' }, OPC)).shift, null, 'un Jarvis de antes no lo manda');
    await assert.rejects(touchValidate.validate({ hourTouch: '17:10:00', shift: 'tarde' }, OPC), /turno del toque/);
});

test('turno: a qué hora del LOCAL empieza la noche, para enseñársela a quien verifica (en invierno, una hora antes que en el servidor)', async () => {
    const { localShiftChangeOf } = await import('../src/apiServises/rotation/rotationShift.lib.js');
    const viernes = dayToDate('2026-12-04');
    const lunes = dayToDate('2026-11-30');
    assert.equal(localShiftChangeOf({ operationalDate: viernes, schedule: HORARIO_DORAL, winterActive: false }), '17:00');
    assert.equal(localShiftChangeOf({ operationalDate: lunes, schedule: HORARIO_DORAL, winterActive: false }), '16:45');
    assert.equal(localShiftChangeOf({ operationalDate: viernes, schedule: HORARIO_DORAL, winterActive: true }), '17:00', 'las 18:00 del servidor son las 17:00 del local');
    assert.equal(localShiftChangeOf({ operationalDate: viernes, schedule: { ...HORARIO_DORAL, usesUsTimezone: false }, winterActive: true }), '17:00', 'un local que no es de USA no usa el de invierno');
    assert.equal(localShiftChangeOf({ operationalDate: viernes, schedule: null }), null);
    assert.equal(localShiftChangeOf({ operationalDate: viernes, schedule: { shiftChange: [] } }), null);
});

// ── LA FOTO DE LA VERIFICACIÓN (pedido del usuario, 2026-12-06): la pone solo el servidor y Mesas no la sube ──

test('applySync conserva la foto de la verificación de un toque recuperado cuando Mesas vuelve a subir sus toques', async () => {
    const { keepIds } = await import('../src/apiServises/rotation/rotation.lib.js');
    const dia = operationalDateOf(new Date(ROTACION.date));
    const rotacion = new RotationModel({ establishment: ID, clientId: ABIERTA.clientId, createdBy: ID });
    applySync(rotacion, await syncValidate.validate(ABIERTA, OPC), { userId: OTRO, operationalDate: dia });

    //  La verificación lo recupera con su foto (como recoverTouch)
    const foto = { url: 'https://api.ejemplo/novelty/img=verification_1.png', filename: 'verification_1.png', pass: 1, uploadedBy: ID, uploadedAt: new Date('2026-12-06T19:05:00.000Z') };
    rotacion.touch[0].photo = foto;
    await rotacion.validate();
    const toque = String(rotacion.touch[0]._id);

    //  Mesas lo vuelve a subir sin la foto (no la conoce; si la mandara, syncValidate la quita) y con otra hora
    const subida = await syncValidate.validate({ ...ABIERTA, touch: [{ ...ABIERTA.touch[0], hourTouch: '10:04:00', photo: { url: 'x' } }] }, OPC);
    assert.equal(subida.touch[0].photo, undefined, 'syncValidate no deja pasar una foto que venga de Mesas');
    applySync(rotacion, subida, { userId: OTRO, operationalDate: dia });
    await rotacion.validate();
    assert.equal(String(rotacion.touch[0]._id), toque);
    assert.equal(rotacion.touch[0].hourTouch, '10:04:00');
    assert.equal(rotacion.touch[0].photo?.filename, 'verification_1.png', 'la foto sigue en su toque');
    assert.equal(rotacion.touch[0].photo?.pass, 1);

    //  keepIds, suelta: la foto va con el toque de su clientId, y un toque sin foto sigue sin ella
    const actuales = [{ _id: 'a', clientId: 'x', photo: { url: 'u', filename: 'f', pass: 2 } }, { _id: 'b', clientId: 'y', photo: null }];
    assert.deepEqual(keepIds(actuales, [{ clientId: 'x' }, { clientId: 'y' }]), [
        { clientId: 'x', _id: 'a', photo: { url: 'u', filename: 'f', pass: 2 } }, { clientId: 'y', _id: 'b' },
    ]);
});

test('un toque sin foto la guarda como null, y la foto pide su dirección, su archivo y su verificación', () => {
    const rotacion = new RotationModel({ ...ROTACION, operationalDate: operationalDateOf(ROTACION.date), createdBy: ID });
    assert.equal(rotacion.touch[0]?.photo ?? null, null);
    rotacion.touch[0].photo = { url: 'u' };
    const error = rotacion.validateSync();
    assert.ok(error?.errors?.['touch.0.photo.filename'], 'sin archivo no vale');
    assert.ok(error?.errors?.['touch.0.photo.pass'], 'sin verificación no vale');
});


// ══════════════════════════════════════════════════════════════════════
// EL PRIMER TOQUE DE CADA ROTACIÓN (pedido del usuario, 2026-12-06)
// ══════════════════════════════════════════════════════════════════════
// Uno solo por rotación: el más temprano de los que están, en el orden del día operativo. En una diurna con toques
// nocturnos, el diurno; lo que la verificación dice que no está, no cuenta y el siguiente pasa a ser el primero.
// (Las importaciones de un módulo se elevan: estas valen aunque estén aquí abajo.)

import { ranksOf, stampRanks, goneTouchesOf, TOUCH_RANKS } from '../src/apiServises/rotation/touchRank.lib.js';
import { mergedEntryOf } from '../src/apiServises/rotation/rotation.lib.js';
import { decideTouchRanks } from '../src/apiServises/rotation/touchRank.service.js';
const touch = (id: string, hourTouch: string, extra: Record<string, unknown> = {}) => ({ _id: id, hourTouch, ...extra });
const ranks = (touches: any[], gone = new Set<string>()) => Object.fromEntries(ranksOf(touches, gone));
const confirmed = { status: 'confirmed' };
const notFound = { status: 'notFound' };

test('los valores: primero u otro', () => {
    assert.deepEqual(TOUCH_RANKS, ['first', 'other']);
});

test('el primero es el más temprano, aunque no sea el primero de la lista; los demás son otros', () => {
    assert.deepEqual(ranks([touch('b', '13:20:00'), touch('a', '13:05:00'), touch('c', '13:40:00')]), { b: 'other', a: 'first', c: 'other' });
    assert.deepEqual(ranks([touch('a', '13:05:00')]), { a: 'first' });
    assert.deepEqual(ranks([]), {});
});

test('una rotación diurna con toques nocturnos: el primero es el diurno, y los nocturnos —también los recuperados— son otros', () => {
    const touches = [touch('dia', '16:50:00'), touch('noche', '17:05:00'), touch('madrugada', '00:30:00'), touch('recuperado', '17:01:00', { recovered: true })];
    assert.deepEqual(ranks(touches), { dia: 'first', noche: 'other', madrugada: 'other', recuperado: 'other' });
});

test('la madrugada va después de la noche: la jornada abre a las 08:00', () => {
    assert.deepEqual(ranks([touch('madrugada', '00:30:00'), touch('noche', '23:10:00')]), { madrugada: 'other', noche: 'first' });
    assert.deepEqual(ranks([touch('apertura', '08:00:00'), touch('antes', '07:59:59')]), { apertura: 'first', antes: 'other' });
});

test('uno recuperado que se dio antes que el primero pasa a ser el primero: es el que se dio primero', () => {
    assert.deepEqual(ranks([touch('operador', '13:20:00'), touch('recuperado', '13:08:00', { recovered: true })]), { operador: 'other', recuperado: 'first' });
});

test('lo que la verificación dice que no está no cuenta, y el siguiente pasa a ser el primero', () => {
    const touches = [touch('a', '13:05:00'), touch('b', '13:20:00'), touch('c', '13:40:00')];
    assert.deepEqual(ranks(touches, new Set(['a'])), { a: null, b: 'first', c: 'other' });
    assert.deepEqual(ranks(touches, new Set(['a', 'b', 'c'])), { a: null, b: null, c: null });
});

test('sin hora van detrás (por su clic y su sitio): si hay toques, siempre hay un primero', () => {
    assert.deepEqual(ranks([touch('sin', ''), touch('con', '13:05:00')]), { sin: 'other', con: 'first' });
    const noHours = [touch('tarde', '', { createdAt: '2026-12-06T18:00:00.000Z' }), touch('pronto', '', { createdAt: '2026-12-06T17:00:00.000Z' })];
    assert.deepEqual(ranks(noHours), { tarde: 'other', pronto: 'first' });
    assert.deepEqual(ranks([touch('uno', ''), touch('dos', '')]), { uno: 'first', dos: 'other' });
    //  Dos a la misma hora: el de antes en la lista
    assert.deepEqual(ranks([touch('uno', '13:05:00'), touch('dos', '13:05:00')]), { uno: 'first', dos: 'other' });
});

test('lo que no está, según la verificación: cuenta lo último que se dijo, y la rotación que no está se lleva sus toques', () => {
    const touches = [touch('a', '13:05:00'), touch('b', '13:20:00')];
    const entry = { first: confirmed, second: null, touches: [{ touch: 'a', first: notFound, second: null }, { touch: 'b', first: confirmed, second: null }] };
    assert.deepEqual([...goneTouchesOf(entry, touches)], ['a']);
    //  La 2 lo devuelve
    const returned = { ...entry, touches: [{ touch: 'a', first: notFound, second: confirmed }, entry.touches[1]] };
    assert.deepEqual([...goneTouchesOf(returned, touches)], []);
    //  La mesa entera no está
    assert.deepEqual([...goneTouchesOf({ first: notFound, second: null, touches: [] }, touches)].sort(), ['a', 'b']);
    assert.deepEqual([...goneTouchesOf(null, touches)], []);
});

test('una rotación que está en la diurna y, heredada, en la nocturna: los toques de las dos cuentan', () => {
    const touches = [touch('dia', '16:50:00'), touch('noche', '17:05:00'), touch('noche2', '18:00:00')];
    const day = { rotations: [{ rotation: 'r1', first: confirmed, second: null, touches: [{ touch: 'dia', first: notFound, second: null }] }] };
    const night = { rotations: [{ rotation: 'r1', carried: true, first: null, second: null, touches: [{ touch: 'noche', first: confirmed, second: null }, { touch: 'noche2', first: confirmed, second: null }] }] };
    const gone = goneTouchesOf(mergedEntryOf([day, night], 'r1'), touches);
    assert.deepEqual(ranks(touches, gone), { dia: null, noche: 'first', noche2: 'other' }, 'sin el diurno, el primero es el nocturno más temprano');
    const kept = goneTouchesOf(mergedEntryOf([night, { rotations: [{ ...day.rotations[0], touches: [{ touch: 'dia', first: confirmed, second: null }] }] }], 'r1'), touches);
    assert.deepEqual(ranks(touches, kept), { dia: 'first', noche: 'other', noche2: 'other' });
});

test('stampRanks lo pone en cada toque y devuelve solo lo que cambió; la segunda vez, nada', () => {
    const rotation = { touch: [touch('a', '13:20:00', { rank: 'first' }), touch('b', '13:05:00')] };
    assert.deepEqual(stampRanks(rotation), [{ _id: 'a', rank: 'other' }, { _id: 'b', rank: 'first' }]);
    assert.deepEqual(rotation.touch.map(item => item.rank), ['other', 'first']);
    assert.deepEqual(stampRanks(rotation), []);
    assert.deepEqual(stampRanks({ touch: [] }), []);
    assert.deepEqual(stampRanks({}), []);
});

test('en una rotación de verdad: se decide al guardarla, Mesas no lo puede mandar y el modelo solo acepta primero, otro o null', async () => {
    const incoming = await syncValidate.validate({
        establishment: ID, clientId: 'c-1', status: 'open', date: '2026-12-06T17:00:00.000Z', tableNumber: '12', hourOccupies: '12:50:00',
        touch: [{ ref: null, name: 'G2', hourTouch: '13:20:00', clientId: 't-2', rank: 'first' }, { ref: null, name: 'G1', hourTouch: '13:05:00', clientId: 't-1' }],
    }, OPC);
    assert.equal(incoming.touch[0].rank, undefined, 'syncValidate quita el rank que mande Mesas');

    const rotation = new RotationModel({ ...incoming, createdBy: ID, operationalDate: new Date('2026-12-06T00:00:00.000Z') });
    const changed = await decideTouchRanks(rotation, []);
    assert.equal(changed.length, 2);
    assert.deepEqual(rotation.touch.map((item: any) => [item.name, item.rank]), [['G2', 'other'], ['G1', 'first']]);
    assert.equal(rotation.validateSync(), undefined);

    rotation.touch[0].rank = 'segundo';
    assert.ok(rotation.validateSync()?.errors?.['touch.0.rank'], 'otro valor no vale');
});


// ── CANDADO DE TURNO CERRADO (shiftLock.lib.js) ────────────────────────

const shiftByClock = (hour: string) => {
    if (!hour) return null;
    const prefix = Number(hour.slice(0, 2));
    return prefix >= 8 && prefix < 17 ? 'day' : 'night';
};

const dayClosedState = () => ({
    closed: closedShiftsOf([
        { shift: 'day', firstClosedAt: new Date('2026-12-09T21:30:00.000Z'), firstVerifier: { _id: ID, name: 'Ana', surName: 'Pérez' } },
        { shift: 'night', firstClosedAt: null, firstVerifier: null },
    ]),
    shiftOf: shiftByClock,
});

test('closedShiftsOf solo guarda los turnos con firstClosedAt y conserva quién cerró', () => {
    const state = dayClosedState();
    assert.equal(state.closed.size, 1);
    assert.equal(state.closed.has('night'), false);
    assert.deepEqual(state.closed.get('day')?.by, { _id: ID, name: 'Ana', surName: 'Pérez' });
});

test('createProblem bloquea crear mesas del turno cerrado, pero deja el turno abierto, sin Ocupa y para llevar', () => {
    const state = dayClosedState();
    const blocked = createProblem({ tableNumber: '12', hourOccupies: '14:10:00' }, state);
    assert.equal(blocked?.status, 423);
    assert.equal(blocked?.code, LOCKED_CODE);
    assert.equal(blocked?.shift, 'day');
    assert.match(blocked?.message ?? '', /Ana Pérez/);
    assert.match(blocked?.message ?? '', /no se guardó/);

    assert.equal(createProblem({ tableNumber: '12', hourOccupies: '18:20:00' }, state), null);
    assert.equal(createProblem({ tableNumber: '12', hourOccupies: '' }, state), null);
    assert.equal(createProblem({ tableNumber: 'TO', takeOut: true, hourOccupies: '14:10:00' }, state), null);
});

test('openRemovalProblem impide quitar de Mesas una rotación abierta de un turno cerrado', () => {
    const state = dayClosedState();
    const blocked = openRemovalProblem({ tableNumber: '8', shift: 'day', hourOccupies: '15:00:00' }, state);
    assert.equal(blocked?.status, 423);
    assert.equal(blocked?.code, LOCKED_CODE);
    assert.match(blocked?.message ?? '', /no se quita de Mesas/);

    assert.equal(openRemovalProblem({ tableNumber: '8', shift: 'night', hourOccupies: '18:00:00' }, state), null);
    assert.equal(openRemovalProblem({ tableNumber: 'TO', takeOut: true, shift: 'day', hourOccupies: '15:00:00' }, state), null);
});

test('shiftEditProblem congela lo diurno en una rotación heredada pero deja Desocupa, Limpieza y toques nocturnos', () => {
    const state = dayClosedState();
    const dayRotation = { tableNumber: '14', shift: 'day', hourOccupies: '16:50:00', breakUp: '', tableCleaning: '' };

    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'rotation', body: { tableNumber: '15' }, lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'process', lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'rotation', body: { breakUp: '16:58:00' }, lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'rotation', body: { breakUp: '17:20:00' }, lockState: state }), null);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'rotation', body: { tableCleaning: '17:25:00' }, lockState: state }), null);

    // Toque nuevo: diurno bloqueado, nocturno permitido
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'touch', body: { hourTouch: '16:55:00' }, lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'touch', body: { hourTouch: '17:15:00' }, lockState: state }), null);

    // Toque existente: diurno bloqueado, nocturno permitido salvo si se mueve al diurno
    const nightTouch = { shift: 'night', hourTouch: '17:15:00' };
    const dayTouch = { shift: 'day', hourTouch: '16:55:00' };
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'touch', target: dayTouch, body: { name: 'Otro' }, lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'touch', target: nightTouch, body: { name: 'Otro' }, lockState: state }), null);
    assert.equal(shiftEditProblem({ rotation: dayRotation, kind: 'touch', target: nightTouch, body: { hourTouch: '16:55:00' }, lockState: state })?.status, 423);

    // Rotación nocturna: no se puede mover su Ocupa al turno diurno cerrado
    const nightRotation = { tableNumber: '20', shift: 'night', hourOccupies: '18:00:00' };
    assert.equal(shiftEditProblem({ rotation: nightRotation, kind: 'rotation', body: { hourOccupies: '16:30:00' }, lockState: state })?.status, 423);
    assert.equal(shiftEditProblem({ rotation: nightRotation, kind: 'rotation', body: { tableNumber: '21' }, lockState: state }), null);
});

test('holdClosedShift conserva lo del turno cerrado y deja pasar lo nocturno y el cierre de la mesa', () => {
    const state = dayClosedState();
    const stored = {
        tableNumber: '14',
        shift: 'day',
        hourOccupies: '16:50:00',
        breakUp: '',
        tableCleaning: '',
        touch: [{ clientId: 'toque-dia', ref: null, name: 'G1', hourTouch: '16:55:00', shift: 'day' }],
    };
    const incoming = {
        tableNumber: '99',
        status: 'closed',
        hourOccupies: '16:50:00',
        breakUp: '17:18:00',
        tableCleaning: '17:22:00',
        touch: [
            { clientId: 'toque-nuevo-dia', ref: null, name: 'G2', hourTouch: '16:59:00' },
            { clientId: 'toque-nuevo-noche', ref: null, name: 'G3', hourTouch: '17:10:00' },
        ],
    };

    const result = holdClosedShift(stored, incoming, state);
    assert.equal(result.held, true);
    assert.equal(result.closure?.shift, 'day');
    assert.equal(result.incoming.tableNumber, '14', 'la mesa diurna no se pisa');
    assert.equal(result.incoming.status, 'closed', 'el cierre de la rotación sí pasa');
    assert.equal(result.incoming.breakUp, '17:18:00', 'la Desocupa nocturna sí pasa');
    assert.equal(result.incoming.tableCleaning, '17:22:00', 'la Limpieza nocturna sí pasa');
    assert.deepEqual(
        result.incoming.touch.map((item: any) => item.clientId).sort(),
        ['toque-dia', 'toque-nuevo-noche'],
        'vuelve el toque diurno quitado, se descarta el nuevo diurno y entra el nocturno',
    );
});

test('blankOf con holdClosedShift evita que una rotación nueva sin Ocupa o nocturna cuele toques del turno cerrado', () => {
    const state = dayClosedState();
    const incoming = {
        tableNumber: '22',
        hourOccupies: '18:00:00',
        breakUp: '',
        touch: [
            { clientId: 'colado-dia', ref: null, name: 'G1', hourTouch: '16:40:00' },
            { clientId: 'valido-noche', ref: null, name: 'G2', hourTouch: '18:10:00' },
        ],
    };

    const result = holdClosedShift(blankOf(incoming, state), incoming, state);
    assert.equal(result.held, true);
    assert.deepEqual(result.incoming.touch.map((item: any) => item.clientId), ['valido-noche']);
});
