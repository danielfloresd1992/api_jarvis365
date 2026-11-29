import { registerStrategy } from './registry.js';

// ══════════════════════════════════════════════════════════════════════
// INFORMES NUEVOS PARA LOS CLIENTES (insights365)
// ══════════════════════════════════════════════════════════════════════
// Cuando reportes365 genera por primera vez el PDF de un informe diario, el
// informe queda completado (documentsAndAnalytics/reportCompleted.lib.js) y se
// avisa a los clientes que ven ese local en insights365: en su campana (canal
// 'insights') y, con la app cerrada, por Web Push (push: 'insights365').
// Al abrirlo se va al informe de ese día y turno (/reportes-turno).
//
// A quién: lo calcula quien llama, con el mismo permiso que las alertas
// (insightsRecipients, user.access), y llega en `extra.recipients`.
//
// El texto: arriba «Nuevo reporte · Bocas Grill Doral»; debajo el turno y el día
// («Turno nocturno · sábado, 28 de noviembre de 2026»).

// SHIFT_LABEL = «cómo se llama cada turno del informe en el aviso» (day, night o all, el turno único)
export const SHIFT_LABEL = {
    day: { es: 'Turno diurno', en: 'Day shift' },
    night: { es: 'Turno nocturno', en: 'Night shift' },
    all: { es: 'Turno único', en: 'Single shift' },
};

// dayLabel = «sábado, 28 de noviembre de 2026» a partir de «2026-11-28»; otra forma de fecha va tal cual
export const dayLabel = (date, lang) => {
    const value = String(date ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    try {
        return new Date(`${value}T12:00:00Z`).toLocaleDateString(lang === 'en' ? 'en-US' : 'es-VE', {
            timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
        });
    } catch {
        return value;
    }
};

registerStrategy('report.completed', {
    family: 'report',
    channel: 'insights',
    scope: 'personal',
    push: 'insights365',
    level: 'success',
    action: 'created',
    audience: (ctx) => ctx.extra?.recipients || [],
    text: (ctx, lang) => {
        const en = lang === 'en';
        const place = ctx.extra?.place || (en ? 'your location' : 'tu local');
        const shift = SHIFT_LABEL[ctx.extra?.shift]?.[en ? 'en' : 'es'] ?? (en ? 'Shift' : 'Turno');
        const day = dayLabel(ctx.extra?.date, lang);
        return {
            title: `${en ? 'New report' : 'Nuevo reporte'} · ${place}`,
            body: day ? `${shift} · ${day}` : shift,
        };
    },
});
