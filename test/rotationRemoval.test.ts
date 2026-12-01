import test from 'node:test';
import assert from 'node:assert/strict';
import RotationModel from '../src/apiServises/rotation/rotation.model.js';
import RotationRemovalModel from '../src/apiServises/rotation/rotationRemoval.model.js';
import ShiftVerificationModel from '../src/apiServises/shiftVerification/shiftVerification.model.js';
import controller from '../src/apiServises/rotation/rotation.controller.js';

// ══════════════════════════════════════════════════════════════════════
// UNA ROTACIÓN ELIMINADA DE MESAS NO VUELVE, sin Mongo
// ══════════════════════════════════════════════════════════════════════
// Reporte del usuario (2026-12-01): «cuando elimino vuelve a aparecer». Otro equipo del local que todavía tenía la
// rotación la volvía a subir y la API, al no encontrarla, la creaba otra vez. Ahora el borrado la apunta
// (rotationremovals) y una subida o un guardado de ese clientId responde 410. Los modelos son dobles en memoria; el
// socket, sin inicializar, solo avisa por consola.

const LOCAL = '637a7cec1a8ed7ed7d7e71f5';
const OPERADOR = '650000000000000000000001';
const OTRO = '650000000000000000000002';

// La «base»: rotaciones por clientId, las apuntadas como eliminadas y si la verificación marcó algo
let rotations = new Map<string, any>();
let removals = new Map<string, any>();
let verified = false;

const reset = () => {
    rotations = new Map();
    removals = new Map();
    verified = false;
};

const stored = (clientId: string, fields: Record<string, unknown> = {}) => {
    const doc: any = new RotationModel({ establishment: LOCAL, clientId, tableNumber: '*42', status: 'open', date: new Date(), createdBy: OPERADOR, ...fields });
    doc.deleteOne = async () => { rotations.delete(clientId); };
    doc.save = async () => { rotations.set(clientId, doc); return doc; };
    doc.populate = async () => doc;
    rotations.set(clientId, doc);
    return doc;
};

(RotationModel as any).findOne = async ({ clientId }: any) => rotations.get(String(clientId)) ?? null;
(RotationModel.prototype as any).save = async function save() { rotations.set(String(this.clientId), this); return this; };
(RotationModel.prototype as any).populate = async function populate() { return this; };
(RotationRemovalModel as any).exists = async ({ clientId }: any) => (removals.has(String(clientId)) ? { _id: 'x' } : null);
(RotationRemovalModel as any).updateOne = async ({ clientId }: any, update: any) => {
    if (!removals.has(String(clientId))) removals.set(String(clientId), { clientId, ...update.$setOnInsert });
    return { acknowledged: true };
};
(ShiftVerificationModel as any).findOne = () => ({
    select: () => ({ lean: async () => (verified ? { rotations: [{ rotation: [...rotations.values()][0]?._id, clientId: 'r1', first: { status: 'notFound' }, touches: [] }] } : null) }),
});

// call = «llamar a una ruta del controlador» con su sesión, su consulta, sus parámetros y su cuerpo
async function call(handler: (req: any, res: any) => Promise<unknown>, { userId = OPERADOR, query = {}, params = {}, body = {} }: any = {}) {
    const res: any = { code: 200, body: null, status(code: number) { this.code = code; return this; }, json(data: unknown) { this.body = data; return this; } };
    await handler({ session: { userId }, query, params, body, headers: {} }, res);
    return res;
}

const upload = (clientId: string, fields: Record<string, unknown> = {}) => ({
    establishment: LOCAL, clientId, date: new Date().toISOString(), tableNumber: '*42', status: 'open', clientUpdatedAt: new Date().toISOString(), ...fields,
});


test('al eliminarla queda apuntada, con quién y su mesa, y se borra', async () => {
    reset();
    stored('r1');
    const res = await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'r1' } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { removed: true, clientId: 'r1' });
    assert.equal(rotations.has('r1'), false);
    assert.equal(removals.get('r1').tableNumber, '*42');
    assert.equal(String(removals.get('r1').removedBy), OPERADOR);
});

test('otro equipo que la vuelve a subir no la crea: 410, y sigue sin estar', async () => {
    reset();
    stored('r1');
    await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'r1' } });
    const res = await call(controller.syncRotation, { userId: OTRO, params: { clientId: 'r1' }, body: upload('r1') });
    assert.equal(res.code, 410);
    assert.equal(res.body.removed, true);
    assert.equal(res.body.clientId, 'r1');
    assert.equal(rotations.has('r1'), false);
});

test('tampoco se guarda con el disquete ni con el POST de siempre', async () => {
    reset();
    stored('r1');
    await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'r1' } });
    const closing = await call(controller.syncRotation, { userId: OTRO, params: { clientId: 'r1' }, body: upload('r1', { status: 'closed', hourOccupies: '12:00:00' }) });
    assert.equal(closing.code, 410);
    const posted = await call(controller.setRotation, { userId: OTRO, body: upload('r1', { hourOccupies: '12:00:00' }) });
    assert.equal(posted.code, 410);
    assert.equal(rotations.has('r1'), false);
});

test('una rotación nueva (otro clientId) se crea como siempre', async () => {
    reset();
    stored('r1');
    await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'r1' } });
    const res = await call(controller.syncRotation, { params: { clientId: 'r2' }, body: upload('r2', { tableNumber: '42' }) });
    assert.equal(res.code, 201);
    assert.equal(res.body.outcome, 'create');
    assert.equal(rotations.has('r2'), true);
});

test('un borrado de algo que no llegó al servidor también se apunta; uno verificado no se borra ni se apunta', async () => {
    reset();
    const missing = await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'nunca' } });
    assert.deepEqual(missing.body, { removed: false, clientId: 'nunca' });
    assert.equal(removals.has('nunca'), true);

    reset();
    stored('r1');
    verified = true;
    const locked = await call(controller.removeOpenRotation, { query: { establishment: LOCAL }, params: { clientId: 'r1' } });
    assert.equal(locked.code, 423);
    assert.equal(rotations.has('r1'), true);
    assert.equal(removals.has('r1'), false);
});
