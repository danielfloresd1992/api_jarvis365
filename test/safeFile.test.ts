import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from 'node:http';
import express from 'express';
import { fileInside } from '../src/util/safeFile.js';

// ══════════════════════════════════════════════════════════════════════
// LAS RUTAS QUE SIRVEN ARCHIVOS NO SALEN DE SU CARPETA (util/safeFile.js)
// Antes, GET /novelty/img=..%2F..%2F.env entregaba el .env: Express decodifica el
// parámetro y join() resolvía los «..» fuera de la carpeta.
// ══════════════════════════════════════════════════════════════════════

const DIR = resolve('/srv/uploads');

test('un nombre de archivo de la carpeta se sirve desde ella', () => {
    assert.equal(fileInside(DIR, 'novelty_1234.png'), join(DIR, 'novelty_1234.png'));
    assert.equal(fileInside(DIR, 'foto con espacios (1).jpg'), join(DIR, 'foto con espacios (1).jpg'));
    assert.equal(fileInside(DIR, '..algo.png'), join(DIR, '..algo.png'), 'un nombre que empieza por dos puntos no es subir de carpeta');
});

test('un nombre que sale de la carpeta no se sirve', () => {
    for (const nombre of ['../.env', '../../.env', '..\\..\\.env', 'sub/archivo.png', 'sub\\archivo.png', '/etc/passwd', 'C:\\Windows\\win.ini', '..', '.', '', 'a\0.png']) {
        assert.equal(fileInside(DIR, nombre), null, JSON.stringify(nombre));
    }
});

test('lo que no es un texto (un query repetido trae un array) no se sirve', () => {
    for (const raro of [undefined, null, 42, ['a.png'], { name: 'a.png' }]) assert.equal(fileInside(DIR, raro), null);
});

test('con Express de verdad: ..%2F y ..%5C ya no entregan un archivo de fuera', async () => {
    const base = mkdtempSync(join(tmpdir(), 'safefile-'));
    const carpeta = join(base, 'imageNovelty');
    mkdirSync(carpeta);
    writeFileSync(join(carpeta, 'a.png'), 'foto');
    writeFileSync(join(base, 'secreto.txt'), 'SECRETO');

    // El mismo manejador que GET /novelty/img=:img, ya con fileInside
    const app = express();
    app.get('/novelty/img=:img', (req, res) => {
        const pathFile = fileInside(carpeta, req.params.img);
        if (!pathFile) return res.status(404).json({ error: 'File not found', status: 404 });
        return res.sendFile(pathFile);
    });
    app.get('/multimedia', (req, res) => {
        const pathFile = fileInside(carpeta, req.query.filename);
        if (!pathFile) return res.status(404).json({ error: 'File not found', status: 404 });
        return res.sendFile(pathFile);
    });

    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const get = (path: string) => new Promise<{ status: number; body: string }>((ok, ko) => {
        request({ port, path }, res => {
            let body = '';
            res.on('data', chunk => { body += chunk; });
            res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
        }).on('error', ko).end();
    });

    try {
        assert.deepEqual(await get('/novelty/img=a.png'), { status: 200, body: 'foto' });
        for (const path of ['/novelty/img=..%2Fsecreto.txt', '/novelty/img=..%5Csecreto.txt', '/novelty/img=..%2F..%2F..%2Fsecreto.txt', '/multimedia?filename=../secreto.txt']) {
            const { status, body } = await get(path);
            assert.equal(status, 404, path);
            assert.doesNotMatch(body, /SECRETO/, path);
        }
    } finally {
        server.close();
        rmSync(base, { recursive: true, force: true });
    }
});
