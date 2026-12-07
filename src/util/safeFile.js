import { isAbsolute, relative, resolve, sep } from 'path';

/**
 * fileInside = «la ruta del archivo pedido, dentro de su carpeta», o null si el nombre no es el de un archivo de esa
 * carpeta.
 *
 * Las rutas que sirven archivos reciben el nombre en la URL (GET /novelty/img=<nombre> y parecidas). Express
 * decodifica el parámetro, así que «..%2F..%2F.env» llega como «../../.env», y join(carpeta, nombre) lo resolvía
 * fuera de la carpeta: cualquiera, sin sesión, podía leer cualquier archivo del disco (el .env, la clave TLS de
 * cert/). Aquí el nombre tiene que ser un nombre de archivo, sin carpetas, y la ruta final tiene que quedar
 * dentro de la carpeta.
 *
 * 📥 'uploads', 'novelty_1234.png'          📤 '<uploads>/novelty_1234.png'
 * 📥 'uploads', '../../.env'                📤 null (lleva carpetas)
 * 📥 'uploads', '..\\..\\.env'              📤 null (la barra de Windows también)
 * 📥 'uploads', '..'  ·  ''  ·  undefined   📤 null
 *
 * @param {string} dir   la carpeta de la que se sirve
 * @param {unknown} name el nombre que llegó en la URL (un query puede traer un array)
 * @returns {string | null}
 */
export function fileInside(dir, name) {
    if (typeof name !== 'string' || name === '' || name === '.' || name === '..') return null;
    // ni subcarpetas, ni la barra de Windows, ni el byte nulo
    if (/[\\/\0]/.test(name)) return null;
    const root = resolve(dir);
    const full = resolve(root, name);
    // por si acaso (en Windows, 'D:x' es relativo a otra unidad): la ruta final tiene que colgar de la carpeta
    const rel = relative(root, full);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
    return full;
}
