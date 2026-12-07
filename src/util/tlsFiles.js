import { existsSync, readFileSync } from 'fs';
import { X509Certificate, createPrivateKey } from 'crypto';
import { join } from 'path';

/*  EL CERTIFICADO TLS DEL SERVIDOR (cert/, en la raíz del proyecto)
 *
 *  El servidor HTTPS lee aquí su certificado y su clave. En cert/ van, sin carpetas, los archivos tal como los deja
 *  certbot al renovar: el zip trae cuatro (cert.pem, chain.pem, fullchain.pem y privkey.pem) y se usan dos:
 *  - fullchain.pem: el certificado de amazona365.ddns.net SEGUIDO de su cadena (los intermedios de Let's Encrypt).
 *  - privkey.pem: su clave.
 *  Al renovar basta con descomprimir el zip nuevo en cert/ y reiniciar.
 *
 *  Por qué fullchain y no cert.pem: hasta el 2026-12-07 el servidor mandaba solo el certificado. Los navegadores
 *  completan la cadena por su cuenta y no se notaba, pero Node, Netlify y casi cualquier servidor que llame a la API
 *  la rechazan («unable to verify the first certificate»). El proxy de insights365 en Netlify, que existe para que
 *  Safari guarde la cookie de sesión, daba 502 por eso.
 */

// TLS_FILES = «los archivos de certbot que se usan»: el certificado con su cadena y la clave
export const TLS_FILES = { cert: 'fullchain.pem', key: 'privkey.pem' };
// WARN_DAYS = «con cuántos días de margen avisa de que el certificado va a vencer» (Let's Encrypt ya no avisa por correo)
const WARN_DAYS = 21;
const DAY_MS = 86_400_000;

/** Cuántos certificados trae un PEM: 1 es solo el del servidor; con su cadena, 2 o más. */
export function countCertificates(pem) {
    return (String(pem).match(/-----BEGIN CERTIFICATE-----/g) ?? []).length;
}

/**
 * loadTlsFiles = «el certificado y la clave para createServer», leídos de la carpeta, con sus avisos en la consola.
 *
 * 📥 'cert' con fullchain.pem y privkey.pem   📤 { cert, key, chain: 3, validTo }
 * 📥 'cert' sin alguno de los dos             ❌ lanza: dice cuál falta y dónde
 * 📥 privkey.pem de otro certificado          ❌ lanza: el servidor no arrancaría (createServer lanza igual, pero sin
 *                                               decir qué archivo sobra)
 * 📥 fullchain.pem sin cadena (un cert.pem)   📤 arranca, con aviso: Node y Netlify rechazarán la conexión
 *
 * @param {string} dir la carpeta cert/
 * @param {{ now?: Date, log?: Pick<Console, 'info' | 'warn' | 'error'> }} [options]
 */
export function loadTlsFiles(dir, { now = new Date(), log = console } = {}) {
    const missing = Object.values(TLS_FILES).filter(name => !existsSync(join(dir, name)));
    if (missing.length) {
        throw new Error(`[tls] Falta ${missing.join(' y ')} en ${dir}: descomprime ahí el zip de certbot.`);
    }

    const cert = readFileSync(join(dir, TLS_FILES.cert));
    const key = readFileSync(join(dir, TLS_FILES.key));
    const chain = countCertificates(cert);

    // El primero del PEM es el del servidor: de él salen la fecha y la comprobación de la clave
    let leaf = null;
    try {
        leaf = new X509Certificate(cert);
    } catch {
        log.warn(`[tls] No se pudo leer ${TLS_FILES.cert} como certificado.`);
    }

    if (leaf && !leaf.checkPrivateKey(createPrivateKey(key))) {
        throw new Error(`[tls] ${TLS_FILES.key} no es la clave de ${TLS_FILES.cert}: copia los dos del mismo zip de certbot.`);
    }

    if (chain < 2) {
        log.warn(`[tls] ${TLS_FILES.cert} trae solo el certificado, sin su cadena: Node, Netlify y otros servidores rechazan la conexión (los navegadores no). Usa el ${TLS_FILES.cert} de certbot, no su cert.pem.`);
    }

    const validTo = leaf ? new Date(leaf.validTo) : null;
    if (validTo) {
        const day = validTo.toISOString().slice(0, 10);
        const daysLeft = Math.floor((validTo.getTime() - now.getTime()) / DAY_MS);
        if (daysLeft < 0) log.error(`[tls] El certificado venció el ${day}: renuévalo con certbot y descomprime sus archivos en ${dir}.`);
        else if (daysLeft <= WARN_DAYS) log.warn(`[tls] El certificado vence el ${day} (en ${daysLeft} días): renuévalo con certbot.`);
        else log.info(`[tls] ${TLS_FILES.cert} (${chain} certificado${chain === 1 ? '' : 's'}), vence el ${day}.`);
    }

    return { cert, key, chain, validTo };
}
