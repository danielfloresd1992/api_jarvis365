import { Schema, model } from 'mongoose';
import { isTakeOutTable } from './rotation.lib.js';
import { SHIFTS, ROTATION_STATUSES, TOUCH_RANKS } from './rotation.schema.js';



// ══════════════════════════════════════════════════════════════════════
// EL CICLO DE LA ROTACIÓN DE UNA MESA
// ══════════════════════════════════════════════════════════════════════
// Una mesa desde que se ocupa hasta que se limpia, con los pedidos que se
// hicieron en ella (los procesos) y los toques de gerente. La anota el operador
// en Jarvis-express365, donde se llama «rotación». Mesas la va subiendo mientras
// se trabaja, ABIERTA (status 'open'), y el botón del disquete de su fila la
// CIERRA ('closed'): desde ahí es de «Registros».
//
// Las horas van como texto 'HH:MM:SS', no como fechas: así las anota el operador
// y así se leen en el Excel de monitoreo. '' es «todavía no pasó». Las
// duraciones (primera atención, limpieza, preparación, entrega) NO se guardan:
// se calculan restando dos horas, y guardarlas permitiría que no cuadren.
//
// Lleva la referencia del establecimiento y la del usuario que la guardó. El
// usuario sale de la sesión, nunca del body.



// timeField = «una hora de la rotación»: 'HH:MM:SS', o '' si todavía no pasó.
// Es una función y no un objeto compartido para que cada campo tenga el suyo.
const timeField = () => ({ type: String, default: '' });



// ── UN PROCESO: un pedido de la mesa ──────────────────────────────────
// Los cuatro primeros los lee la IA de la tablet; listo en cocina y entrega se
// anotan a mano. Lleva su propio _id para poder corregirlo una vez guardado.
// `preparationDelay` es la demora de PREPARACIÓN reportada (de la toma de orden a
// listo en tablet, contra el timeLimit del plato): como firstAttentionDelay en la
// rotación, solo la referencia a la novedad («Demora de tablet»). La apunta
// Jarvis-express365 al enviarla desde el icono de cocina del proceso en Mesas;
// null mientras no se haya reportado.
// `earlyMarkDelay` es lo mismo para «Marcada antes de estar listo»: el pedido se
// sacó de la pantalla de la tablet antes de estar listo en cocina. La apunta
// Jarvis-express365 al enviarla desde el menú contextual del proceso en Mesas.
const Process = new Schema({
    ticketNumber:        { type: String, default: '' },
    dishType:            { type: String, default: '' },   // el plato de la carta del local (Local.dishes) o, sin carta, APPETIZER, PF, POSTRE…: las listas viven en Jarvis-express365
    orderTaking:         timeField(),
    markedReadyOnTablet: timeField(),
    readyInTheKitchen:   timeField(),
    dishDelivery:        timeField(),
    preparationDelay:    { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },
    earlyMarkDelay:      { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },

    // Para que Mesas rehaga el proceso tal cual cuando lo carga desde aquí: su id en Jarvis-express365 (UUIDv4), el
    // pedido de la tablet del que sale ('tk-102·appetizer'; '' si se anotó a mano) y lo de la tablet corregido a mano,
    // que la IA ya no pisa. Los de antes de existir los campos los traen vacíos.
    clientId: { type: String, default: '' },
    key:      { type: String, default: '' },
    edited:   { type: [String], default: [] },
});



// ── UN TOQUE DE GERENTE ───────────────────────────────────────────────
// `ref` es null cuando el botón del gerente salió de las cantidades del local
// (Local.touchs) y no de un documento de Manager: entonces `name` es su placa,
// 'G1', 'A2'… `createdAt` es el momento real del clic, que no cambia aunque
// `hourTouch` se corrija a mano. Los toques anteriores a ese campo lo traen null.
// `recovered` es true cuando el toque se apuntó DESPUÉS, desde la pestaña
// Registros de Jarvis-express365 (en una rotación ya guardada), y no en vivo desde
// Mesas. false por defecto. Los toques anteriores al campo no lo traen: el GET usa
// lean(), que no pone el valor por defecto, así que quien lee trata su ausencia como false.
// `hourTouchFinish` es cuándo terminó el toque: Jarvis-express365 la pone al apuntarlo, de 5 segundos a un minuto
// después de `hourTouch`, al azar (libs/date_time/touchFinish.js). '' en los toques de antes de existir el campo.
// Como el proceso, lleva su propio _id para poder corregirlo una vez guardado.
// `shift` es su turno, 'day' o 'night', y lo pone SIEMPRE el servidor (pedido del usuario, 2026-12-05: para segmentar
// los toques entre diurno y nocturno): sale de su propia hora (hourTouch) con el horario del local, como el de la
// rotación sale de su Ocupa (decideShifts, en rotationShift.service.js). null en los de antes de existir el campo.
// `photo` es la foto de la verificación (pedido del usuario, 2026-12-06): la captura del video con la que el verificador
// recuperó el toque, obligatoria al recuperarlo (POST /shift-verification/…/touch). null en los que anotó el operador y
// en los recuperados de antes. La pone solo el servidor: Mesas no la conoce, y cuando vuelve a subir la lista de toques
// el servidor se la devuelve a su toque (keepIds, en rotation.lib.js).
// `rank` es si es el PRIMER TOQUE de la rotación ('first') o uno de los otros ('other'), y null si la verificación dice
// que no está en el video (pedido del usuario, 2026-12-06: «un primer toque por cada rotación»). Lo pone SIEMPRE el
// servidor, con cada cambio de la rotación y con cada marca de la verificación: la regla está en touchRank.lib.js.
// null en los de antes de existir el campo hasta que su rotación vuelva a cambiar.
const TouchPhoto = new Schema({
    url:        { type: String, required: true },    // dónde se ve: GET /novelty/img=<filename>
    filename:   { type: String, required: true },    // el archivo en el disco del servidor (carpeta imageNovelty)
    pass:       { type: Number, enum: [1, 2], required: true },   // la verificación que la subió
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'user', default: null },
    uploadedAt: { type: Date, default: null },
}, { _id: false });

const Touch = new Schema({
    ref:             { type: Schema.Types.ObjectId, ref: 'Manager', default: null },
    name:            { type: String, default: '' },
    hourTouch:       timeField(),
    hourTouchFinish: timeField(),
    createdAt:       { type: Date, default: null },
    recovered:       { type: Boolean, default: false },
    clientId:        { type: String, default: '' },   // su id en Jarvis-express365 (UUIDv4), para rehacerlo en Mesas
    shift:           { type: String, enum: [...SHIFTS, null], default: null },   // su turno: lo decide el servidor
    photo:           { type: TouchPhoto, default: null },   // la foto de la verificación: solo en los recuperados
    rank:            { type: String, enum: [...TOUCH_RANKS, null], default: null },   // primer toque u otro: lo decide el servidor
});



// ── UN CAMBIO: lo que alguien corrigió después de guardarla ───────────
// Una línea por dato cambiado: quién, cuándo, en qué (`target`: el _id de la
// rotación, de uno de sus procesos o de uno de sus toques), qué propiedad, y el
// valor de antes y el nuevo. El usuario va como referencia y no como nombre:
// pesa menos y se trae con populate cuando haga falta.
const Change = new Schema({
    user:      { type: Schema.Types.ObjectId, ref: 'user', required: true },
    changedAt: { type: Date, default: Date.now },
    target:    { type: Schema.Types.ObjectId, required: true },
    property:  { type: String, required: true },
    oldValue:  { type: Schema.Types.Mixed, default: null },
    newValue:  { type: Schema.Types.Mixed, default: null },
}, { _id: false });


// Una rotación ABANDONADA: se quedó en Mesas de Jarvis-express365 sin guardar y se guardó en un día operativo
// posterior al suyo. Lo calcula el servidor al guardarla (abandonedOf, en rotation.lib.js), con su reloj: el
// body no lo trae ni el PUT lo corrige. De qué día era, en qué día se guardó, cuántos días tarde, cuándo y quién.
const Abandoned = new Schema({
    operationalDate:      { type: Date,   required: true },
    savedOperationalDate: { type: Date,   required: true },
    daysLate:             { type: Number, required: true, min: 1 },
    savedAt:              { type: Date,   required: true },
    savedBy:              { type: Schema.Types.ObjectId, ref: 'user', default: null },
}, { _id: false });



const Rotation = new Schema({

    // OJO: el modelo de usuario se registra como 'user' (minúscula).
    establishment: { type: Schema.Types.ObjectId, ref: 'Local', required: true, immutable: true },
    createdBy:     { type: Schema.Types.ObjectId, ref: 'user',  required: true, immutable: true },

    // El id (UUIDv4) que la rotación ya tiene en Jarvis-express365. Con el
    // índice único de abajo, guardar dos veces la misma rotación responde 409 en
    // vez de duplicarla.
    clientId: { type: String, required: true, immutable: true },

    // El EQUIPO donde nació (pedido del usuario, 2026-11-29): un id propio de cada ordenador con Jarvis-express365,
    // que se guarda en ese ordenador. Con «Cambiar de usuario», quien entra en ese mismo equipo sigue pudiendo cambiar
    // y terminar las rotaciones del anterior (editProblem). Una vez puesto no cambia (applySync). null en las de antes
    // de existir el campo: el primer equipo que la sube se queda con ella.
    deviceId: { type: String, default: null },

    // Cuándo empezó la rotación, y el día operativo al que pertenece (08:00 a
    // 07:00 en America/Caracas, ver operationalDateOf en dvrFailure.lib.ts). La
    // consulta por fechas filtra por el día operativo: una mesa de las 02:00 es
    // del turno del día anterior.
    date:            { type: Date, required: true },
    operationalDate: { type: Date, required: true },

    tableNumber:        { type: String, required: true, trim: true },

    // Pedido para llevar: una rotación hueca, que no es una mesa ocupada y solo
    // contiene el proceso del pedido. Su mesa es el ticket con '#' ('#110'), y no
    // lleva Ocupa, Primera atención, Desocupa, Limpieza ni toques. NO se manda en
    // el body: sale de tableNumber antes de validar (el pre('validate') de abajo),
    // así nunca contradice a la mesa, tampoco cuando se corrige.
    takeOut: { type: Boolean, default: false },

    // El turno de la rotación: de día ('day') o de noche ('night'), y nada más
    // (SHIFTS, en rotation.schema.js). null es «todavía no se dijo»: así nacen
    // las que se guardan sin él y las de antes de existir el campo.
    shift: { type: String, enum: [...SHIFTS, null], default: null },

    // Rotación recuperada: true cuando no se guardó en su momento desde Mesas y se
    // anotó a mano después, desde la pestaña Registros de Jarvis-express365. false
    // por defecto. Como la del toque: las de antes de existir el campo no la traen
    // en el GET (lean), y su ausencia es false.
    recovered: { type: Boolean, default: false },

    hourOccupies:       timeField(),   // Ocupa
    hourFirstAttention: timeField(),   // Primera atención
    breakUp:            timeField(),   // Desocupa
    tableCleaning:      timeField(),   // Limpieza

    // Las demoras REPORTADAS de esta rotación: la novedad (la alerta de Demoras) que se envió por su primera
    // atención (de Ocupa a Primera atención) y la que se envió por su limpieza (de Desocupa a Limpieza). Como
    // el rastro de dvrFailure, solo la REFERENCIA: se traen con populate('firstAttentionDelay cleaningDelay')
    // sin duplicar aquí lo que la novedad ya guarda. null mientras no se haya reportado ninguna.
    // Las rellena Jarvis-express365: al enviar la alerta desde el reloj rojo de una fila de Mesas, apunta en ella
    // el ObjectId de la novedad creada, y llega aquí con el POST de la rotación (o se corrige con el PUT).
    firstAttentionDelay: { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },
    cleaningDelay:       { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },

    // Los AVISOS de esta rotación: la novedad que se envió MIENTRAS la mesa seguía esperando, antes de que pasara.
    // «Mesa no recibe protocolo de PA1 aún (aviso)», con Ocupa y todavía sin Primera atención, y «Mesa sin ser
    // limpiada aún (aviso)», con Desocupa y todavía sin Limpieza. Como las demoras, solo la REFERENCIA (populate
    // 'firstAttentionWarning cleaningWarning'), null mientras no se haya enviado ninguno.
    // Las rellena Jarvis-express365: al enviar el aviso desde el triángulo amarillo de Ocupa o Desocupa de una fila de
    // Mesas, apunta en ella el ObjectId de la novedad creada, y llega aquí con el POST de la rotación (o con el PUT).
    firstAttentionWarning: { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },
    cleaningWarning:       { type: Schema.Types.ObjectId, ref: 'Noveltie', default: null },

    // null si se guardó en su día operativo; si se guardó después, la marca de abandonada (Abandoned, arriba).
    abandoned: { type: Abandoned, default: null },

    // DÓNDE ESTÁ: 'open' mientras sigue en Mesas de Jarvis-express365, que la va subiendo con cada cambio
    // (PUT /rotation/client=); 'closed' cuando se guarda con el disquete, y entonces es de «Registros». Las de antes
    // de existir el campo están guardadas: el GET de Registros las pide como «no abiertas» ($ne 'open').
    status: { type: String, enum: ROTATION_STATUSES, default: 'closed' },

    // QUIÉN Y CUÁNDO, mientras está abierta: quien hizo el último cambio que llegó (sale de la sesión, nunca del body)
    // y cuándo cambió en su equipo, que es con lo que se decide cuál de dos subidas es la más nueva. Y cuándo se cerró.
    updatedBy:       { type: Schema.Types.ObjectId, ref: 'user', default: null },
    clientUpdatedAt: { type: Date, default: null },
    closedAt:        { type: Date, default: null },

    process: { type: [Process], default: [] },
    touch:   { type: [Touch],   default: [] },

    // Los cambios hechos después de guardarla, del más viejo al más nuevo. Los
    // escribe el servidor: el body no los trae (rotation.schema.js no los tiene).
    changes: { type: [Change], default: [] },

}, { timestamps: true });


// takeOut sigue siempre a la mesa: con '#' delante es un pedido para llevar (isTakeOutTable).
Rotation.pre('validate', function () {
    this.takeOut = isTakeOutTable(this.tableNumber);
});


Rotation.index({ establishment: 1, clientId: 1 }, { unique: true });
Rotation.index({ establishment: 1, operationalDate: 1 });

// Mesas pide al abrir todas las abiertas de su local (GET ?status=open), de cualquier día
Rotation.index({ establishment: 1, status: 1 });

// El PUT busca la rotación por el _id de lo que se corrige, que puede ser el de
// uno de sus procesos o toques: sin estos, cada corrección recorrería la colección.
Rotation.index({ 'process._id': 1 });
Rotation.index({ 'touch._id': 1 });



export default model('Rotation', Rotation);
