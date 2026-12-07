import express, { Request, Response, NextFunction, Express } from 'express';
import { createServer, Server } from 'https';
import { app } from './app';

import { io } from './services/socket/io.ts'

import { config as dotenvConfig } from 'dotenv';
import { logBanner, logServerStart, logHttpStart, logSocketStart } from './util/logger.js';
import { fileInside } from './util/safeFile.js';
import { loadTlsFiles } from './util/tlsFiles.js';
import { startAttendanceReportScheduler } from './apiServises/attendanceUser/report/attendanceReport.job.js';
import { startMonitoringWatcher } from './services/monitoring/monitoringWatcher.js';
import { startDvrAlertScheduler } from './apiServises/dvrFailure/dvrAlert.job.js';
import { startBiometricListener } from './apiServises/biometric/biometricListener.js';
import { join } from 'path';
import * as url from 'url';
import appConfig from './config/index.js';


// load .env (db_connect also loads dotenv but ensure env is loaded early)
dotenvConfig();


// ── Red de seguridad de PROCESO ────────────────────────────────────────────
// En Node moderno, una promesa rechazada sin `.catch` en CUALQUIER parte tumba
// el proceso entero (y con él el watcher de monitoreo y los reportes). Estos
// handlers registran la causa con hora exacta y mantienen el proceso VIVO ante
// un rechazo perdido, en vez de morir en silencio. Deben declararse lo antes
// posible, antes de levantar el servidor.
process.on('unhandledRejection', (reason: unknown) => {
    console.error(`[FATAL] unhandledRejection @ ${new Date().toISOString()}:`, reason);
    // No se sale: el proceso sobrevive al rechazo y deja rastro para diagnosticar.
});
process.on('uncaughtException', (error: Error) => {
    console.error(`[FATAL] uncaughtException @ ${new Date().toISOString()}:`, error);
    // No se sale: un supervisor (NSSM/pm2) puede reiniciar si se prefiere; aquí
    // priorizamos que el watcher no muera por una excepción aislada de otra ruta.
});


declare global {
    namespace NodeJS {
        interface ProcessEnv {
            NODE_ENV: 'development' | 'production';
            DEV_PORT: string;
            PROD_PORT: string;
        }
    }
}


const __dirname = url.fileURLToPath(new URL('.', import.meta.url));


const app_dev: Express = express();
const httpPort: number = appConfig.PORT;



// El certificado TLS: los archivos de certbot en cert/ de la raíz del proyecto, fullchain.pem (con su cadena) y
// privkey.pem. Sin la cadena, Node y Netlify rechazan la conexión aunque los navegadores no (util/tlsFiles.js)
const tls = loadTlsFiles(join(__dirname, '../cert'));
const sslOptions = { cert: tls.cert, key: tls.key };

const server: Server = createServer(sslOptions, app);


const handleError = (err: Error, res: Response) => {
    console.error(err);

    res.status(500).json({ error: err.message, status: 500 });
};



app_dev.get('/', (req: Request, res: Response, next: NextFunction) => {
    try {
        res.sendFile(join(__dirname, './view/richard.html'));
    } catch (error) {
        handleError(error as Error, res);
    }
});


app_dev.get('/.well-known/pki-validation/:file_name',
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { file_name } = req.params;
            // El nombre llega de la URL: fileInside no deja salir de esta carpeta (dist/cert o src/cert). La clave TLS está
            // en cert/ de la raíz, una carpeta más arriba: esta ruta nunca debe apuntar ahí
            const filePath = fileInside(join(__dirname, 'cert'), file_name);
            if (!filePath) return res.status(404).json({ error: 'File not found', status: 404 });


            res.sendFile(filePath, (err: Error) => {
                if (err) {
                    return err.message.includes('ENOENT')
                        ? res.status(404).json({ error: 'File not found', status: 404 })
                        : res.status(500).json({ error: err.message, status: 500 });
                }
            });
        } catch (error) {
            handleError(error as Error, res);
        }
    }
);




app_dev.get('/.well-known/acme-challenge/:file_name',
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const { file_name } = req.params;
            // El nombre llega de la URL: fileInside no deja salir de esta carpeta (dist/cert o src/cert). La clave TLS está
            // en cert/ de la raíz, una carpeta más arriba: esta ruta nunca debe apuntar ahí
            const filePath = fileInside(join(__dirname, 'cert'), file_name);
            if (!filePath) return res.status(404).json({ error: 'File not found', status: 404 });

            res.sendFile(filePath, (err: Error) => {
                if (err) {
                    return err.message.includes('ENOENT')
                        ? res.status(404).json({ error: 'File not found', status: 404 })
                        : res.status(500).json({ error: err.message, status: 500 });
                }
            });
        } catch (error) {
            handleError(error as Error, res);
        }
    }
);




app_dev.use(express.static(join(__dirname, '../public')));



// Cada servicio arranca por su cuenta: si uno lanza, se anota cuál y los demás
// siguen. Antes iban seguidos en este callback y, como uncaughtException deja el
// proceso vivo, un error en uno salteaba en silencio a todos los de después (la
// escucha biométrica y el servidor de :8080): la API respondía, pero sin ellos.
const startService = (name: string, start: () => void): void => {
    try {
        start();
    } catch (error) {
        console.error(`[arranque] no se pudo iniciar ${name}:`, error);
    }
};

server.listen(httpPort, () => {

    logBanner();
    logServerStart(appConfig.NODE_ENV, httpPort);
    io.init(server);
    logSocketStart();

    // Escucha del terminal biométrico → kiosco. Decide sola si se enciende
    // (BIOMETRIC_LISTENER; por defecto solo en producción). Va después de
    // io.init porque avisa al kiosco por socket.
    startService('la escucha biométrica', startBiometricListener);

    if(appConfig.NODE_ENV === 'production') {
        console.log('Running in production mode');
        startService('el reporte de asistencia', startAttendanceReportScheduler);
        startService('el monitoreo', startMonitoringWatcher);
        startService('las alertas de DVR', startDvrAlertScheduler);
    }


    const httpPortDev: number = 8080;
    app_dev.listen(httpPortDev, () => {
        logHttpStart(httpPortDev);
    });
});