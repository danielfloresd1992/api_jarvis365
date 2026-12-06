import multer, { Multer, diskStorage, FileFilterCallback } from 'multer';
import os from 'os';
import path from 'path';
import fs from 'fs';
import * as url from 'url';
import { Request } from 'express';


let baseDrive: string | undefined;

try {
    fs.accessSync('D:\\', fs.constants.R_OK | fs.constants.W_OK);
    baseDrive = process.env.DEBUG === 'true' ? '\\\\72.68.60.254\\d' : 'D:\\';
} catch (error: any) {
    baseDrive = process.env.DEBUG === 'true' ? '\\\\72.68.60.254\\d' :'C:\\';
}

const __dirname = url.fileURLToPath(new URL('.', import.meta.url));



const dirPath = path.join(baseDrive, 'imagen_clientApp');
const userMultimedia = path.join(dirPath, 'user');
const dirConfigImgReport = path.join(dirPath, 'config_document_report');
const dirPageImgReport = path.join(dirPath, 'document_report_page');
const dirPathImageNovelty = path.join(dirPath, 'imageNovelty');
const dirPathVideo = path.join(dirPath, 'video');
const dirPathChat = path.join(dirPath, 'chat');


// Crear directorios si no existen
[dirPath, dirPathImageNovelty, dirPathVideo, dirConfigImgReport, dirPageImgReport, dirPathChat].forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});


// Tipo personalizado para el callback de Multer
type DestinationCallback = (error: Error | null, destination: string) => void
type FileNameCallback = (error: Error | null, filename: string) => void



// Función de filtrado de archivos genérica
const createFileFilter = (extensions: string[]) => {
    return (req: Request, file: Express.Multer.File, callback: FileFilterCallback) => {
        const ext = file.mimetype.toLowerCase().split('/')[1];
        if (!extensions.includes(ext)) {
            return callback(new Error(`Solo se permiten los siguientes formatos: ${extensions.join(', ')}`));
        }
        callback(null, true);
    }
}


// Configuración común de almacenamiento
const commonStorage = (prefix: string, folder?: string) => diskStorage({
    destination: (req: Request, file: Express.Multer.File, cb: DestinationCallback) => {
        cb(null, folder || dirPath);
    },
    filename: (req: Request, file: Express.Multer.File, cb: FileNameCallback) => {
        const ext = file.mimetype.toLowerCase().split('/')[1];
        cb(null, `${prefix}_${Date.now()}.${ext}`);
    }
});

// Configuraciones de subida
const uploadLocal: Multer = multer({
    storage: commonStorage('establishment'),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg'])
});



const uploadManager: Multer = multer({
    storage: commonStorage('manager'),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg'])
});



const uploadNoveltie: Multer = multer({
    storage: diskStorage({
        destination: (req: Request, file: Express.Multer.File, cb: DestinationCallback) => {

            const isVideo = ['video/mp4', 'video/avi'].includes(file.mimetype.toLowerCase());
            const { resource } = req.query;
            let pathSave: string | undefined;

            if (isVideo) pathSave = dirPathVideo;
            else if (resource === 'manager') pathSave = path.join(dirPath, 'manager')
            else pathSave = dirPathImageNovelty;

            cb(null, pathSave);
        },
        filename: (req: Request, file: Express.Multer.File, cb: FileNameCallback) => {
            const ext = file.mimetype.toLowerCase().split('/')[1];
            console.log(ext)
            cb(null, `novelty_${Date.now()}.${ext}`);
        }
    }),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg', 'mp4', 'avi'])
});



const uploadAlert: Multer = multer({
    storage: diskStorage({
        destination: (req: Request, file: Express.Multer.File, cb: DestinationCallback) => {
            const isVideo = ['.mp4', '.avi'].includes(path.extname(file.originalname).toLowerCase());
            cb(null, isVideo ? dirPathVideo : dirPath);
        },
        filename: (req: Request, file: Express.Multer.File, cb: FileNameCallback) => {

            const ext = file.mimetype.toLowerCase().split('/')[1];
            cb(null, `alert_${Date.now()}.${ext}`);
        }
    }),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg', 'mp4', 'avi'])
});



const uploadConfigReport: Multer = multer({
    storage: commonStorage('config', dirConfigImgReport),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg', 'mp4', 'avi'])
});

const uploadReportDocument: Multer = multer({
    storage: commonStorage('page', dirPageImgReport),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg', 'mp4', 'avi'])
});



const uploadFileProfile: Multer = multer({
    storage: commonStorage('profile', userMultimedia),
    fileFilter: createFileFilter(['png', 'jpg', 'jpeg', 'mp4', 'avi'])
});



// ── La foto de la verificación (pedido del usuario, 2026-12-06) ──
// La captura del video con la que el verificador recupera un toque que el operador no anotó: es obligatoria. Va a la
// misma carpeta que las imágenes de las novedades, con su propio prefijo, y se sirve por la misma ruta
// (GET /novelty/img=<archivo>). Solo imágenes, una por petición, hasta 10 MB. El nombre lleva además un número al azar:
// dos verificadores pueden subir la suya en el mismo milisegundo.
const VERIFICATION_PHOTO_FORMATS = ['png', 'jpg', 'jpeg', 'webp'];
const VERIFICATION_PHOTO_MAX_MB = 10;

const uploadVerificationPhoto: Multer = multer({
    storage: diskStorage({
        destination: (req: Request, file: Express.Multer.File, cb: DestinationCallback) => {
            cb(null, dirPathImageNovelty);
        },
        filename: (req: Request, file: Express.Multer.File, cb: FileNameCallback) => {
            const ext = file.mimetype.toLowerCase().split('/')[1];
            cb(null, `verification_${Date.now()}_${Math.round(Math.random() * 1e6)}.${ext}`);
        }
    }),
    fileFilter: (req: Request, file: Express.Multer.File, callback: FileFilterCallback) => {
        const ext = file.mimetype.toLowerCase().split('/')[1];
        if (!file.mimetype.startsWith('image/') || !VERIFICATION_PHOTO_FORMATS.includes(ext)) {
            return callback(new Error('La foto de la verificación tiene que ser una imagen PNG, JPG o WEBP'));
        }
        callback(null, true);
    },
    limits: { fileSize: VERIFICATION_PHOTO_MAX_MB * 1024 * 1024, files: 1 }
});



// ── Archivos del chat: imágenes, video, PDF y documentos (hasta 100 MB) ──
const CHAT_ALLOWED_MIME_PREFIXES = [
    'image/',
    'video/',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'text/plain',
    'application/zip'
];

const chatFileFilter = (req: Request, file: Express.Multer.File, callback: FileFilterCallback) => {
    const ok = CHAT_ALLOWED_MIME_PREFIXES.some(p => file.mimetype.startsWith(p));
    if (!ok) return callback(new Error('Tipo de archivo no permitido en el chat.'));
    callback(null, true);
};

const uploadChatFile: Multer = multer({
    storage: diskStorage({
        destination: (req: Request, file: Express.Multer.File, cb: DestinationCallback) => {
            cb(null, dirPathChat);
        },
        // Nombre único en disco, conservando la extensión original (para PDF/documentos).
        // El nombre visible/descarga real se guarda en el modelo (originalname).
        filename: (req: Request, file: Express.Multer.File, cb: FileNameCallback) => {
            const ext = path.extname(file.originalname).toLowerCase() || `.${file.mimetype.split('/')[1] || 'bin'}`;
            cb(null, `chat_${Date.now()}_${Math.round(Math.random() * 1e6)}${ext}`);
        }
    }),
    fileFilter: chatFileFilter,
    limits: { fileSize: 100 * 1024 * 1024 } // 100 MB
});



export {
    uploadLocal,
    uploadManager,
    uploadNoveltie,
    uploadAlert,
    uploadConfigReport,
    uploadReportDocument,
    dirConfigImgReport,
    dirPageImgReport,
    userMultimedia,
    uploadFileProfile,
    uploadChatFile,
    dirPathChat,
    uploadVerificationPhoto,
    VERIFICATION_PHOTO_MAX_MB
};