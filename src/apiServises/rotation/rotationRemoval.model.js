import mongoose from 'mongoose';

// ══════════════════════════════════════════════════════════════════════
// LAS ROTACIONES QUE SE ELIMINARON DE MESAS (colección rotationremovals)
// ══════════════════════════════════════════════════════════════════════
// Cuando alguien elimina de Mesas una rotación abierta (DELETE /rotation/client=), la rotación se borra, y aquí queda
// apuntado su clientId con su local, quién y cuándo. Sirve para que NO VUELVA: otro equipo del local que todavía la
// tenía (porque no le llegó el aviso, estaba sin conexión o tiene una versión vieja de Jarvis) la volvía a subir en
// cuanto la tocaba —la IA de su tablet le pone los pedidos cada pocos segundos— y la API, al no encontrarla, la creaba
// otra vez: en la pantalla de quien la eliminó reaparecía (reporte del usuario, 2026-12-01). Con esto, una subida o un
// guardado de un clientId eliminado responde 410 y ese equipo la quita también.
//
// Un clientId nace en un solo equipo y no se repite (crypto.randomUUID en Jarvis-express365), así que apuntarlo para
// siempre no le quita nada a nadie: una rotación nueva de la misma mesa lleva otro.

const RotationRemovalSchema = new mongoose.Schema({
    establishment: { type: mongoose.Schema.Types.ObjectId, ref: 'Local', required: true },
    clientId: { type: String, required: true, trim: true },
    // La mesa que tenía, para leerlo después sin la rotación (que ya no existe)
    tableNumber: { type: String, default: '' },
    removedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
    removedAt: { type: Date, default: Date.now },
});

// Una por rotación de cada local
RotationRemovalSchema.index({ establishment: 1, clientId: 1 }, { unique: true });

export default mongoose.model('RotationRemoval', RotationRemovalSchema);
