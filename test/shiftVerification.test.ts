import test from 'node:test';
import assert from 'node:assert/strict';
import {
    summaryQueryValidate, openValidate, checkValidate, recoveredRotationValidate, recoveredTouchValidate, closeValidate,
    commentValidate, commentEditValidate, commentIdValidate, COMMENT_MAX,
    tableCorrectionValidate, managerCorrectionValidate, touchTimeCorrectionValidate, touchIdValidate,
    PASSES, CHECK_STATUSES, ORIGINS, HISTORY_ACTIONS, DELAY_KINDS,
} from '../src/apiServises/shiftVerification/shiftVerification.schema.js';
import {
    secondsOfClock, operationalInstant, dayKeyOf, shiftOfRotation, isVerifiable, majorityCreator, syncEntries, setEntries, uniqueEntries,
    operatorRotations, findEntry, passKey, finalCheck, checkOf, passProgress, passProblem, closeProblem, totalsOf,
    withSummary, summarizeDay, PEOPLE, historyEntry, DEFAULT_LIMIT, limitsOf, elapsedBetween, delaysOf,
    commentProblem, commentOf, commentOwnerProblem,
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
    for (const field of ['hourOccupies', 'touch', 'firstAttentionDelay', 'cleaningDelay', 'status']) assert.match(rotation, new RegExp(field));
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
    assert.deepEqual(HISTORY_ACTIONS, ['claim', 'resume', 'take', 'release', 'mark', 'recoverRotation', 'recoverTouch', 'close', 'correctTable', 'correctManager', 'correctTouchTime']);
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
