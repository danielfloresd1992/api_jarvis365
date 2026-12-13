import test from 'node:test';
import assert from 'node:assert/strict';
import {
    summaryQueryValidate, openValidate, checkValidate, recoveredRotationValidate, recoveredTouchValidate, closeValidate,
    commentValidate, commentEditValidate, commentIdValidate, COMMENT_MAX,
    tableCorrectionValidate, managerCorrectionValidate, touchTimeCorrectionValidate, touchIdValidate,
    momentTimeCorrectionValidate, momentOrderProblem, MOMENT_ACTIONS,
    PASSES, CHECK_STATUSES, ORIGINS, HISTORY_ACTIONS, DELAY_KINDS,
} from '../src/apiServises/shiftVerification/shiftVerification.schema.js';
import {
    secondsOfClock, operationalInstant, dayKeyOf, shiftOfRotation, isVerifiable, majorityCreator, syncEntries, setEntries, uniqueEntries,
    operatorRotations, findEntry, passKey, finalCheck, checkOf, passProgress, passProblem, closeProblem, totalsOf,
    withSummary, summarizeDay, PEOPLE, historyEntry, DEFAULT_LIMIT, limitsOf, elapsedBetween, delaysOf,
    commentProblem, commentOf, commentOwnerProblem,
    effectivenessOf, firstPassEffectivenessOf, originalTimes, correctionGap, MOMENT_TOLERANCE, TOUCH_TOLERANCE,
    touchShiftOf, touchesOfShift, crossesInto, scopeOf, momentShiftOf, carriedProblem, mergeCarriedMarks,
    PHOTO_REQUIRED_MESSAGE, touchPhotoOf, RESTORE_PHOTO_MESSAGE, restorePhotoNeeded, restorePhotoOf,
} from '../src/apiServises/shiftVerification/shiftVerification.lib.js';
import ShiftVerificationModel from '../src/apiServises/shiftVerification/shiftVerification.model.js';

// ══════════════════════════════════════════════════════════════════════
// LA VERIFICACIÓN DE UN TURNO: qué entra, cómo se cuenta y cuándo se cierra
// ══════════════════════════════════════════════════════════════════════
// Lo que se prueba es lo que decide el resultado sin que se vea: qué rotaciones
// son del turno, que lo ya marcado no se pierda al ponerla al día, que el 100 %
// sea lo anotado que está en el video más lo recuperado, y que la segunda
// verificación no empiece antes de cerrar la primera.

const OPC = { abortEarly: false, stripUnknown: true };
const LOCAL = '507f1f77bcf86cd799439011';
const ANA = '507f1f77bcf86cd799439012';
const LUIS = '507f1f77bcf86cd799439013';
const VERIFICADORA = '507f1f77bcf86cd799439014';
const ROTACION = '507f1f77bcf86cd799439021';
const TOQUE = '507f1f77bcf86cd799439031';

// confirmed / notFound = «una marca», como la deja checkOf
const confirmed = { status: 'confirmed', note: '', checkedBy: VERIFICADORA, checkedAt: new Date('2026-11-07T15:00:00Z') };
const notFound = { status: 'notFound', note: '', checkedBy: VERIFICADORA, checkedAt: new Date('2026-11-07T15:00:00Z') };

// entry = «una rotación de la verificación», con sus toques
const entry = (rotation, fields = {}) => ({ rotation, origin: 'operator', first: null, second: null, touches: [], ...fields });
const touchEntry = (touch, fields = {}) => ({ touch, origin: 'operator', first: null, second: null, ...fields });



//  ── LAS CONSTANTES Y LOS ESQUEMAS ───────────────────────────────────────────

test('dos verificaciones, dos marcas y dos orígenes', () => {
    assert.deepEqual(PASSES, [1, 2]);
    assert.deepEqual(CHECK_STATUSES, ['confirmed', 'notFound']);
    assert.deepEqual(ORIGINS, ['operator', 'verification']);
});

test('abrir pide un local, un día que exista y un turno de los dos', async () => {
    const valid = await openValidate.validate({ establishment: LOCAL, day: '2026-11-06', shift: 'night', createdBy: ANA }, OPC);
    assert.deepEqual(valid, { establishment: LOCAL, day: '2026-11-06', shift: 'night' });

    await assert.rejects(openValidate.validate({ establishment: LOCAL, day: '2026-02-30', shift: 'day' }, OPC), /AAAA-MM-DD y existir/);
    await assert.rejects(openValidate.validate({ establishment: LOCAL, day: '2026-11-06', shift: 'all' }, OPC), /«day» o «night»/);
    await assert.rejects(openValidate.validate({ day: '2026-11-06', shift: 'day' }, OPC), /Falta el establecimiento/);
});

test('el resumen del día pide el día; el local es opcional', async () => {
    assert.deepEqual(await summaryQueryValidate.validate({ day: '2026-11-06' }, OPC), { day: '2026-11-06' });
    await assert.rejects(summaryQueryValidate.validate({}, OPC), /Falta el día operativo/);
    await assert.rejects(summaryQueryValidate.validate({ day: '2026-11-06', establishment: 'nope' }, OPC), /ObjectId/);
});

test('una marca: verificación 1 o 2, lo que dice o null para quitarla, y el toque opcional', async () => {
    const rotation = await checkValidate.validate({ pass: '2', rotation: ROTACION, status: 'notFound', note: '  no está  ' }, OPC);
    assert.deepEqual(rotation, { pass: 2, rotation: ROTACION, touch: null, status: 'notFound', note: 'no está' });

    const cleared = await checkValidate.validate({ pass: 1, rotation: ROTACION, touch: TOQUE, status: null }, OPC);
    assert.equal(cleared.status, null);
    assert.equal(cleared.touch, TOQUE);

    await assert.rejects(checkValidate.validate({ pass: 3, rotation: ROTACION, status: 'confirmed' }, OPC), /1 o 2/);
    await assert.rejects(checkValidate.validate({ pass: 1, rotation: ROTACION, status: 'maybe' }, OPC), /«confirmed» o «notFound»/);
    await assert.rejects(checkValidate.validate({ pass: 1, rotation: ROTACION }, OPC), /Falta lo que dice la verificación/);
});

test('una rotación recuperada es de una mesa y trae su hora de Ocupa', async () => {
    const valid = await recoveredRotationValidate.validate({ pass: 1, tableNumber: ' 12 ', hourOccupies: '13:05:00' }, OPC);
    assert.deepEqual(valid, { pass: 1, tableNumber: '12', hourOccupies: '13:05:00', hourFirstAttention: '', breakUp: '', tableCleaning: '' });

    await assert.rejects(recoveredRotationValidate.validate({ pass: 1, tableNumber: '#110', hourOccupies: '13:05:00' }, OPC), /no un pedido para llevar/);
    await assert.rejects(recoveredRotationValidate.validate({ pass: 1, tableNumber: '12' }, OPC), /Falta la hora de Ocupa/);
    await assert.rejects(recoveredRotationValidate.validate({ pass: 1, tableNumber: '12', hourOccupies: '1:05' }, OPC), /HH:MM:SS/);
});

test('un toque recuperado trae su gerente y su hora de inicio', async () => {
    const valid = await recoveredTouchValidate.validate({ pass: 2, name: 'G1', hourTouch: '13:10:00', hourTouchFinish: '13:10:40' }, OPC);
    assert.deepEqual(valid, { pass: 2, ref: null, name: 'G1', hourTouch: '13:10:00', hourTouchFinish: '13:10:40' });

    await assert.rejects(recoveredTouchValidate.validate({ pass: 1, hourTouch: '13:10:00' }, OPC), /Falta el gerente/);
    await assert.rejects(recoveredTouchValidate.validate({ pass: 1, name: 'G1' }, OPC), /Falta la hora de inicio/);
});

test('cerrar pide qué verificación', async () => {
    assert.deepEqual(await closeValidate.validate({ pass: 1 }, OPC), { pass: 1 });
    await assert.rejects(closeValidate.validate({}, OPC), /Falta qué verificación/);
});



//  ── LAS HORAS Y EL TURNO ────────────────────────────────────────────────────

test('una hora del día operativo: antes de las 08:00 es de la madrugada siguiente, en Caracas', () => {
    assert.equal(operationalInstant('2026-11-06', '13:05:00').toISOString(), '2026-11-06T17:05:00.000Z');
    assert.equal(operationalInstant('2026-11-06', '02:10:00').toISOString(), '2026-11-07T06:10:00.000Z');
    assert.equal(operationalInstant('2026-11-06', '08:00:00').toISOString(), '2026-11-06T12:00:00.000Z');
    assert.equal(operationalInstant('2026-11-06', '25:00:00'), null);
    assert.equal(dayKeyOf(new Date('2026-11-06T00:00:00.000Z')), '2026-11-06');
    assert.equal(secondsOfClock('13:05:10'), 47110);
    assert.equal(secondsOfClock('nada'), null);
});

test('el turno: el que trae la rotación; si no, el de su hora de Ocupa o el del momento en que nació', () => {
    assert.equal(shiftOfRotation({ shift: 'night', hourOccupies: '12:00:00' }), 'night');
    assert.equal(shiftOfRotation({ hourOccupies: '12:30:12' }), 'day');
    assert.equal(shiftOfRotation({ hourOccupies: '17:30:00' }), 'day');      //  la primera mitad del cambio de la tarde
    assert.equal(shiftOfRotation({ hourOccupies: '18:00:00' }), 'night');    //  la segunda
    assert.equal(shiftOfRotation({ hourOccupies: '07:30:00' }), 'night');    //  el cambio de la mañana es de la noche, que termina
    assert.equal(shiftOfRotation({ hourOccupies: '', date: '2026-11-06T16:00:00Z' }), 'day');   //  12:00 en Caracas
    assert.equal(shiftOfRotation({}), null);
});

test('se verifican las rotaciones de mesa del turno; los pedidos para llevar no', () => {
    assert.equal(isVerifiable({ tableNumber: '2', shift: 'night' }, 'night'), true);
    assert.equal(isVerifiable({ tableNumber: '2', shift: 'night' }, 'day'), false);
    assert.equal(isVerifiable({ tableNumber: '#110', shift: 'night' }, 'night'), false);
    assert.equal(isVerifiable({ tableNumber: '5', takeOut: true, shift: 'night' }, 'night'), false);
});



//  ── LAS ROTACIONES DEL TURNO ────────────────────────────────────────────────

test('el operador es quien creó la mayoría; en un empate, el que empezó antes', () => {
    const rotations = [
        { createdBy: ANA, date: '2026-11-06T23:10:00Z' },
        { createdBy: LUIS, date: '2026-11-06T23:00:00Z' },
        { createdBy: { _id: ANA, name: 'Ana' }, date: '2026-11-06T23:20:00Z' },
    ];
    assert.equal(String(majorityCreator(rotations)), ANA);
    assert.equal(String(majorityCreator(rotations.slice(0, 2))), LUIS);
    assert.equal(majorityCreator([]), null);
});

test('poner al día: entran las nuevas y sus toques, y lo ya marcado se queda', () => {
    const before = [entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t-borrado', { first: confirmed })] })];
    const rotations = [
        { _id: 'r1', touch: [{ _id: 't1' }, { _id: 't2' }] },
        { _id: 'r2', touch: [{ _id: 't3' }] },
    ];

    const { entries, added, removed } = syncEntries(before, rotations);

    assert.equal(added, 1);
    assert.equal(removed, 0);
    assert.deepEqual(entries.map(item => item.rotation), ['r1', 'r2']);
    assert.equal(entries[0].first, confirmed, 'la marca de la rotación sigue');
    assert.deepEqual(entries[0].touches.map(item => [item.touch, item.first?.status ?? null]), [['t1', 'confirmed'], ['t2', null]], 'el toque borrado sale y el nuevo entra');
    assert.deepEqual(entries[1].touches.map(item => item.touch), ['t3']);
    assert.equal(entries[1].origin, 'operator');
});

test('poner al día: una que ya no es del turno sale; una recuperada por la verificación se queda', () => {
    const before = [entry('r1'), entry('r-cambiada'), entry('r-recuperada', { origin: 'verification', first: confirmed })];
    const { entries, removed } = syncEntries(before, [{ _id: 'r1', touch: [] }]);
    assert.deepEqual(entries.map(item => item.rotation), ['r1', 'r-recuperada']);
    assert.equal(removed, 1);
});

test('las que anotó el operador son todas menos las recuperadas', () => {
    const rotations = [{ _id: 'r1' }, { _id: 'r2' }];
    assert.deepEqual(operatorRotations([entry('r1'), entry('r2', { origin: 'verification' })], rotations), [{ _id: 'r1' }]);
});

test('buscar una rotación (también poblada) y uno de sus toques', () => {
    const entries = [entry({ _id: 'r1' }, { touches: [touchEntry('t1')] })];
    assert.equal(findEntry(entries, 'r1').entry, entries[0]);
    assert.equal(findEntry(entries, 'r1', 't1').touchEntry, entries[0].touches[0]);
    assert.equal(findEntry(entries, 'r1', 't9'), null);
    assert.equal(findEntry(entries, 'r9'), null);
});



//  ── LAS DOS VERIFICACIONES ──────────────────────────────────────────────────

test('la marca: lo que dice, quién y cuándo; null la quita', () => {
    const now = new Date('2026-11-07T15:00:00Z');
    assert.deepEqual(checkOf({ status: 'confirmed', note: 'ok' }, VERIFICADORA, now), { status: 'confirmed', note: 'ok', checkedBy: VERIFICADORA, checkedAt: now });
    assert.equal(checkOf({ status: null }, VERIFICADORA, now), null);
    assert.equal(passKey(1), 'first');
    assert.equal(passKey('2'), 'second');
});

test('lo que queda: la segunda manda sobre la primera', () => {
    assert.equal(finalCheck({ first: confirmed, second: notFound }), notFound);
    assert.equal(finalCheck({ first: confirmed, second: null }), confirmed);
    assert.equal(finalCheck({ first: null, second: null }), null);
});

test('el avance cuenta rotaciones y toques; los toques de una que no existe no hay que mirarlos', () => {
    const entries = [
        entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t2')] }),
        entry('r2', { first: notFound, touches: [touchEntry('t3'), touchEntry('t4')] }),
        entry('r3'),
    ];
    assert.deepEqual(passProgress(entries, 1), { checked: 5, total: 7 });
    assert.deepEqual(passProgress(entries, 2), { checked: 0, total: 7 });
    assert.deepEqual(passProgress([], 1), { checked: 0, total: 0 });
});

test('la segunda empieza cuando se cierra la primera, y una cerrada ya no cambia', () => {
    assert.equal(passProblem({}, 1), null);
    assert.match(passProblem({}, 2), /empieza cuando se cierra la 1/);
    assert.equal(passProblem({ firstClosedAt: new Date() }, 2), null);
    assert.match(passProblem({ firstClosedAt: new Date() }, 1), /ya está cerrada/);
    assert.match(passProblem({ firstClosedAt: new Date(), secondClosedAt: new Date() }, 2), /ya está cerrada/);
});

test('cerrar pide todo marcado', () => {
    const pending = { rotations: [entry('r1', { first: confirmed, touches: [touchEntry('t1')] }), entry('r2')] };
    assert.match(closeProblem(pending, 1), /Faltan 2 por revisar en la verificación 1/);

    const done = { rotations: [entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: notFound })] }), entry('r2', { first: notFound, touches: [touchEntry('t2')] })] };
    assert.equal(closeProblem(done, 1), null);
    assert.match(closeProblem(done, 2), /empieza cuando se cierra la 1/);
});



//  ── EL RESULTADO ────────────────────────────────────────────────────────────

test('el ejemplo del usuario: 45 anotadas, las 45 en el video y 1 recuperada → 46 son el 100 %', () => {
    const entries = [
        ...Array.from({ length: 45 }, (unused, index) => entry(`r${index}`, { first: confirmed })),
        entry('r-video', { origin: 'verification', first: confirmed }),
    ];
    const { rotations } = totalsOf(entries);
    assert.deepEqual(rotations, { recorded: 45, confirmed: 45, notFound: 0, pending: 0, recovered: 1, total: 46 });
});

test('lo anotado que no está en el video no cuenta en el 100 %; lo que nadie miró queda pendiente', () => {
    const entries = [entry('r1', { first: confirmed }), entry('r2', { first: notFound }), entry('r3')];
    assert.deepEqual(totalsOf(entries).rotations, { recorded: 3, confirmed: 1, notFound: 1, pending: 1, recovered: 0, total: 1 });
});

test('los toques igual, y los de una rotación que no existe tampoco existen', () => {
    const entries = [
        entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t2', { first: notFound }), touchEntry('t-video', { origin: 'verification', first: confirmed })] }),
        entry('r2', { first: notFound, touches: [touchEntry('t3', { first: confirmed })] }),
    ];
    assert.deepEqual(totalsOf(entries).touches, { recorded: 3, confirmed: 1, notFound: 2, pending: 0, recovered: 1, total: 2 });
});

test('el resultado sale de lo que quedó: la segunda corrige a la primera', () => {
    const entries = [
        entry('r1', { first: confirmed, second: notFound }),
        entry('r-video', { origin: 'verification', first: confirmed, second: notFound }),
    ];
    assert.deepEqual(totalsOf(entries).rotations, { recorded: 1, confirmed: 0, notFound: 1, pending: 0, recovered: 0, total: 0 });
});

test('la verificación sale con su resumen: el avance de cada una y el resultado de ahora', () => {
    const verification = { _id: 'v1', rotations: [entry('r1', { first: confirmed })] };
    const { summary } = withSummary(verification);
    assert.deepEqual(summary.first, { checked: 1, total: 1 });
    assert.deepEqual(summary.second, { checked: 0, total: 1 });
    assert.equal(summary.totals.rotations.total, 1);
});



//  ── EL RESUMEN DEL DÍA ──────────────────────────────────────────────────────

test('el día de cada local: sus turnos con rotaciones de mesa y cómo van sus verificaciones', () => {
    const rotations = [
        { establishment: LOCAL, shift: 'day', tableNumber: '2' },
        { establishment: LOCAL, shift: 'day', tableNumber: '4' },
        { establishment: LOCAL, hourOccupies: '20:15:00', tableNumber: '6' },
        { establishment: LOCAL, shift: 'night', tableNumber: '#110' },
        { establishment: ANA, shift: 'day', tableNumber: '1' },
    ];
    const closedAt = new Date('2026-11-07T14:00:00Z');
    const verifications = [{
        _id: 'v1', establishment: LOCAL, shift: 'day', operator: LUIS, firstClosedAt: closedAt, firstVerifier: VERIFICADORA,
        rotations: [entry('r1', { first: confirmed }), entry('r2', { first: confirmed })],
    }];

    const [local, other] = summarizeDay(rotations, verifications);

    assert.equal(local.establishment, LOCAL);
    assert.deepEqual(local.shifts.map(slot => [slot.shift, slot.rotations]), [['day', 2], ['night', 1]], 'el pedido para llevar no cuenta');
    assert.deepEqual(local.shifts[0].verification.first, { checked: 2, total: 2, closedAt, verifiedBy: VERIFICADORA, checkers: [{ user: VERIFICADORA, checked: 2 }] });
    assert.deepEqual(local.shifts[0].verification.second, { checked: 0, total: 2, closedAt: null, verifiedBy: null, checkers: [] });
    assert.equal(local.shifts[1].verification, null, 'la noche nadie la abrió');
    assert.deepEqual(other.shifts.map(slot => slot.shift), ['day']);

    //  Con las personas, cada verificador lleva su nombre y su foto
    const [withPeople] = summarizeDay(rotations, verifications, [{ _id: VERIFICADORA, name: 'Ana', surName: 'Pérez', img: 'ana.jpg' }]);
    assert.deepEqual(withPeople.shifts[0].verification.first.checkers, [{ user: { _id: VERIFICADORA, name: 'Ana', surName: 'Pérez', img: 'ana.jpg' }, checked: 2 }]);
});

test('checkersOfPass: cuánto marcó cada verificador, contando como el avance (rotaciones y toques)', async () => {
    const { checkersOfPass } = await import('../src/apiServises/shiftVerification/shiftVerification.lib.js');
    const by = (status, user) => ({ status, note: '', checkedBy: user, checkedAt: new Date('2026-11-28T17:00:00Z') });

    const entries = [
        //  Luis marcó la rotación y sus dos toques
        entry('r1', { first: by('confirmed', LUIS), touches: [touchEntry('t1', { first: by('confirmed', LUIS) }), touchEntry('t2', { first: by('notFound', LUIS) })] }),
        //  Ana la dijo «no está»: sus tres toques cuentan para ella, aunque no los marcara uno a uno
        entry('r2', { first: by('notFound', ANA), touches: [touchEntry('t3'), touchEntry('t4'), touchEntry('t5')] }),
        //  Ana la marcó, y un toque lo marcó Luis (con el _id poblado); el otro, nadie
        entry('r3', { first: by('confirmed', { _id: ANA, name: 'Ana' }), touches: [touchEntry('t6', { first: by('confirmed', { _id: LUIS }) }), touchEntry('t7')] }),
        //  Sin marcar
        entry('r4'),
    ];

    assert.deepEqual(checkersOfPass(entries, 1), [{ user: ANA, checked: 5 }, { user: LUIS, checked: 4 }]);
    const { checked } = passProgress(entries, 1);
    assert.equal(checked, 9, 'entre los dos suman lo revisado');
    assert.deepEqual(checkersOfPass(entries, 2), [], 'la 2 no la ha mirado nadie');
    assert.deepEqual(checkersOfPass(undefined, 1), []);
});



//  ── EL MODELO ───────────────────────────────────────────────────────────────

test('el modelo: una por local, día y turno, con sus tres personas y las rotaciones con sus marcas', () => {
    const verification = new ShiftVerificationModel({
        establishment: LOCAL,
        operationalDate: new Date('2026-11-06T00:00:00Z'),
        shift: 'night',
        operator: ANA,
        rotations: [{ rotation: ROTACION, first: { status: 'confirmed', checkedBy: VERIFICADORA }, touches: [{ touch: TOQUE }] }],
    });
    assert.equal(verification.validateSync(), undefined);
    assert.equal(verification.rotations[0].origin, 'operator');
    assert.equal(verification.rotations[0].second, null);
    assert.equal(verification.rotations[0].touches[0].origin, 'operator');
    assert.equal(verification.firstVerifier, null);
    assert.equal(verification.totals, null);

    const unique = ShiftVerificationModel.schema.indexes().find(([fields]) => fields.establishment === 1 && fields.operationalDate === 1 && fields.shift === 1);
    assert.equal(unique?.[1]?.unique, true);
});

test('el modelo rechaza un turno que no existe y una marca sin lo que dice', () => {
    const wrongShift = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'evening' });
    assert.ok(wrongShift.validateSync()?.errors?.shift);

    const noStatus = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', rotations: [{ rotation: ROTACION, first: { checkedBy: VERIFICADORA } }] });
    assert.ok(noStatus.validateSync()?.errors?.['rotations.0.first.status']);
});

test('viaja poblado: el local, las tres personas, cada rotación con quién la creó y quién hizo cada cosa', () => {
    assert.deepEqual(PEOPLE.map(item => item.path), [
        'establishment', 'operator', 'firstVerifier', 'secondVerifier', 'rotations.rotation',
        'rotations.first.checkedBy', 'rotations.second.checkedBy', 'rotations.touches.first.checkedBy', 'rotations.touches.second.checkedBy',
        'history.user', 'comments.user',
    ]);
    const byPath = new Map(PEOPLE.map(item => [item.path, item]));
    assert.match(byPath.get('comments.user').select, /img/);   // quien comenta, con su foto
    for (const path of ['rotations.first.checkedBy', 'rotations.touches.second.checkedBy']) assert.match(byPath.get(path).select, /img/);   // quien marca, también
    const rotation = byPath.get('rotations.rotation').select;
    for (const field of ['hourOccupies', 'touch', 'firstAttentionDelay', 'cleaningDelay', 'status', 'closedAt', 'updatedBy']) assert.match(rotation, new RegExp(field));
    //  Quién la creó y quién la siguió llevando, los dos con su foto
    const nested = byPath.get('rotations.rotation').populate;
    assert.deepEqual(nested.map(item => item.path), ['createdBy', 'updatedBy']);
    for (const item of nested) assert.match(item.select, /img/);
});


// ── LAS MARCAS PARA MESAS: quién verificó cada rotación y cada toque, con el id de Mesas ──

test('marksOf: solo lo marcado, con el clientId de Mesas, la verificación que lo dijo y quién (con su foto)', async () => {
    const { marksOf, checkersOf, verificationMarksEvent } = await import('../src/apiServises/shiftVerification/shiftVerification.lib.js');
    const LOCAL = '6650a1b2c3d4e5f6a7b8c900';
    const ANA = '6650a1b2c3d4e5f6a7b8c9a1';
    const LUIS = '6650a1b2c3d4e5f6a7b8c9a2';
    const at = new Date('2026-11-28T17:47:00.000Z');
    const check = (status, user) => ({ status, note: '', checkedBy: user, checkedAt: at });

    const verification = {
        _id: '6650a1b2c3d4e5f6a7b8c9f0',
        establishment: { _id: LOCAL, name: 'Francisca Doral' },
        operationalDate: new Date('2026-11-28T00:00:00.000Z'),
        shift: 'day',
        rotations: [
            { rotation: 'r1', origin: 'operator', first: check('confirmed', ANA), second: check('notFound', { _id: LUIS, name: 'Luis' }), touches: [
                { touch: 't1', origin: 'operator', first: check('confirmed', ANA), second: null },
                { touch: 't2', origin: 'operator', first: null, second: null },
            ] },
            //  Sin marca en la rotación pero con un toque marcado: sale
            { rotation: { _id: 'r2' }, origin: 'operator', first: null, second: null, touches: [{ touch: 't3', first: check('notFound', ANA), second: null }] },
            //  Nada marcado: no sale
            { rotation: 'r3', origin: 'operator', first: null, second: null, touches: [] },
        ],
    };
    const rotations = [
        { _id: 'r1', clientId: 'mesa-10', touch: [{ _id: 't1', clientId: 'toque-1' }, { _id: 't2', clientId: 'toque-2' }] },
        { _id: 'r2', clientId: 'mesa-23', touch: [{ _id: 't3', clientId: 'toque-3' }] },
        { _id: 'r3', clientId: 'mesa-27', touch: [] },
    ];
    const people = [{ _id: ANA, name: 'Ana', surName: 'Pérez', img: 'https://api/user/multimedia/ana.jpg' }, { _id: LUIS, name: 'Luis', surName: 'Rojas' }];

    assert.deepEqual(checkersOf(verification.rotations).sort(), [ANA, LUIS].sort());

    const marks = marksOf(verification, rotations, people);
    assert.equal(marks.establishment, LOCAL);
    assert.equal(marks.day, '2026-11-28');
    assert.equal(marks.shift, 'day');
    assert.deepEqual(marks.rotations.map(item => item.clientId), ['mesa-10', 'mesa-23']);

    const [diez, veintitres] = marks.rotations;
    assert.deepEqual(diez.first, { status: 'confirmed', pass: 1, at, by: { _id: ANA, name: 'Ana', surName: 'Pérez', img: 'https://api/user/multimedia/ana.jpg' } });
    assert.equal(diez.second.status, 'notFound');
    assert.equal(diez.second.pass, 2);
    assert.equal(diez.second.by.surName, 'Rojas');
    assert.equal(diez.second.by.img, '');
    assert.deepEqual(diez.touches.map(touch => [touch.touch, touch.clientId, touch.origin, touch.first?.status ?? null]), [['t1', 'toque-1', 'operator', 'confirmed']]);
    assert.equal(diez.origin, 'operator', 'quién la anotó: el operador o la verificación');
    assert.equal(veintitres.first, null);
    assert.deepEqual(veintitres.touches.map(touch => [touch.clientId, touch.first.status]), [['toque-3', 'notFound']]);

    //  Quien marcó y ya no está en la base: la marca sale, sin persona
    assert.equal(marksOf(verification, rotations, []).rotations[0].first.by, null);

    assert.equal(verificationMarksEvent(LOCAL), `verification-marks:${LOCAL}`);
});

test('las rotaciones abiertas entran en la verificación, y sus marcas no se pierden al volver a subirlas', () => {
    //  Una abierta es una rotación más para syncEntries: lo que importa es que su toque conserve el _id (keepIds)
    const abierta = { _id: 'r1', status: 'open', hourOccupies: '12:00:00', tableNumber: '10', touch: [{ _id: 't1' }] };
    const marcada = [{ rotation: 'r1', origin: 'operator', first: { status: 'confirmed' }, second: null, touches: [{ touch: 't1', origin: 'operator', first: { status: 'confirmed' }, second: null }] }];
    const { entries } = syncEntries(marcada, [abierta]);
    assert.equal(entries[0].touches[0].first.status, 'confirmed');

    //  Y un toque nuevo que llega de Mesas entra sin marcar
    const { entries: conNuevo } = syncEntries(marcada, [{ ...abierta, touch: [{ _id: 't1' }, { _id: 't2' }] }]);
    assert.deepEqual(conNuevo[0].touches.map(touch => [touch.touch, touch.first?.status ?? null]), [['t1', 'confirmed'], ['t2', null]]);
});



//  ── EL HISTORIAL ────────────────────────────────────────────────────────────

test('el historial apunta quién, qué, en cuál de las dos y de qué marca a cuál', () => {
    const now = new Date('2026-11-07T16:00:00Z');
    assert.deepEqual(historyEntry({ action: 'mark', userId: VERIFICADORA, pass: '2', rotation: ROTACION, from: 'confirmed', to: 'notFound', note: 'Mesa 4 a las 13:05:00', now }), {
        at: now, user: VERIFICADORA, action: 'mark', pass: 2, rotation: ROTACION, touch: null, from: 'confirmed', to: 'notFound', note: 'Mesa 4 a las 13:05:00',
    });
    //  Tomarla no es de ninguna rotación
    const claim = historyEntry({ action: 'claim', userId: ANA, pass: 1, now });
    assert.equal(claim.rotation, null);
    assert.equal(claim.from, null);
    assert.equal(claim.note, '');
});

test('el modelo guarda el historial y rechaza una acción que no existe o sin quién', () => {
    assert.deepEqual(HISTORY_ACTIONS, ['claim', 'resume', 'take', 'release', 'mark', 'recoverRotation', 'recoverTouch', 'close', 'correctTable', 'correctManager', 'correctTouchTime', 'correctOccupies', 'correctFirstAttention', 'correctBreakUp', 'correctCleaning']);
    const valid = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', history: [historyEntry({ action: 'close', userId: ANA, pass: 1 })] });
    assert.equal(valid.validateSync(), undefined);
    assert.equal(valid.history[0].action, 'close');

    const wrong = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', history: [{ action: 'borrar', user: ANA }, { action: 'mark' }] });
    const errors = wrong.validateSync()?.errors ?? {};
    assert.ok(errors['history.0.action']);
    assert.ok(errors['history.1.user']);
});



//  ── LAS DEMORAS ─────────────────────────────────────────────────────────────

test('los límites del local; sin configurar (o en cero), el general de Jarvis Express', () => {
    assert.equal(DEFAULT_LIMIT, '00:03:30');
    assert.deepEqual(limitsOf({ firstAtenttion: '00:02:00', TableCleaning: '00:05:00' }), { attention: '00:02:00', cleaning: '00:05:00' });
    assert.deepEqual(limitsOf({ firstAtenttion: '00:00:00', TableCleaning: '' }), { attention: DEFAULT_LIMIT, cleaning: DEFAULT_LIMIT });
    assert.deepEqual(limitsOf(null), { attention: DEFAULT_LIMIT, cleaning: DEFAULT_LIMIT });
});

test('lo que pasó entre dos horas, también pasada la medianoche', () => {
    assert.equal(elapsedBetween('13:00:00', '13:04:10'), 250);
    assert.equal(elapsedBetween('23:59:00', '00:01:00'), 120);
    assert.equal(elapsedBetween('13:00:00', ''), null);
    assert.equal(elapsedBetween(null, '13:00:00'), null);
});

test('las demoras: las que pasan del límite y las reportadas, sin las mesas que no están en el video', () => {
    assert.deepEqual(DELAY_KINDS, ['attention', 'cleaning']);
    const MESA_LENTA = '507f1f77bcf86cd799439041';
    const MESA_SUCIA = '507f1f77bcf86cd799439042';
    const MESA_BIEN = '507f1f77bcf86cd799439043';
    const MESA_FANTASMA = '507f1f77bcf86cd799439044';
    const rotations = [
        { _id: MESA_LENTA, hourOccupies: '13:00:00', hourFirstAttention: '13:05:00', breakUp: '14:00:00', tableCleaning: '14:01:00', firstAttentionDelay: 'novedad1' },
        { _id: MESA_SUCIA, hourOccupies: '15:00:00', hourFirstAttention: '15:01:00', breakUp: '23:58:00', tableCleaning: '00:03:00', firstAttentionDelay: null, cleaningDelay: null },
        { _id: MESA_BIEN, hourOccupies: '16:00:00', hourFirstAttention: '16:01:00', breakUp: '17:00:00', tableCleaning: '17:01:00' },
        { _id: MESA_FANTASMA, hourOccupies: '18:00:00', hourFirstAttention: '18:30:00', breakUp: '', tableCleaning: '' },
    ];
    const entries = [
        entry(MESA_LENTA, { first: confirmed }),
        entry(MESA_SUCIA, { first: confirmed }),
        entry(MESA_BIEN, { first: confirmed }),
        entry(MESA_FANTASMA, { first: confirmed, second: notFound }),
    ];
    const delays = delaysOf(entries, rotations, { attention: '00:03:30', cleaning: '00:03:30' });

    assert.deepEqual(delays.limits, { attention: '00:03:30', cleaning: '00:03:30' });
    assert.equal(delays.attention, 1);   // la lenta (300 s); la fantasma no cuenta: la 2 dijo que no está
    assert.equal(delays.cleaning, 1);    // la sucia, pasada la medianoche (300 s)
    assert.equal(delays.reported, 1);    // la lenta la reportó el operador
    assert.deepEqual(delays.items, [
        { rotation: MESA_LENTA, kind: 'attention', seconds: 300, over: true, reported: true },
        { rotation: MESA_SUCIA, kind: 'cleaning', seconds: 300, over: true, reported: false },
    ]);
});

test('una demora reportada entra aunque no pase del límite, y las de una mesa sin horas no', () => {
    const MESA = '507f1f77bcf86cd799439045';
    const reportedOnly = delaysOf(
        [entry(MESA, { first: confirmed })],
        [{ _id: MESA, hourOccupies: '13:00:00', hourFirstAttention: '13:01:00', breakUp: '', tableCleaning: '', cleaningDelay: 'novedad2' }],
        { attention: '00:03:30', cleaning: '00:03:30' },
    );
    assert.equal(reportedOnly.attention, 0);
    assert.equal(reportedOnly.cleaning, 0);
    assert.equal(reportedOnly.reported, 1);
    assert.deepEqual(reportedOnly.items, [{ rotation: MESA, kind: 'cleaning', seconds: null, over: false, reported: true }]);

    const model = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', delays: reportedOnly });
    assert.equal(model.validateSync(), undefined);
    assert.equal(model.delays.items[0].kind, 'cleaning');
});



// ── LOS COMENTARIOS DE CADA VERIFICACIÓN ──────────────────────────────

test('un comentario: de la 1 o de la 2, con texto, y si apunta a algo, a una rotación', async () => {
    const ok = await commentValidate.validate({ pass: 1, rotation: ROTACION, text: '  La mesa 14 sí estaba, se ve a las 19:22  ', user: LUIS }, OPC);
    assert.deepEqual(ok, { pass: 1, rotation: ROTACION, text: 'La mesa 14 sí estaba, se ve a las 19:22' });   // quién, de la sesión
    assert.equal((await commentValidate.validate({ pass: 2, text: 'Todo bien' }, OPC)).rotation, null);

    await assert.rejects(commentValidate.validate({ pass: 3, text: 'x' }, OPC), /1 o 2/);
    await assert.rejects(commentValidate.validate({ pass: 1, text: '   ' }, OPC), /Falta el comentario/);
    await assert.rejects(commentValidate.validate({ pass: 1, rotation: 'mesa-14', text: 'x' }, OPC), /rotación debe ser un ObjectId/);
    await assert.rejects(commentValidate.validate({ pass: 1, text: 'x'.repeat(COMMENT_MAX + 1) }, OPC), /1000 caracteres/);
    assert.equal((await commentValidate.validate({ pass: 1, text: 'x'.repeat(COMMENT_MAX) }, OPC)).text.length, COMMENT_MAX);
});

test('editar un comentario solo cambia el texto; a qué apunta, no', async () => {
    assert.deepEqual(await commentEditValidate.validate({ text: ' Corregido ', pass: 2, rotation: ROTACION }, OPC), { text: 'Corregido' });
    await assert.rejects(commentEditValidate.validate({ text: '' }, OPC), /Falta el comentario/);
    await assert.rejects(commentIdValidate.validate('uno'), /comentario debe ser un ObjectId/);
});

test('un comentario que apunta a una rotación: tiene que ser de la verificación', () => {
    const verification = { rotations: [entry(ROTACION, { first: confirmed })] };
    assert.equal(commentProblem(verification, { rotation: ROTACION }), null);
    assert.equal(commentProblem(verification, { rotation: null }), null);
    assert.match(commentProblem(verification, { rotation: '507f1f77bcf86cd799439099' }), /no está en esta verificación/);
});

test('editar o borrar un comentario: solo quien lo escribió', () => {
    const COMENTARIO = '507f1f77bcf86cd799439061';
    const verification = { comments: [{ _id: COMENTARIO, pass: 1, text: 'Hola', user: LUIS }] };
    assert.equal(commentOf(verification, COMENTARIO)?.text, 'Hola');
    assert.equal(commentOf(verification, '507f1f77bcf86cd799439062'), null);
    assert.equal(commentOwnerProblem(commentOf(verification, COMENTARIO), LUIS), null);
    assert.equal(commentOwnerProblem({ user: { _id: LUIS, name: 'Luis' } }, LUIS), null);   // poblado, también
    assert.match(commentOwnerProblem(commentOf(verification, COMENTARIO), ANA), /Solo quien escribió/);
});

test('el modelo guarda los comentarios con su _id, su verificación y quién; sin texto o de una verificación 3, no', () => {
    const model = new ShiftVerificationModel({
        establishment: LOCAL, operationalDate: new Date(), shift: 'day',
        comments: [{ pass: 1, rotation: ROTACION, text: 'La 14 sí estaba', user: LUIS }],
    });
    assert.equal(model.validateSync(), undefined);
    assert.ok(model.comments[0]._id);
    assert.equal(model.comments[0].editedAt, null);
    assert.ok(model.comments[0].at instanceof Date);

    const wrong = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', comments: [{ pass: 3, user: LUIS }] });
    const errors = wrong.validateSync()?.errors ?? {};
    assert.ok(errors['comments.0.pass']);
    assert.ok(errors['comments.0.text']);
    assert.deepEqual(new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day' }).comments.length, 0);
});


// La marca de un toque llega a la base aunque la verificación se ponga al día justo antes (controller.check llama a
// refreshEntries y luego marca): sin setEntries, Mongoose no mandaba nada y la marca se perdía («al verificar un toque
// se deselecciona el otro»). Sin base de datos: getChanges() es lo que save() mandaría.
test('setEntries: tras poner la verificación al día, la marca de un toque se guarda y lo demás se queda', () => {
    const SEGUNDO_TOQUE = '507f1f77bcf86cd799439032';
    const verification = ShiftVerificationModel.hydrate({
        _id: '507f1f77bcf86cd799439041', establishment: LOCAL, operationalDate: new Date('2026-11-28T00:00:00.000Z'), shift: 'day',
        rotations: [{
            rotation: ROTACION, origin: 'operator', first: { status: 'confirmed', note: '', checkedBy: ANA, checkedAt: new Date() }, second: null,
            touches: [
                { touch: TOQUE, origin: 'operator', first: null, second: null },
                { touch: SEGUNDO_TOQUE, origin: 'operator', first: { status: 'confirmed', note: '', checkedBy: ANA, checkedAt: new Date() }, second: null },
            ],
        }],
        history: [], comments: [],
    });
    const rotations = [{ _id: ROTACION, shift: 'day', tableNumber: '12', hourOccupies: '12:00:00', touch: [{ _id: TOQUE }, { _id: SEGUNDO_TOQUE }] }];

    const { entries } = syncEntries(verification.rotations.map(entry => entry.toObject()), rotations);
    setEntries(verification, entries);
    findEntry(verification.rotations, ROTACION, TOQUE).touchEntry[passKey(1)] = checkOf({ status: 'confirmed' }, ANA);

    const sent = verification.getChanges().$set?.rotations;
    assert.ok(sent, 'save() manda las rotaciones');
    assert.equal(sent[0].touches[0].first.status, 'confirmed');
    assert.equal(sent[0].touches[1].first.status, 'confirmed', 'la del otro toque se queda');
    assert.equal(sent[0].first.status, 'confirmed', 'la de la mesa se queda');
});


// recoverRotation creaba la rotación antes de poner la verificación al día, y la rotación entraba DOS veces: como del
// operador sin marcar y como recuperada («se crean dos»). La puesta al día las junta.
test('uniqueEntries: una rotación repetida queda una sola vez, la recuperada, con las marcas de las dos', () => {
    const OTRA = '507f1f77bcf86cd799439022';
    const SEGUNDO_TOQUE = '507f1f77bcf86cd799439033';
    const confirmada = checkOf({ status: 'confirmed', note: 'Recuperada del video' }, VERIFICADORA);
    const segunda = checkOf({ status: 'confirmed' }, LUIS);
    const entries = [
        { rotation: OTRA, origin: 'operator', first: null, second: null, touches: [] },
        { rotation: ROTACION, origin: 'operator', first: null, second: segunda, touches: [{ touch: TOQUE, origin: 'operator', first: checkOf({ status: 'confirmed' }, ANA), second: null }] },
        { rotation: ROTACION, origin: 'verification', first: confirmada, second: null, touches: [{ touch: TOQUE, origin: 'operator', first: null, second: null }, { touch: SEGUNDO_TOQUE, origin: 'verification', first: confirmada, second: null }] },
    ];

    const unique = uniqueEntries(entries);
    assert.deepEqual(unique.map(entry => String(entry.rotation)), [OTRA, ROTACION], 'una vez cada una, en el sitio de la primera');
    const merged = unique[1];
    assert.equal(merged.origin, 'verification', 'manda la recuperada');
    assert.equal(merged.first.status, 'confirmed');
    assert.equal(merged.second, segunda, 'la marca de la 2 de la copia no se pierde');
    assert.deepEqual(merged.touches.map(touch => String(touch.touch)), [TOQUE, SEGUNDO_TOQUE], 'cada toque una vez');
    assert.equal(merged.touches[0].first.status, 'confirmed', 'el toque marcado en la copia sigue marcado');
    assert.deepEqual(uniqueEntries(unique), unique, 'sin repetidas, no cambia nada');
});

test('syncEntries: la rotación recuperada que entró dos veces sale una sola, recuperada y marcada', () => {
    const recuperada = { _id: ROTACION, shift: 'day', tableNumber: '32', hourOccupies: '10:45:03', recovered: true, touch: [] };
    const marca = checkOf({ status: 'confirmed', note: 'Recuperada del video' }, VERIFICADORA);
    const { entries, removed } = syncEntries([
        { rotation: ROTACION, origin: 'operator', first: null, second: null, touches: [] },
        { rotation: ROTACION, origin: 'verification', first: marca, second: null, touches: [] },
    ], [recuperada]);

    assert.equal(entries.length, 1);
    assert.equal(entries[0].origin, 'verification');
    assert.equal(entries[0].first.status, 'confirmed');
    assert.equal(removed, 0, 'juntar no cuenta como quitar');
    assert.deepEqual(passProgress(entries, 1), { checked: 1, total: 1 });
});


// Las correcciones del verificador: el número de mesa (nunca un pedido para llevar) y el gerente de un toque
test('corregir: el número de mesa va limpio y no puede ser un pedido para llevar', async () => {
    assert.deepEqual(await tableCorrectionValidate.validate({ pass: 1, tableNumber: ' 21 ' }, OPC), { pass: 1, tableNumber: '21' });
    await assert.rejects(tableCorrectionValidate.validate({ pass: 1, tableNumber: '#14' }, OPC), /no un pedido para llevar/);
    await assert.rejects(tableCorrectionValidate.validate({ pass: 1, tableNumber: '   ' }, OPC), /Falta el número de mesa/);
    await assert.rejects(tableCorrectionValidate.validate({ pass: 3, tableNumber: '21' }, OPC));
});

test('corregir: el gerente de un toque, con su ref o sin él, y nunca sin nombre', async () => {
    assert.deepEqual(await managerCorrectionValidate.validate({ pass: 2, ref: ANA, name: ' Ana ' }, OPC), { pass: 2, ref: ANA, name: 'Ana' });
    assert.deepEqual(await managerCorrectionValidate.validate({ pass: 1, name: 'Placa vieja' }, OPC), { pass: 1, ref: null, name: 'Placa vieja' });
    await assert.rejects(managerCorrectionValidate.validate({ pass: 1, ref: ANA, name: '' }, OPC), /Falta el gerente/);
    await assert.rejects(managerCorrectionValidate.validate({ pass: 1, ref: 'no-es-un-id', name: 'Ana' }, OPC), /ObjectId/);
    await assert.rejects(touchIdValidate.validate('no-es-un-id'), /ObjectId/);
    assert.equal(await touchIdValidate.validate(TOQUE), TOQUE);
});

test('corregir: las horas de un toque, con inicio siempre y el fin nunca antes del inicio', async () => {
    assert.deepEqual(await touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '12:50:00', hourTouchFinish: '12:50:42' }, OPC), { pass: 1, hourTouch: '12:50:00', hourTouchFinish: '12:50:42' });
    assert.deepEqual(await touchTimeCorrectionValidate.validate({ pass: 2, hourTouch: '12:50:00' }, OPC), { pass: 2, hourTouch: '12:50:00', hourTouchFinish: '' }, 'sin fin, como los toques de antes del campo');
    assert.deepEqual(await touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '12:50:00', hourTouchFinish: '12:50:00' }, OPC), { pass: 1, hourTouch: '12:50:00', hourTouchFinish: '12:50:00' }, 'puede durar 0');
    await assert.rejects(touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '', hourTouchFinish: '12:50:42' }, OPC), /Falta la hora de inicio/);
    await assert.rejects(touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '12:50', hourTouchFinish: '' }, OPC), /HH:MM:SS/);
    await assert.rejects(touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '12:50:00', hourTouchFinish: '12:49:59' }, OPC), /no puede terminar antes de empezar/);
    //  Antes de las 08:00 es de la madrugada siguiente: de las 23:59:30 a las 00:00:20 vale; de las 08:00:10 a las 07:59:59, también (es el día siguiente)
    assert.equal((await touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '23:59:30', hourTouchFinish: '00:00:20' }, OPC)).hourTouchFinish, '00:00:20');
    await assert.rejects(touchTimeCorrectionValidate.validate({ pass: 1, hourTouch: '00:00:20', hourTouchFinish: '23:59:30' }, OPC), /no puede terminar antes de empezar/);
});



//  ── CORREGIR OCUPA, DESOCUPA Y LIMPIEZA (pedido del usuario, 2026-12-05) ──────

test('corregir una hora de la rotación: cuál de las cuatro y la hora, que no puede faltar', async () => {
    assert.deepEqual(await momentTimeCorrectionValidate.validate({ pass: 1, field: 'hourOccupies', value: '13:52:24' }, OPC), { pass: 1, field: 'hourOccupies', value: '13:52:24' });
    assert.deepEqual(await momentTimeCorrectionValidate.validate({ pass: 1, field: 'hourFirstAttention', value: '13:55:00' }, OPC), { pass: 1, field: 'hourFirstAttention', value: '13:55:00' });
    assert.deepEqual(MOMENT_ACTIONS, { hourOccupies: 'correctOccupies', hourFirstAttention: 'correctFirstAttention', breakUp: 'correctBreakUp', tableCleaning: 'correctCleaning' });
    await assert.rejects(momentTimeCorrectionValidate.validate({ pass: 1, field: 'otraHora', value: '13:52:24' }, OPC), /Ocupa, 1ra atención, Desocupa y Limpieza/);
    await assert.rejects(momentTimeCorrectionValidate.validate({ pass: 1, field: 'breakUp', value: '' }, OPC), /Falta la hora corregida/);
    await assert.rejects(momentTimeCorrectionValidate.validate({ pass: 1, value: '13:52:24' }, OPC), /Falta qué hora se corrige/);
});

test('la hora corregida va en orden: Ocupa, 1ra atención, Desocupa, Limpieza (la madrugada va después; las que faltan no cuentan)', () => {
    const rotation = { hourOccupies: '13:00:00', hourFirstAttention: '13:04:00', breakUp: '13:40:00', tableCleaning: '13:45:00' };
    assert.equal(momentOrderProblem(rotation, 'hourOccupies', '13:02:00'), null);
    assert.equal(momentOrderProblem(rotation, 'hourFirstAttention', '12:59:00'), '1ra atención no puede ir antes de Ocupa');
    assert.equal(momentOrderProblem(rotation, 'hourFirstAttention', '13:41:00'), 'Desocupa no puede ir antes de 1ra atención');
    assert.equal(momentOrderProblem(rotation, 'breakUp', '12:59:00'), 'Desocupa no puede ir antes de 1ra atención');
    assert.equal(momentOrderProblem({ hourOccupies: '13:00:00', breakUp: '13:40:00', tableCleaning: '13:45:00' }, 'breakUp', '12:59:00'), 'Desocupa no puede ir antes de Ocupa');
    assert.equal(momentOrderProblem({ hourOccupies: '13:00:00', breakUp: '13:40:00', tableCleaning: '13:45:00' }, 'hourOccupies', '13:50:00'), 'Desocupa no puede ir antes de Ocupa');
    assert.equal(momentOrderProblem(rotation, 'tableCleaning', '13:39:00'), 'Limpieza no puede ir antes de Desocupa');
    assert.equal(momentOrderProblem({ hourOccupies: '23:50:00', breakUp: '', tableCleaning: '' }, 'breakUp', '00:30:00'), null, 'pasada la medianoche');
    assert.equal(momentOrderProblem({ hourOccupies: '13:00:00', breakUp: '', tableCleaning: '' }, 'tableCleaning', '13:20:00'), null, 'sin Desocupa');
});

test('cuánto movió una hora la verificación, también pasada la medianoche; sin la de antes, nada', () => {
    assert.equal(correctionGap('13:00:00', '13:01:00'), 60);
    assert.equal(correctionGap('13:01:00', '13:00:00'), 60);
    assert.equal(correctionGap('23:59:30', '00:00:20'), 50);
    assert.equal(correctionGap('', '13:00:00'), null);
});

test('lo de antes de una corrección es lo de la PRIMERA; de un toque, su hora de inicio', () => {
    const originals = originalTimes([
        { action: 'correctOccupies', rotation: ROTACION, from: '13:10:00', to: '13:11:00' },
        { action: 'correctOccupies', rotation: { _id: ROTACION }, from: '13:11:00', to: '13:12:00' },
        { action: 'correctBreakUp', rotation: ROTACION, from: '', to: '13:40:00' },
        { action: 'correctTouchTime', rotation: ROTACION, touch: TOQUE, from: '13:20:00–13:20:30', to: '13:20:20–13:20:40' },
        { action: 'correctTable', rotation: ROTACION, from: '4', to: '5' },
        { action: 'mark', rotation: ROTACION, from: null, to: 'confirmed' },
    ]);
    assert.equal(originals.get(`${ROTACION}:hourOccupies`), '13:10:00');
    assert.equal(originals.get(`${ROTACION}:breakUp`), '');
    assert.equal(originals.get(`${TOQUE}:touch`), '13:20:00');
    assert.equal(originals.size, 3);
    assert.equal(originalTimes([{ action: 'correctTouchTime', rotation: ROTACION, touch: TOQUE, from: 'sin hora' }]).get(`${TOQUE}:touch`), '');
});



//  ── LA EFECTIVIDAD DEL OPERADOR ─────────────────────────────────────────────
// El turno de día de las pruebas: de las 08:00 a las 18:00

const dayClock = (time) => (time >= '18:00:00' || time < '08:00:00' ? 'night' : 'day');

// rotationOf = «una rotación de verdad», cerrada y bien anotada si no se dice otra cosa
const rotationOf = (_id, fields = {}) => ({ _id, hourOccupies: '13:00:00', hourFirstAttention: '13:02:00', breakUp: '13:40:00', tableCleaning: '13:45:00', status: 'closed', touch: [], ...fields });

test('las tolerancias: 1 minuto en Ocupa, 1ra atención, Desocupa y Limpieza; 30 segundos en un toque', () => {
    assert.equal(MOMENT_TOLERANCE, 60);
    assert.equal(TOUCH_TOLERANCE, 30);
});

test('todo bien anotado es el 100 %: Ocupa, 1ra atención, Desocupa, Limpieza y cada toque', () => {
    const result = effectivenessOf({
        entries: [entry('a', { first: confirmed, touches: [touchEntry('t1', { first: confirmed })] })],
        rotations: [rotationOf('a', { touch: [{ _id: 't1', hourTouch: '13:05:00' }] })],
        history: [], shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.points, 5);
    assert.equal(result.faults, 0);
    assert.equal(result.percent, 100);
    assert.deepEqual(result.occupies, { expected: 1, ok: 1, recovered: 0, missing: 0, late: 0, otherShift: 0 });
    assert.deepEqual(result.firstAttention, { expected: 1, ok: 1, recovered: 0, missing: 0, late: 0, otherShift: 0 });
});

test('una hora corregida resta si se movió MÁS de la tolerancia; justo la tolerancia, no', () => {
    const history = [
        { action: 'correctOccupies', rotation: 'a', from: '13:00:00', to: '13:01:00' },           //  60 s: bien
        { action: 'correctFirstAttention', rotation: 'a', from: '13:02:00', to: '13:03:01' },     //  61 s: resta
        { action: 'correctBreakUp', rotation: 'a', from: '13:40:00', to: '13:41:01' },            //  61 s: resta
        { action: 'correctTouchTime', rotation: 'a', touch: 't1', from: '13:05:00–13:05:20', to: '13:05:30–13:05:50' },   //  30 s: bien
        { action: 'correctTouchTime', rotation: 'a', touch: 't2', from: '13:10:00', to: '13:10:31' },                     //  31 s: resta
    ];
    const result = effectivenessOf({
        entries: [entry('a', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t2', { first: confirmed })] })],
        rotations: [rotationOf('a', { hourOccupies: '13:01:00', hourFirstAttention: '13:03:01', breakUp: '13:41:01', touch: [{ _id: 't1', hourTouch: '13:05:30' }, { _id: 't2', hourTouch: '13:10:31' }] })],
        history, shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.occupies.ok, 1);
    assert.equal(result.firstAttention.late, 1);
    assert.equal(result.breakUp.late, 1);
    assert.deepEqual([result.touches.ok, result.touches.late], [1, 1]);
    assert.equal(result.points, 6);
    assert.equal(result.faults, 3);
    assert.equal(result.percent, 50);
});

test('80 Ocupa piden 80 1ra atención, 80 Desocupa y 80 Limpieza: la que falta en una cerrada, o la que puso la verificación, resta', () => {
    const result = effectivenessOf({
        entries: [entry('a', { first: confirmed }), entry('b', { first: confirmed })],
        rotations: [rotationOf('a', { breakUp: '', tableCleaning: '' }), rotationOf('b', { breakUp: '13:42:00' })],
        history: [{ action: 'correctBreakUp', rotation: 'b', from: '', to: '13:42:00' }],
        shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.breakUp.missing, 2, 'a no la tiene; a b se la puso la verificación');
    assert.equal(result.cleaning.missing, 1);
    assert.equal(result.points, 8);
    assert.equal(result.faults, 3);
    assert.equal(result.percent, 62.5);
});

test('una rotación que cierra en el otro turno, o que sigue abierta sin cerrar, no pide Desocupa ni Limpieza', () => {
    const result = effectivenessOf({
        entries: [entry('a', { first: confirmed }), entry('b', { first: confirmed })],
        rotations: [
            rotationOf('a', { hourOccupies: '17:30:00', hourFirstAttention: '17:32:00', breakUp: '18:20:00', tableCleaning: '18:25:00' }),
            rotationOf('b', { hourFirstAttention: '', breakUp: '', tableCleaning: '', status: 'open' }),
        ],
        history: [], shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.breakUp.otherShift, 1);
    assert.equal(result.cleaning.otherShift, 1);
    assert.equal(result.breakUp.expected, 0);
    assert.equal(result.points, 3, 'las dos Ocupa + 1ra atención de a');
    assert.equal(result.percent, 100);
});

test('lo recuperado resta en todo lo suyo, y lo anotado que no está en el video suma un fallo', () => {
    const result = effectivenessOf({
        entries: [
            entry('a', { first: confirmed, touches: [touchEntry('t1', { origin: 'verification', first: confirmed }), touchEntry('t2', { first: notFound })] }),
            entry('b', { origin: 'verification', first: confirmed }),
            entry('c', { first: notFound }),
            entry('d', { origin: 'verification', first: notFound }),   //  recuperada y luego quitada: no cuenta
        ],
        rotations: [
            rotationOf('a', { touch: [{ _id: 't1', hourTouch: '13:05:00' }, { _id: 't2', hourTouch: '13:06:00' }] }),
            rotationOf('b'), rotationOf('c'), rotationOf('d'),
        ],
        history: [], shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.occupies.recovered, 1);
    assert.equal(result.firstAttention.recovered, 1);
    assert.equal(result.breakUp.recovered, 1);
    assert.equal(result.touches.recovered, 1);
    assert.deepEqual(result.extra, { rotations: 1, touches: 1 });
    //  a: 4 bien + 1 toque recuperado; b: 4 recuperados; c: 1 de más; t2: 1 de más
    assert.equal(result.points, 11);
    assert.equal(result.faults, 7);
    assert.equal(result.percent, 36.4);
});

test('los toques, aparte el PRIMERO de cada mesa (el más temprano de los que pasaron) y los OTROS', () => {
    const result = effectivenessOf({
        entries: [
            //  a: la verificación recuperó uno ANTES del primero del operador: ese pasa a ser el primero
            entry('a', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t-video', { origin: 'verification', first: confirmed }), touchEntry('t2', { first: confirmed })] }),
            //  b: el que era el primero no está en el video: el siguiente pasa a serlo
            entry('b', { first: confirmed, touches: [touchEntry('t3', { first: notFound }), touchEntry('t4', { first: confirmed })] }),
            //  c: pasada la medianoche, las 23:50 van antes que las 00:10; uno sin hora nunca es el primero
            entry('c', { first: confirmed, touches: [touchEntry('t5', { first: confirmed }), touchEntry('t6', { first: confirmed }), touchEntry('t7', { first: confirmed })] }),
        ],
        rotations: [
            rotationOf('a', { touch: [{ _id: 't1', hourTouch: '13:20:00' }, { _id: 't-video', hourTouch: '13:05:00' }, { _id: 't2', hourTouch: '13:30:00' }] }),
            rotationOf('b', { touch: [{ _id: 't3', hourTouch: '13:02:00' }, { _id: 't4', hourTouch: '13:10:00' }] }),
            rotationOf('c', { hourOccupies: '23:40:00', breakUp: '', tableCleaning: '', status: 'open', touch: [{ _id: 't5', hourTouch: '00:10:00' }, { _id: 't6', hourTouch: '23:50:00' }, { _id: 't7', hourTouch: '' }] }),
        ],
        history: [], shift: 'night', shiftOf: dayClock,
    });
    assert.deepEqual(result.firstTouches, { expected: 3, ok: 2, recovered: 1, missing: 0, late: 0, otherShift: 0 }, 'a: t-video; b: t4; c: t6');
    assert.deepEqual(result.otherTouches, { expected: 4, ok: 3, recovered: 0, missing: 1, late: 0, otherShift: 0 }, 't1, t2, t5 y t7 (sin hora)');
    assert.equal(result.touches.expected, result.firstTouches.expected + result.otherTouches.expected);
    assert.equal(result.touches.recovered + result.touches.missing, 2);
    assert.equal(result.extra.touches, 1, 't3 no está en el video');
});

test('la efectividad sale igual de la verificación poblada (sin las rotaciones aparte); sin nada que anotar, null', () => {
    const populated = effectivenessOf({ entries: [entry(rotationOf('a'), { first: confirmed })], history: [], shift: 'day', shiftOf: dayClock });
    assert.equal(populated.points, 4);
    assert.equal(populated.percent, 100);
    assert.equal(effectivenessOf({ entries: [], history: [], shift: 'day' }).percent, null);
});

//  ── LA EFECTIVIDAD DE LA VERIFICACIÓN 1, SEGÚN LA 2 ─────────────────────────

test('la verificación 1: mientras la 2 no toca nada, todo lo suyo queda en pie (100 %)', () => {
    const result = firstPassEffectivenessOf({
        entries: [
            entry('a', { first: confirmed, touches: [touchEntry('t1', { first: confirmed })] }),
            entry('b', { first: notFound }),   //  la quitó la 1 y la 2 no dice otra cosa: bien quitada, no cuenta
        ],
        rotations: [rotationOf('a', { touch: [{ _id: 't1', hourTouch: '13:05:00' }] }), rotationOf('b')],
        history: [], shift: 'day', shiftOf: dayClock,
    });
    assert.equal(result.points, 5);
    assert.equal(result.faults, 0);
    assert.equal(result.percent, 100);
});

test('la verificación 1: resta lo que arregló la 2 (se le escapó, sin hora, corregido, de más); lo nacido después, no', () => {
    const check2 = (status) => ({ ...confirmed, status, checkedBy: LUIS });
    const result = firstPassEffectivenessOf({
        entries: [
            entry('a', { first: confirmed, second: check2('confirmed'), touches: [
                touchEntry('t1', { first: confirmed }),                                         //  bien (la 2 lo movió 20 s)
                touchEntry('t2', { first: notFound, second: check2('confirmed') }),             //  la 1 lo quitó y sí está
                touchEntry('t3', { origin: 'verification', second: check2('confirmed') }),     //  lo recuperó la 2: el primero
                touchEntry('t4', { first: confirmed, second: check2('notFound') }),             //  la 1 lo dio por bueno y no está
            ] }),
            entry('b', { first: notFound, second: check2('confirmed'), touches: [touchEntry('t5')] }),   //  la 1 la quitó y sí está
            entry('c', { origin: 'verification', second: check2('confirmed') }),                         //  la recuperó la 2
            entry('d', { first: confirmed, second: check2('notFound') }),                                 //  de más
            entry('e', { second: check2('confirmed') }),                                                  //  nació después de cerrar la 1
            entry('f', { origin: 'verification', first: confirmed, second: check2('confirmed') }),       //  la recuperó la 1: bien
        ],
        rotations: [
            rotationOf('a', { hourOccupies: '13:02:00', touch: [{ _id: 't1', hourTouch: '13:05:20' }, { _id: 't2', hourTouch: '13:10:00' }, { _id: 't3', hourTouch: '13:03:00' }, { _id: 't4', hourTouch: '13:20:00' }] }),
            rotationOf('b', { touch: [{ _id: 't5', hourTouch: '13:30:00' }] }),
            rotationOf('c'), rotationOf('d'), rotationOf('e'), rotationOf('f'),
        ],
        history: [
            { action: 'correctOccupies', pass: 2, rotation: 'a', from: '13:00:00', to: '13:02:00' },                       //  2 min: corregido
            { action: 'correctTouchTime', pass: 2, rotation: 'a', touch: 't1', from: '13:05:00–13:05:20', to: '13:05:20' },  //  20 s: bien
            { action: 'correctBreakUp', pass: 1, rotation: 'f', from: '13:30:00', to: '13:40:00' },                        //  de la 1: no le resta
            { action: 'correctCleaning', pass: 2, rotation: 'f', from: '', to: '13:45:00' },                                //  la puso la 2: sin hora
        ],
        shift: 'day', shiftOf: dayClock,
    });
    assert.deepEqual(result.occupies, { expected: 4, ok: 1, recovered: 2, missing: 0, late: 1, otherShift: 0 }, 'a corregida; b y c se le escaparon; f bien');
    assert.deepEqual(result.firstAttention, { expected: 4, ok: 2, recovered: 2, missing: 0, late: 0, otherShift: 0 });
    assert.deepEqual(result.breakUp, { expected: 4, ok: 2, recovered: 2, missing: 0, late: 0, otherShift: 0 });
    assert.deepEqual(result.cleaning, { expected: 4, ok: 1, recovered: 2, missing: 1, late: 0, otherShift: 0 });
    assert.deepEqual(result.firstTouches, { expected: 2, ok: 0, recovered: 2, missing: 0, late: 0, otherShift: 0 }, 't3 en a; t5 en b');
    assert.deepEqual(result.otherTouches, { expected: 2, ok: 1, recovered: 1, missing: 0, late: 0, otherShift: 0 }, 't1 bien; t2 se le escapó');
    assert.deepEqual(result.extra, { rotations: 1, touches: 1 }, 'd y t4');
    assert.equal(result.points, 22);
    assert.equal(result.faults, 15);
    assert.equal(result.percent, 31.8);
});

test('el modelo guarda la efectividad del último cierre; null hasta entonces', () => {
    const fresh = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day' });
    assert.equal(fresh.effectiveness, null);
    const closed = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', effectiveness: { percent: 87.5, points: 8, faults: 1 } });
    assert.equal(closed.validateSync(), undefined);
    assert.equal(closed.effectiveness.percent, 87.5);
    assert.equal(fresh.firstPassEffectiveness, null, 'la de la verificación 1, hasta cerrar la 2');
    const reviewed = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'day', firstPassEffectiveness: { percent: 90, points: 10, faults: 1 } });
    assert.equal(reviewed.firstPassEffectiveness.percent, 90);
});



//  ── LO QUE PASA AL OTRO TURNO (pedido del usuario, 2026-12-06) ──────────────
// «En la verificación diurna no quiero traer toques nocturnos»: cada toque va a la verificación del turno de su hora, y
// una rotación diurna que sigue en la noche entra en la nocturna, heredada. El cambio de turno de estas pruebas, a las
// 17:00; la mesa del ejemplo del usuario, sentada a las 16:55 y con la Desocupa a las 17:16.

const clock17 = (time) => (time >= '17:00:00' || time < '08:00:00' ? 'night' : 'day');

// crossing = «la mesa del ejemplo del usuario»: un toque de día, uno de noche, y la Desocupa y la Limpieza de noche
const crossing = (fields = {}) => ({
    _id: 'r1', shift: 'day', tableNumber: '12', hourOccupies: '16:55:00', breakUp: '17:16:00', tableCleaning: '17:20:00', status: 'closed',
    touch: [{ _id: 't1', hourTouch: '16:58:00', shift: 'day' }, { _id: 't2', hourTouch: '17:10:00', shift: 'night' }],
    ...fields,
});

test('el turno de un toque: el que le puso el servidor; sin él, el de su hora y, sin hora, el de su rotación', () => {
    assert.equal(touchShiftOf({ hourTouch: '16:58:00', shift: 'night' }, 'day', clock17), 'night', 'manda el del servidor');
    assert.equal(touchShiftOf({ hourTouch: '17:10:00' }, 'day', clock17), 'night', 'un toque de antes del 2026-12-05, por su hora');
    assert.equal(touchShiftOf({ hourTouch: '' }, 'day', clock17), 'day', 'sin hora, el de su mesa');
    assert.equal(touchShiftOf({ hourTouch: '17:10:00' }, 'day'), 'day', 'sin horario, el de su mesa');
    assert.deepEqual(touchesOfShift(crossing(), 'day', clock17).map(touch => touch._id), ['t1']);
    assert.deepEqual(touchesOfShift(crossing(), 'night', clock17).map(touch => touch._id), ['t2']);
});

test('una rotación diurna que sigue en la noche entra heredada en la nocturna: por un toque nocturno o por su Desocupa o su Limpieza', () => {
    assert.equal(scopeOf(crossing(), 'day', clock17), 'own');
    assert.equal(scopeOf(crossing(), 'night', clock17), 'carried');
    const onlyBreakUp = crossing({ touch: [{ _id: 't1', hourTouch: '16:58:00', shift: 'day' }] });
    assert.equal(crossesInto(onlyBreakUp, 'night', clock17), true, 'el ejemplo del usuario: la Desocupa a las 17:16');
    const onlyCleaning = crossing({ breakUp: '16:59:00', tableCleaning: '17:02:00', touch: [] });
    assert.equal(crossesInto(onlyCleaning, 'night', clock17), true);
    const allDay = crossing({ breakUp: '16:59:00', tableCleaning: '16:59:30', touch: [{ _id: 't1', hourTouch: '16:58:00', shift: 'day' }] });
    assert.equal(scopeOf(allDay, 'night', clock17), null, 'la que acaba de día no pasa');
    assert.equal(scopeOf({ ...crossing(), shift: 'night', hourOccupies: '17:05:00' }, 'night', clock17), 'own');
    assert.equal(scopeOf({ ...crossing(), shift: 'night', hourOccupies: '17:05:00' }, 'day', clock17), null, 'una nocturna nunca pasa a la diurna');
    assert.equal(scopeOf(crossing({ takeOut: true }), 'night', clock17), null, 'un pedido para llevar no entra');
    assert.equal(scopeOf(crossing({ tableNumber: '#3' }), 'day', clock17), null);
});

test('poner al día: la diurna se queda sin los toques nocturnos; la nocturna trae la heredada con solo esos', () => {
    const rotation = { ...crossing(), scope: 'own' };
    const marked = [entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed }), touchEntry('t2', { first: confirmed })] })];
    const day = syncEntries(marked, [rotation], { shift: 'day', shiftOf: clock17 }).entries;
    assert.equal(day.length, 1);
    assert.equal(day[0].carried, false);
    assert.deepEqual(day[0].first, confirmed, 'la marca de la rotación se queda');
    assert.deepEqual(day[0].touches.map(touch => touch.touch), ['t1'], 'el toque nocturno sale de la diurna');
    assert.deepEqual(day[0].touches[0].first, confirmed);

    const night = syncEntries([], [{ ...crossing(), scope: 'carried' }], { shift: 'night', shiftOf: clock17 }).entries;
    assert.equal(night.length, 1);
    assert.equal(night[0].carried, true);
    assert.equal(night[0].first, null);
    assert.deepEqual(night[0].touches.map(touch => touch.touch), ['t2']);

    const withoutShift = syncEntries([], [rotation]).entries;
    assert.deepEqual(withoutShift[0].touches.map(touch => touch.touch), ['t1', 't2'], 'sin turno (como antes), todos');
});

test('una heredada no cuenta como rotación del turno: ni en el avance ni en el resultado; sus toques sí', () => {
    const entries = [
        entry('a', { first: confirmed, touches: [touchEntry('ta', { first: confirmed })] }),
        entry('r1', { carried: true, touches: [touchEntry('t2', { first: confirmed }), touchEntry('t3')] }),
    ];
    assert.deepEqual(passProgress(entries, 1), { checked: 3, total: 4 }, 'a, ta, t2 y t3: la heredada misma no se marca');
    assert.match(closeProblem({ rotations: entries }, 1), /Falta 1 por revisar/);
    const totals = totalsOf(entries);
    assert.equal(totals.rotations.recorded, 1);
    assert.equal(totals.rotations.total, 1);
    assert.equal(totals.touches.recorded, 3);
    assert.equal(totals.touches.confirmed, 2);
    assert.equal(totals.touches.pending, 1);
    assert.equal(operatorRotations(entries, [{ _id: 'a' }, { _id: 'r1', scope: 'carried' }]).length, 1, 'el operador de la noche no es quien anotó la heredada');
});

test('lo que no puede cambiar la nocturna en una heredada: ni marcarla, ni la mesa, ni la Ocupa, ni lo de antes del cambio de turno', () => {
    const rotation = crossing({ breakUp: '16:59:00', tableCleaning: '17:20:00' });
    const carried = entry('r1', { carried: true });
    const own = entry('r1');
    const problem = (verificationEntry, shift, change) => carriedProblem({ entry: verificationEntry, rotation, shift, shiftOf: clock17, change });
    assert.match(problem(carried, 'night', { kind: 'check' }), /turno diurno/);
    assert.match(problem(carried, 'night', { kind: 'table' }), /verificación diurna/);
    assert.match(problem(carried, 'night', { kind: 'moment', field: 'hourOccupies', value: '16:50:00' }), /turno diurno/);
    assert.match(problem(carried, 'night', { kind: 'moment', field: 'breakUp', value: '17:05:00' }), /turno diurno/, 'la Desocupa de las 16:59 es de la diurna');
    assert.equal(problem(carried, 'night', { kind: 'moment', field: 'tableCleaning', value: '17:25:00' }), null, 'la Limpieza de las 17:20, sí');
    assert.match(problem(carried, 'night', { kind: 'moment', field: 'tableCleaning', value: '16:59:30' }), /solo se corrigen las horas nocturnas/);
    assert.equal(problem(carried, 'night', { kind: 'touch', hourTouch: '17:30:00' }), null, 'recuperarle un toque nocturno, sí');
    assert.match(problem(carried, 'night', { kind: 'touch', hourTouch: '16:57:00' }), /turno diurno: va en la verificación diurna/);

    assert.equal(problem(own, 'day', { kind: 'check' }), null);
    assert.equal(problem(own, 'day', { kind: 'table' }), null);
    assert.equal(problem(own, 'day', { kind: 'moment', field: 'breakUp', value: '16:58:00' }), null);
    assert.match(problem(own, 'day', { kind: 'moment', field: 'tableCleaning', value: '17:21:00' }), /turno nocturno: se corrige en la verificación nocturna/);
    assert.match(problem(own, 'day', { kind: 'touch', hourTouch: '17:10:00' }), /turno nocturno/, 'un toque nocturno no se recupera en la diurna');
    const empty = crossing({ breakUp: '', tableCleaning: '' });
    assert.equal(momentShiftOf(empty, 'breakUp', clock17), 'day', 'una Desocupa vacía es de la verificación de la rotación');
    assert.equal(carriedProblem({ entry: own, rotation: empty, shift: 'day', shiftOf: clock17, change: { kind: 'moment', field: 'breakUp', value: '17:16:00' } }), null, 'la diurna la puede llenar, aunque sea de noche');
});

test('una rotación recuperada va a la verificación de su Ocupa', () => {
    const recover = (shift, hourOccupies) => carriedProblem({ entry: null, rotation: null, shift, shiftOf: clock17, change: { kind: 'occupies', hourOccupies } });
    assert.match(recover('night', '16:50:00'), /ocupada a las 16:50:00 es del turno diurno: se recupera en la verificación diurna/, 'entre dos heredadas de la nocturna');
    assert.equal(recover('night', '17:30:00'), null);
    assert.equal(recover('night', '01:10:00'), null, 'la madrugada es de la nocturna');
    assert.match(recover('day', '17:00:00'), /turno nocturno: se recupera en la verificación nocturna/, 'el cambio de turno ya es de noche');
    assert.equal(recover('day', '16:59:59'), null);
    assert.equal(carriedProblem({ entry: null, rotation: null, shift: 'day', shiftOf: () => null, change: { kind: 'occupies', hourOccupies: '18:00:00' } }), null, 'sin horario no se decide: la de la verificación');
});

test('la efectividad de la noche en una heredada: sin Ocupa; la Desocupa y la Limpieza nocturnas; sus toques son «otros» si la mesa tuvo toques de día', () => {
    const carried = entry('r1', { carried: true, touches: [touchEntry('t2', { first: confirmed })] });
    const night = effectivenessOf({ entries: [carried], rotations: [crossing()], history: [], shift: 'night', shiftOf: clock17 });
    assert.equal(night.occupies.expected, 0, 'la Ocupa es de la diurna');
    assert.equal(night.breakUp.expected, 1);
    assert.equal(night.cleaning.expected, 1);
    assert.equal(night.firstTouches.expected, 0, 'su primer toque fue de día (16:58)');
    assert.equal(night.otherTouches.expected, 1);
    assert.equal(night.percent, 100);

    const nightOnly = crossing({ touch: [{ _id: 't2', hourTouch: '17:10:00', shift: 'night' }] });
    const first = effectivenessOf({ entries: [carried], rotations: [nightOnly], history: [], shift: 'night', shiftOf: clock17 });
    assert.equal(first.firstTouches.expected, 1, 'sin toques de día, el primero de la noche es su primer toque');

    const empty = effectivenessOf({ entries: [carried], rotations: [crossing({ breakUp: '', tableCleaning: '' })], history: [], shift: 'night', shiftOf: clock17 });
    assert.equal(empty.breakUp.expected, 0, 'una Desocupa vacía la pide la diurna, no la nocturna');

    const day = effectivenessOf({
        entries: [entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed })] })],
        rotations: [crossing()], history: [], shift: 'day', shiftOf: clock17,
    });
    assert.equal(day.occupies.expected, 1);
    assert.equal(day.breakUp.otherShift, 1, 'la diurna deja la Desocupa nocturna');
    assert.equal(day.touches.expected, 1);
});

test('la verificación 1 en una heredada: cuenta si miró sus toques; un toque que la 2 recuperó se le escapó', () => {
    const rotation = crossing({ touch: [...crossing().touch, { _id: 't3', hourTouch: '17:12:00', shift: 'night' }] });
    const reviewed = entry('r1', {
        carried: true,
        touches: [touchEntry('t2', { first: confirmed }), touchEntry('t3', { origin: 'verification', second: confirmed })],
    });
    const result = firstPassEffectivenessOf({ entries: [reviewed], rotations: [rotation], history: [], shift: 'night', shiftOf: clock17 });
    assert.equal(result.touches.expected, 2);
    assert.equal(result.touches.recovered, 1, 't3: se le escapó a la 1');
    assert.equal(result.breakUp.expected, 1, 'sus horas nocturnas también eran suyas');
    const unseen = firstPassEffectivenessOf({ entries: [entry('r1', { carried: true, touches: [touchEntry('t2')] })], rotations: [rotation], history: [], shift: 'night', shiftOf: clock17 });
    assert.equal(unseen.points, 0, 'la 1 no miró nada de ella');
});

test('las demoras van al turno en que empiezan: la limpieza de una Desocupa nocturna, a la nocturna', () => {
    const rotation = crossing({ hourFirstAttention: '17:05:00', breakUp: '17:16:00', tableCleaning: '17:30:00' });
    const limits = { attention: '00:03:30', cleaning: '00:03:30' };
    const day = delaysOf([entry('r1', { first: confirmed })], [rotation], limits, { shift: 'day', shiftOf: clock17 });
    assert.deepEqual(day.items.map(item => item.kind), ['attention'], 'la primera atención, de la rotación (de día)');
    const night = delaysOf([entry('r1', { carried: true })], [rotation], limits, { shift: 'night', shiftOf: clock17 });
    assert.deepEqual(night.items.map(item => item.kind), ['cleaning']);
    const before = delaysOf([entry('r1', { first: confirmed })], [rotation], limits);
    assert.deepEqual(before.items.map(item => item.kind), ['attention', 'cleaning'], 'sin turno, como antes');
});

test('las marcas para Mesas: la heredada no pisa a la de su turno; sus toques van en la entrada de la diurna', () => {
    const day = { verification: 'v1', establishment: LOCAL, day: '2026-12-05', shift: 'day', rotations: [
        { rotation: 'r1', clientId: 'c1', origin: 'operator', carried: false, first: { status: 'confirmed' }, second: null, touches: [{ touch: 't1', clientId: 'ct1' }] },
    ] };
    const night = { verification: 'v2', establishment: LOCAL, day: '2026-12-05', shift: 'night', rotations: [
        { rotation: 'r1', clientId: 'c1', origin: 'operator', carried: true, first: null, second: null, touches: [{ touch: 't2', clientId: 'ct2' }] },
        { rotation: 'r9', clientId: 'c9', origin: 'operator', carried: false, first: { status: 'confirmed' }, second: null, touches: [] },
    ] };
    const [mergedDay, mergedNight] = mergeCarriedMarks([day, night]);
    assert.deepEqual(mergedDay.rotations[0].touches.map(touch => touch.touch), ['t1', 't2']);
    assert.deepEqual(mergedNight.rotations.map(item => item.rotation), ['r9'], 'la heredada sale de la nocturna');
    assert.equal(day.rotations[0].touches.length, 1, 'no cambia lo que recibe');
    const [alone] = mergeCarriedMarks([night]);
    assert.deepEqual(alone.rotations.map(item => item.rotation), ['r1', 'r9'], 'sin la diurna, la heredada se queda');
});

test('lo que la verificación deja fijo en una rotación que está en las dos: la marca de su turno y los toques de las dos', async () => {
    const { mergedEntryOf, lockOf } = await import('../src/apiServises/rotation/rotation.lib.js');
    const day = { rotations: [entry('r1', { first: confirmed, touches: [touchEntry('t1', { first: confirmed })] })] };
    const night = { rotations: [entry('r1', { carried: true, touches: [touchEntry('t2', { first: confirmed })] })] };
    const lock = lockOf(mergedEntryOf([night, day], 'r1'));
    assert.equal(lock.verified, true, 'la heredada, sin marca, no le quita la de la diurna');
    assert.deepEqual([...lock.touches].sort(), ['t1', 't2']);
    assert.equal(mergedEntryOf([night], 'r1').first, null);
    assert.equal(mergedEntryOf([], 'r1'), null);
});

test('el modelo guarda si una entrada es heredada; por defecto, no', () => {
    const verification = new ShiftVerificationModel({ establishment: LOCAL, operationalDate: new Date(), shift: 'night', rotations: [{ rotation: ROTACION, carried: true }, { rotation: ROTACION }] });
    assert.equal(verification.validateSync(), undefined);
    assert.equal(verification.rotations[0].carried, true);
    assert.equal(verification.rotations[1].carried, false);
});

// ── LA FOTO DE LA VERIFICACIÓN (pedido del usuario, 2026-12-06): recuperar un toque pide la captura del video ──

test('la foto de la verificación: cómo se guarda en el toque, y sin archivo no hay foto', () => {
    const now = new Date('2026-12-06T19:05:00.000Z');
    const photo = touchPhotoOf({ filename: 'verification_1765047900000_42.png' }, { pass: 1, userId: 'u1', now, baseUrl: 'https://api.ejemplo/api_jarvis/v1' });
    assert.deepEqual(photo, {
        url: 'https://api.ejemplo/api_jarvis/v1/novelty/img=verification_1765047900000_42.png',
        filename: 'verification_1765047900000_42.png',
        pass: 1,
        uploadedBy: 'u1',
        uploadedAt: now,
    });
    assert.equal(touchPhotoOf(null, { pass: 1 }), null);
    assert.equal(touchPhotoOf({}, { pass: 2 }), null);
    assert.match(PHOTO_REQUIRED_MESSAGE, /foto/);
});

// ── DEVOLVER UN TOQUE EN LA 2 (pedido del usuario, 2026-12-06): la 1 dijo que no está y la 2 que sí, el mismo toque ──

test('devolver en la 2 un toque que la 1 dio por «no está» pide la foto; lo demás no', () => {
    const quitado = { touch: TOQUE, first: notFound, second: null };
    assert.equal(restorePhotoNeeded({ pass: 2, touch: TOQUE, status: 'confirmed', touchEntry: quitado }), true);
    assert.equal(restorePhotoNeeded({ pass: '2', touch: TOQUE, status: 'confirmed', touchEntry: quitado }), true, 'en multipart el pase llega como texto');
    assert.equal(restorePhotoNeeded({ pass: 2, touch: TOQUE, status: 'notFound', touchEntry: quitado }), false, 'decir otra vez que no está');
    assert.equal(restorePhotoNeeded({ pass: 2, touch: TOQUE, status: null, touchEntry: quitado }), false, 'quitar la marca');
    assert.equal(restorePhotoNeeded({ pass: 2, touch: TOQUE, status: 'confirmed', touchEntry: { touch: TOQUE, first: confirmed } }), false, 'la 1 dijo que está');
    assert.equal(restorePhotoNeeded({ pass: 2, touch: TOQUE, status: 'confirmed', touchEntry: { touch: TOQUE, first: null } }), false, 'la 1 no lo marcó');
    assert.equal(restorePhotoNeeded({ pass: 1, touch: TOQUE, status: 'confirmed', touchEntry: quitado }), false, 'la 1 cambiando de idea');
    assert.equal(restorePhotoNeeded({ pass: 2, touch: null, status: 'confirmed', touchEntry: undefined }), false, 'una rotación no la pide');
    assert.match(RESTORE_PHOTO_MESSAGE, /verificación 1/);
});

test('la foto de la marca: la recién subida, o la que ya tenía la marca de la 2 si decía que está', () => {
    const subida = { url: 'u/nueva.png', filename: 'nueva.png', pass: 2 };
    const vieja = { url: 'u/vieja.png', filename: 'vieja.png', pass: 2 };
    assert.equal(restorePhotoOf(subida, { status: 'confirmed', photo: vieja }), subida);
    assert.equal(restorePhotoOf(null, { status: 'confirmed', photo: vieja }), vieja, 'volver a marcarlo no pide subirla otra vez');
    assert.equal(restorePhotoOf(null, { status: 'notFound', photo: vieja }), null);
    assert.equal(restorePhotoOf(null, null), null);

    const now = new Date('2026-12-06T21:00:00.000Z');
    assert.deepEqual(checkOf({ status: 'confirmed', photo: subida }, VERIFICADORA, now), { status: 'confirmed', note: '', checkedBy: VERIFICADORA, checkedAt: now, photo: subida });
    assert.equal('photo' in checkOf({ status: 'confirmed' }, VERIFICADORA, now), false, 'sin foto, la marca de siempre');
    assert.equal(checkOf({ status: null, photo: subida }, VERIFICADORA, now), null);
});

test('el modelo guarda la foto en la marca de un toque', () => {
    const verification = new ShiftVerificationModel({
        establishment: LOCAL, operationalDate: new Date(), shift: 'day',
        rotations: [{ rotation: ROTACION, first: confirmed, touches: [{ touch: TOQUE, first: notFound, second: { ...confirmed, photo: { url: 'u/f.png', filename: 'f.png', pass: 2, uploadedBy: VERIFICADORA } } }] }],
    });
    assert.equal(verification.validateSync(), undefined);
    assert.equal(verification.rotations[0].touches[0].second.photo.filename, 'f.png');
    assert.equal(verification.rotations[0].touches[0].first.photo, null, 'una marca sin foto la lleva en null');

    const sinArchivo = new ShiftVerificationModel({
        establishment: LOCAL, operationalDate: new Date(), shift: 'day',
        rotations: [{ rotation: ROTACION, touches: [{ touch: TOQUE, second: { ...confirmed, photo: { url: 'u/f.png', pass: 2 } } }] }],
    });
    assert.ok(sinArchivo.validateSync()?.errors?.['rotations.0.touches.0.second.photo.filename']);
});
