import { Types } from 'mongoose';
import { Schema, model } from 'mongoose';



export default model('Document', new Schema({ //////////// SUJETO A CAMBIOS!!!! 4141089785
    shift: {
        type: String,
        require: true
    },

    date: {
        type: String,
        require: true
    },


    establishmentName: {
        type: String,
    },
    establishmentId: {
        type: Schema.Types.ObjectId,
    },


    franchiseName: {
        type: String,
    },
    franchiseId: {
        type: Schema.Types.ObjectId,
    },


    createdDocument: {
        nameUser: {
            type: String,
            require: true
        },
        _id: {
            type: Schema.Types.ObjectId,
            require: true
        }
    },

    editedOrViewedBy: [{
        nameUser: {
            type: String,
            require: true
        },
        _id: {
            type: Schema.Types.ObjectId,
            require: true
        }
    }],

    pages: [{
        type: Schema.Types.ObjectId,
        ref: 'PageDocument'
    }],

    jarvisNewsHydration: {
        type: Boolean,
        default: false
    },

    type: {
        type: String,
        enum: ['complete-shift', 'resume-shift'],
        required: true,
    },

    // Estado del informe. Pasa a 'completed' la PRIMERA vez que reportes365 genera su PDF
    // (POST /document/:id/complete, solo el encargado de turno o el auxiliar del día) y ya no vuelve atrás:
    // exportarlo otra vez solo suma en `pdfExports`. Al completarse un informe diario ('complete-shift') se avisa a los
    // clientes que ven ese local en insights365 (report.completed, con push). Los informes de antes de este campo
    // no lo tienen guardado y se leen como 'in-progress'.
    status: {
        type: String,
        enum: ['in-progress', 'completed'],
        default: 'in-progress',
    },
    // Cuándo y quién lo completó (null mientras no se completa)
    completedAt: {
        type: Date,
        default: null,
    },
    completedBy: {
        nameUser: { type: String },
        _id: { type: Schema.Types.ObjectId },
    },
    // Cuántas veces se generó su PDF, y la última
    pdfExports: {
        count: { type: Number, default: 0 },
        lastAt: { type: Date, default: null },
    },
}));