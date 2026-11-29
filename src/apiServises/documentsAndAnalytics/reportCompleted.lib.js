import DocumentModel from './document.model.js';
import LocalModel from '../local/local.model.js';
import { insightsRecipients } from '../noveltie/insightsAlert.lib.js';
import { notify } from '../notification/index.js';
import { io } from '../../services/socket/io.js';
import shiftToEs from '../../libs/string/shitfToEs.js';

// ══════════════════════════════════════════════════════════════════════
// EL INFORME COMPLETADO (reportes365 genera su PDF)
// ══════════════════════════════════════════════════════════════════════
// Generar el PDF es el último paso de un informe en reportes365, y solo lo
// puede dar el encargado de turno o el auxiliar del día (la ruta lo exige con
// validateDayRoleUser). La PRIMERA vez el informe queda 'completed' con quién y
// cuándo, y si es un informe diario ('complete-shift') se avisa a los clientes
// que ven ese local en insights365: en su campana y por push (report.completed,
// notification/strategies/report.strategies.js), con el enlace al informe de
// ese día y turno en /reportes-turno. Exportarlo otra vez no vuelve a avisar:
// solo suma en pdfExports.
//
// El informe de resumen de franquicia ('resume-shift') también queda completado,
// pero no se avisa: insights365 solo enseña los diarios de cada local.

// ISO_DAY = «una fecha AAAA-MM-DD», la forma en que se guarda `date`
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Dónde se abre ese informe en insights365: su local, su mes, su día y él mismo. */
export function reportPath(localId, date, documentId) {
    const params = new URLSearchParams({ local: String(localId) });
    if (ISO_DAY.test(String(date))) {
        params.set('mes', String(date).slice(0, 7));
        params.set('dia', String(date));
    }
    params.set('informe', String(documentId));
    return `/reportes-turno?${params.toString()}`;
}

/**
 * Marca el informe como completado (la primera vez) y cuenta la exportación.
 *
 * La primera vez se decide en UNA escritura que solo pasa si aún no estaba
 * completado: dos PDFs generados a la vez no avisan dos veces.
 *
 * @param {string} documentId
 * @param {{ userId: string, name: string }} author  quién generó el PDF
 * @returns {Promise<{ document: object, firstTime: boolean } | null>} null si el informe no existe
 */
export async function completeDocument(documentId, author) {
    const now = new Date();
    const completedBy = { _id: author?.userId ?? null, nameUser: author?.name || '' };

    const first = await DocumentModel.findOneAndUpdate(
        { _id: documentId, status: { $ne: 'completed' } },
        {
            $set: { status: 'completed', completedAt: now, completedBy, 'pdfExports.lastAt': now },
            $inc: { 'pdfExports.count': 1 },
        },
        { new: true },
    ).lean();

    if (first) {
        // El aviso no se espera: el informe ya quedó completado, y un aviso que falla no lo deshace
        void notifyReportCompleted(first, completedBy.nameUser);
        return { document: first, firstTime: true };
    }

    const again = await DocumentModel.findByIdAndUpdate(
        documentId,
        { $set: { 'pdfExports.lastAt': now }, $inc: { 'pdfExports.count': 1 } },
        { new: true },
    ).lean();
    return again ? { document: again, firstTime: false } : null;
}

/**
 * Avisa del informe completado: al equipo, por el mismo aviso de reportes365 que
 * «Reporte iniciado»; a los clientes que ven el local en insights365, si es un
 * informe diario. Nunca lanza.
 */
export async function notifyReportCompleted(document, authorName = '') {
    try {
        const place = document.establishmentName || document.franchiseName || '';
        io.emit('jarvis365reporte-alert-receive', {
            title: 'Reporte completado',
            description: `${authorName || 'Alguien'} completó el reporte de ${place}, ${document.date}, turno: ${shiftToEs(document.shift)}`,
            _id: document._id,
        });

        if (document.type !== 'complete-shift') return;

        // El local por su id; un informe viejo puede no tenerlo, y entonces vale su nombre
        const local = document.establishmentId
            ? await LocalModel.findById(document.establishmentId).select('name image franchiseReference').lean()
            : await LocalModel.findOne({ name: document.establishmentName }).select('name image franchiseReference').lean();
        if (!local) return;

        const recipients = await insightsRecipients(local);
        if (recipients.length === 0) return;

        const date = String(document.date || '');
        await notify({
            type: 'report.completed',
            // Lo firma el sistema, como las alertas: el cliente no tiene por qué saber qué operador lo hizo
            actor: { resolved: true, name: 'Jarvis365', surName: '' },
            resource: {
                kind: 'report',
                id: document._id,
                name: `${local.name} · ${date}`,
                path: reportPath(local._id, date, document._id),
                img: local.image || null,
            },
            extra: { recipients, place: local.name, date, shift: document.shift },
            // Lo que pinta la campana de insights365 sin volver a pedir el informe, y con lo que lo abre
            meta: {
                documentId: String(document._id),
                establishment: String(local._id),
                place: local.name,
                date,
                shift: document.shift ?? null,
                image: local.image || null,
            },
        });
    }
    catch (error) {
        console.log('[report-completed] no se pudo avisar el informe completado:', error?.message || error);
    }
}
