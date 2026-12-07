import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadTlsFiles, countCertificates, TLS_FILES } from '../src/util/tlsFiles.js';

// ══════════════════════════════════════════════════════════════════════
// EL CERTIFICADO TLS SE LEE DE LOS ARCHIVOS DE CERTBOT, EN cert/ (util/tlsFiles.js)
// Hasta el 2026-12-07 el servidor mandaba solo el certificado, sin su cadena: los navegadores la completaban, pero el
// proxy de insights365 en Netlify (y cualquier Node) rechazaba la conexión y daba 502.
// Los certificados de aquí son desechables: los hace openssl (lo trae Git para Windows) en una carpeta temporal.
// ══════════════════════════════════════════════════════════════════════

const HAS_OPENSSL = (() => {
    try {
        execFileSync('openssl', ['version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
})();
const NEEDS_OPENSSL = { skip: HAS_OPENSSL ? false : 'sin openssl no se pueden hacer certificados de prueba' };

const BASE = mkdtempSync(join(tmpdir(), 'tlsfiles-'));
test.after(() => rmSync(BASE, { recursive: true, force: true }));

type Pem = { cert: string; key: string };
// selfSigned = «un certificado de prueba con su clave», válido `days` días
function selfSigned(name: string, days: number): Pem {
    const cert = join(BASE, `${name}.crt`);
    const key = join(BASE, `${name}.key`);
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-keyout', key, '-out', cert, '-days', String(days), '-subj', `/CN=${name}`], { stdio: 'ignore' });
    return { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') };
}

// folder = «una carpeta cert/ de prueba con estos archivos»
let folders = 0;
function folder(files: Record<string, string>): string {
    const dir = join(BASE, `server-${++folders}`);
    mkdirSync(dir);
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    return dir;
}

// quietLog = «una consola que apunta lo que se le dice, para mirarlo»
function quietLog() {
    const lines = { info: [] as string[], warn: [] as string[], error: [] as string[] };
    return {
        lines,
        log: { info: (m: string) => lines.info.push(m), warn: (m: string) => lines.warn.push(m), error: (m: string) => lines.error.push(m) },
    };
}

const fixtures = HAS_OPENSSL
    ? { server: selfSigned('servidor', 90), intermediate: selfSigned('intermedio', 90), soon: selfSigned('por-vencer', 5) }
    : null;

test('cuenta los certificados de un PEM', () => {
    const one = '-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----\n';
    assert.equal(countCertificates(''), 0);
    assert.equal(countCertificates(one), 1);
    assert.equal(countCertificates(one + one + one), 3);
});

test('sin archivos no arranca, y el error dice cuáles faltan', () => {
    assert.throws(() => loadTlsFiles(folder({}), quietLog()), /Falta fullchain\.pem y privkey\.pem/);
    assert.throws(() => loadTlsFiles(folder({ 'fullchain.pem': 'x' }), quietLog()), /Falta privkey\.pem en/);
});

test('con los de certbot usa fullchain.pem, con su cadena, sin avisos', NEEDS_OPENSSL, () => {
    const { server, intermediate } = fixtures!;
    const { lines, log } = quietLog();
    // fullchain.pem y no cert.pem: cert.pem no trae la cadena
    assert.deepEqual(TLS_FILES, { cert: 'fullchain.pem', key: 'privkey.pem' });
    const tls = loadTlsFiles(folder({ 'fullchain.pem': server.cert + intermediate.cert, 'privkey.pem': server.key }), { log });
    assert.equal(tls.chain, 2);
    assert.equal(String(tls.key), server.key);
    assert.deepEqual(lines.warn, []);
    assert.deepEqual(lines.error, []);
    assert.match(lines.info[0], /fullchain\.pem \(2 certificados\), vence el \d{4}-\d{2}-\d{2}/);
});

test('cert.pem copiado como fullchain.pem (sin cadena) también avisa', NEEDS_OPENSSL, () => {
    const { server } = fixtures!;
    const { lines, log } = quietLog();
    loadTlsFiles(folder({ 'fullchain.pem': server.cert, 'privkey.pem': server.key }), { log });
    assert.match(lines.warn.join('\n'), /sin su cadena/);
});

test('una clave de otro certificado no arranca, y el error dice qué archivo sobra', NEEDS_OPENSSL, () => {
    const { server, intermediate } = fixtures!;
    const dir = folder({ 'fullchain.pem': server.cert + intermediate.cert, 'privkey.pem': intermediate.key });
    assert.throws(() => loadTlsFiles(dir, quietLog()), /privkey\.pem no es la clave de fullchain\.pem/);
});

test('avisa cuando el certificado está por vencer o ya venció', NEEDS_OPENSSL, () => {
    const { server, intermediate, soon } = fixtures!;

    const close = quietLog();
    loadTlsFiles(folder({ 'fullchain.pem': soon.cert + intermediate.cert, 'privkey.pem': soon.key }), { log: close.log });
    assert.match(close.lines.warn.join('\n'), /vence el .* \(en [0-5] días\)/);

    const late = quietLog();
    const in400Days = new Date(Date.now() + 400 * 86_400_000);
    loadTlsFiles(folder({ 'fullchain.pem': server.cert + intermediate.cert, 'privkey.pem': server.key }), { now: in400Days, log: late.log });
    assert.match(late.lines.error.join('\n'), /venció el/);
});
