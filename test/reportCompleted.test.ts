import test from 'node:test';
import assert from 'node:assert/strict';
import DocumentModel from '../src/apiServises/documentsAndAnalytics/document.model.js';
import LocalModel from '../src/apiServises/local/local.model.js';
import UserModel from '../src/apiServises/user/user.model.js';
import NotificationModel from '../src/apiServises/notification/notification.model.js';
import PushSubscriptionModel from '../src/apiServises/push/pushSubscription.model.js';
import { resolveStrategy } from '../src/apiServises/notification/strategies/index.js';
import { completeDocument, reportPath } from '../src/apiServises/documentsAndAnalytics/reportCompleted.lib.js';

// ══════════════════════════════════════════════════════════════════════
// EL INFORME COMPLETADO AL GENERAR SU PDF EN reportes365, sin Mongo
// ══════════════════════════════════════════════════════════════════════
// Los modelos se sustituyen por dobles en memoria: la prueba recorre el camino
// entero (el PDF se genera → el informe queda completado → la estrategia → se
// guarda la notificación para los clientes del local) sin base. Sin claves
// VAPID en el entorno, el push no sale (y no debe romper).

const FRANCISCA = '64a000000000000000000001';
const DAVIE = '637a7cec1a8ed7ed7d7e71f5';
const INFORME = '6a0000000000000000000001';
const RESUMEN = '6a0000000000000000000002';
const CLIENTE_LOCAL = '650000000000000000000001';
const CLIENTE_FRANQUICIA = '650000000000000000000002';
const ENCARGADA = '650000000000000000000009';

const chain = (value: unknown) => ({ select: () => ({ lean: async () => value }) });
const lean = (value: unknown) => ({ lean: async () => value });

const local = { _id: DAVIE, name: 'Francisca Davie', image: 'logo.png', franchiseReference: { franchise: FRANCISCA } };
const users = [
    { _id: CLIENTE_LOCAL, access: { mode: 'only', locals: [DAVIE], franchises: [] } },
    { _id: CLIENTE_FRANQUICIA, access: { mode: 'only', locals: [], franchises: [FRANCISCA] } },
];

// Los informes «guardados», y una versión mínima de las dos escrituras que hace completeDocument
const documents: Record<string, any> = {};
const reset = () => {
    documents[INFORME] = { _id: INFORME, type: 'complete-shift', date: '2026-11-28', shift: 'night', establishmentId: DAVIE, establishmentName: 'Francisca Davie' };
    documents[RESUMEN] = { _id: RESUMEN, type: 'resume-shift', date: '2026-11-28', shift: 'day', franchiseName: 'Francisca' };
};
const apply = (document: any, update: any) => {
    Object.entries(update.$set ?? {}).forEach(([path, value]) => {
        const [head, tail] = path.split('.');
        if (tail) document[head] = { ...(document[head] ?? {}), [tail]: value };
        else document[head] = value;
    });
    Object.entries(update.$inc ?? {}).forEach(([path, value]) => {
        const [head, tail] = path.split('.');
        document[head] = { ...(document[head] ?? {}), [tail]: (document[head]?.[tail] ?? 0) + (value as number) };
    });
    return { ...document };
};
(DocumentModel as any).findOneAndUpdate = (filter: any, update: any) => {
    const document = documents[String(filter._id)];
    const done = document?.status === 'completed';
    return lean(document && !(filter.status?.$ne === 'completed' && done) ? apply(document, update) : null);
};
(DocumentModel as any).findByIdAndUpdate = (id: string, update: any) => lean(documents[String(id)] ? apply(documents[String(id)], update) : null);
(LocalModel as any).findById = (id: string) => chain(String(id) === DAVIE ? local : null);
(LocalModel as any).findOne = () => chain(null);
(UserModel as any).find = () => ({ select: () => ({ lean: async () => users }) });
// Nadie con el push activado: sin esto, con claves VAPID en el .env, el push esperaría 10 s a una base que no hay
(PushSubscriptionModel as any).find = () => lean([]);

const created: any[] = [];
(NotificationModel as any).create = async (doc: any) => {
    const saved = { _id: `n${created.length + 1}`, createdAt: new Date(), ...doc };
    created.push(saved);
    return saved;
};
// El aviso se manda sin esperarlo: se deja correr la cola antes de mirar
const settle = () => new Promise(resolve => setTimeout(resolve, 20));


test('la estrategia: canal insights, push a insights365, familia report, con el local, el turno y el día', () => {
    const strategy = resolveStrategy('report.completed');
    assert.equal(strategy.channel, 'insights');
    assert.equal(strategy.push, 'insights365');
    assert.equal(strategy.scope, 'personal');
    assert.equal(strategy.family, 'report');
    const ctx = { extra: { place: 'Francisca Davie', date: '2026-11-28', shift: 'night', recipients: ['a', 'b'] } };
    assert.deepEqual(strategy.text(ctx, 'es'), { title: 'Nuevo reporte · Francisca Davie', body: 'Turno nocturno · sábado, 28 de noviembre de 2026' });
    assert.deepEqual(strategy.text(ctx, 'en'), { title: 'New report · Francisca Davie', body: 'Night shift · Saturday, November 28, 2026' });
    assert.deepEqual(strategy.audience(ctx), ['a', 'b']);
    assert.equal(strategy.text({ extra: { ...ctx.extra, shift: 'all' } }, 'es').body, 'Turno único · sábado, 28 de noviembre de 2026');
});

test('el enlace abre ese informe en /reportes-turno, con su local, su mes y su día', () => {
    assert.equal(reportPath(DAVIE, '2026-11-28', INFORME), `/reportes-turno?local=${DAVIE}&mes=2026-11&dia=2026-11-28&informe=${INFORME}`);
    // Una fecha que no es AAAA-MM-DD no inventa mes ni día
    assert.equal(reportPath(DAVIE, '28/11/2026', INFORME), `/reportes-turno?local=${DAVIE}&informe=${INFORME}`);
});

test('el primer PDF completa el informe y avisa una vez a los clientes del local; los siguientes solo cuentan', async () => {
    reset();
    created.length = 0;
    const first = await completeDocument(INFORME, { userId: ENCARGADA, name: 'Ana Pérez' });
    await settle();
    assert.equal(first?.firstTime, true);
    assert.equal(first?.document.status, 'completed');
    assert.ok(first?.document.completedAt instanceof Date);
    assert.deepEqual(first?.document.completedBy, { _id: ENCARGADA, nameUser: 'Ana Pérez' });
    assert.equal(first?.document.pdfExports.count, 1);

    assert.equal(created.length, 1);
    const doc = created[0];
    assert.equal(doc.type, 'report.completed');
    assert.equal(doc.channel, 'insights');
    assert.equal(doc.family, 'report');
    assert.deepEqual(doc.recipients, [CLIENTE_LOCAL, CLIENTE_FRANQUICIA]);
    assert.equal(doc.i18n.es.title, 'Nuevo reporte · Francisca Davie');
    assert.equal(doc.i18n.es.body, 'Turno nocturno · sábado, 28 de noviembre de 2026');
    assert.equal(doc.resource.path, `/reportes-turno?local=${DAVIE}&mes=2026-11&dia=2026-11-28&informe=${INFORME}`);
    assert.deepEqual(doc.meta, { documentId: INFORME, establishment: DAVIE, place: 'Francisca Davie', date: '2026-11-28', shift: 'night', image: 'logo.png' });

    // Otra exportación: no vuelve a avisar, no cambia quién lo completó y suma una
    const again = await completeDocument(INFORME, { userId: CLIENTE_LOCAL, name: 'Otro' });
    await settle();
    assert.equal(again?.firstTime, false);
    assert.equal(again?.document.pdfExports.count, 2);
    assert.deepEqual(again?.document.completedBy, { _id: ENCARGADA, nameUser: 'Ana Pérez' });
    assert.equal(created.length, 1);
});

test('el resumen de franquicia queda completado pero no se avisa; un informe que no existe da null', async () => {
    reset();
    created.length = 0;
    const resume = await completeDocument(RESUMEN, { userId: ENCARGADA, name: 'Ana Pérez' });
    await settle();
    assert.equal(resume?.firstTime, true);
    assert.equal(resume?.document.status, 'completed');
    assert.equal(created.length, 0);
    assert.equal(await completeDocument('6a00000000000000000000ff', { userId: ENCARGADA, name: 'Ana Pérez' }), null);
});
