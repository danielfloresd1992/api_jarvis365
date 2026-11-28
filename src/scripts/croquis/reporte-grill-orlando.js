// ══════════════════════════════════════════════════════════════════════
// EL CROQUIS DE REPORTE GRILL ORLANDO — sacado del plano que usa el local
// ══════════════════════════════════════════════════════════════════════
// Pasado a mano de la imagen del plano (2026-11-28), con el formato de
// floorPlan.schema.js. El plano son dos hojas, el salón y la terraza; aquí van
// en un solo croquis, la terraza debajo del salón como en la imagen (un poco
// más cerca). Las posiciones son las de la imagen, en píxeles, al doble (at):
//
//   Zona 3    la barra arriba y, debajo, 35, 34, 33, 32 y 31 (mesas anchas)
//   Zona 2    la columna del medio: 29/28, 27, 26/25, 24/23, 22/21 (parejas
//             de mesas pequeñas pegadas) y 20
//   Zona 1    dos columnas: 17 a 11 y 7 a 1
//   Terraza   tres columnas: 66 a 61, 55 a 51 y 45 a 41; la entrada al salón
//             arriba a la derecha y, abajo, el área de host y la entrada
//
// Lo que el plano no dice y aquí es una suposición, para corregir en Client365:
//   - las sillas (cap): 2 en las mesas pequeñas de la Zona 2, 4 en las demás;
//   - la barra: el plano solo pone «BARRA» encima de la 35, sin dibujarla; va
//     ahí como un bloque con su nombre;
//   - no van las franjas negras (tabiques), como en Francisca Orlando: las
//     zonas ya se ven separadas por sus placas;
//   - la entrada al salón, el área de host y la entrada van como muebles (se
//     dibujan, no cuentan).
//
// Lo carga scripts/cargar-croquis.js. Una vez guardado, manda lo que haya en la
// base: lo que se corrija en Client365 no se pisa salvo con --forzar.



// SCALE = «unidades del croquis por píxel de la imagen»; TERRAZA_UP = «cuánto
// se sube la terraza», en píxeles de la imagen, para que no quede tan lejos
const SCALE = 2;
const TERRAZA_UP = 30;

// at = «de píxeles de la imagen a unidades del croquis», con 20 de margen
const at = (x, y) => ({ x: Math.round((x - 42) * SCALE) + 20, y: Math.round((y - 44) * SCALE) + 20 });
const size = (w, h) => ({ w: Math.round(w * SCALE), h: Math.round(h * SCALE) });

// mesa = «una pieza del croquis», con su posición y su tamaño en píxeles de la imagen
const mesa = (zona, label, x, y, w, h, { kind = 'cuadrada', cap = 4 } = {}) => ({
    id: `rgo-${zona}-${label}`.replace(/[^A-Za-z0-9-]+/g, '-').toLowerCase(),
    zona, kind, label, ...at(x, y), ...size(w, h), cap,
});

// Las mesas de cada sitio, con el tamaño que tienen en el plano
const ancha = (label, y) => mesa('zona-3', label, 151, y, 46, 27, { kind: 'larga' });
const pequena = (label, y) => mesa('zona-2', label, 380, y, 27, 22, { cap: 2 });
const salon = (label, x, y) => mesa('zona-1', label, x, y, 28, 28);
const terraza = (label, x, y) => mesa('terraza', label, x, y - TERRAZA_UP, 28, 31);

// mueble = «algo que se dibuja y no cuenta», con su id a mano (el nombre lleva tildes y espacios)
const mueble = (zona, id, label, kind, x, y, w, h) => ({ ...mesa(zona, label, x, y, w, h, { kind, cap: 0 }), id: `rgo-${zona}-${id}` });


export default {
    establishment: '637a78031a8ed7ed7d7e71cd',   //  Reporte Grill Orlando
    name: 'Reporte Grill Orlando',
    board: { w: 1280, h: 1460, grid: 20 },
    zonas: [
        { id: 'zona-1', label: 'Zona 1' },
        { id: 'zona-2', label: 'Zona 2' },
        { id: 'zona-3', label: 'Zona 3' },
        { id: 'terraza', label: 'Terraza' },
    ],
    piezas: [
        //  Zona 3: la barra y, debajo, las mesas anchas
        mueble('zona-3', 'barra', 'Barra', 'barra', 136, 50, 75, 40),
        ancha('35', 101), ancha('34', 149), ancha('33', 200), ancha('32', 257), ancha('31', 304),

        //  Zona 2: las parejas de mesas pequeñas, la 27 sola y la 20, más alta
        pequena('29', 57), pequena('28', 79), pequena('27', 114),
        pequena('26', 148), pequena('25', 170), pequena('24', 205), pequena('23', 227),
        pequena('22', 266), pequena('21', 288),
        mesa('zona-2', '20', 380, 318, 27, 32),

        //  Zona 1: 17 a 11 a la izquierda y 7 a 1 a la derecha
        salon('17', 500, 66), salon('16', 500, 110), salon('15', 500, 153), salon('14', 500, 196),
        salon('13', 500, 241), salon('12', 500, 283), salon('11', 502, 328),
        salon('7', 628, 70), salon('6', 628, 113), salon('5', 628, 156), salon('4', 628, 199),
        salon('3', 628, 245), salon('2', 628, 286), salon('1', 628, 328),

        //  Terraza: 66 a 61, 55 a 51 y 45 a 41
        terraza('66', 112, 474), terraza('65', 112, 520), terraza('64', 112, 567),
        terraza('63', 113, 624), terraza('62', 113, 674), terraza('61', 114, 724),
        terraza('55', 253, 473), terraza('54', 253, 520), terraza('53', 254, 568),
        terraza('52', 254, 624), terraza('51', 255, 677),
        terraza('45', 395, 472), terraza('44', 395, 520), terraza('43', 395, 567),
        terraza('42', 397, 624), terraza('41', 398, 675),

        //  La entrada al salón arriba a la derecha; abajo, el área de host y la entrada
        mueble('terraza', 'entrada-salon', 'Entrada al salón', 'mueble', 500, 446 - TERRAZA_UP, 79, 32),
        mueble('terraza', 'host', 'Área de host', 'mueble', 360, 745 - TERRAZA_UP, 98, 33),
        mueble('terraza', 'entrada', 'Entrada', 'mueble', 501, 745 - TERRAZA_UP, 80, 33),
    ],
};
