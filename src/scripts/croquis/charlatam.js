// ══════════════════════════════════════════════════════════════════════
// EL CROQUIS DE CHARLATAM — sacado del plano que usa el local («Charlatam – Salón»)
// ══════════════════════════════════════════════════════════════════════
// Pasado a mano de la imagen del plano (2026-11-29), con el formato de
// floorPlan.schema.js. Un solo salón; las posiciones son las de la imagen, en
// píxeles, al doble (at):
//
//   arriba      la salida, la barra a lo largo, la entrada y el host
//   izquierda   1 a 5, mesas largas, y la 7 y la 6, de pie
//   centro      8/9, 10 y 11/12 a un lado del separador negro; 17/16, 15 y
//               14/13 al otro
//   derecha     18/19 en medio y, contra la pared, 26/25, 24/23, 22 y 21/20
//   abajo       la cocina a la izquierda y el almacén en la esquina
//
// Lo que el plano no dice y aquí es una suposición, para corregir en Client365:
//   - las sillas (cap): 4 en las largas (1 a 7) y 2 en las pequeñas;
//   - no va el separador negro del centro, como las franjas negras de Francisca
//     Orlando: las mesas quedan donde están y su hueco se ve;
//   - la salida, la entrada, el host, la cocina y el almacén van como muebles
//     (se dibujan, no cuentan), y la barra como barra.
//
// Lo carga scripts/cargar-croquis.js. Una vez guardado, manda lo que haya en la
// base: lo que se corrija en Client365 no se pisa salvo con --forzar.



// SCALE = «unidades del croquis por píxel de la imagen»
const SCALE = 2;

// at = «de una caja en píxeles de la imagen a unidades del croquis», con 20 de margen (35 y 52: la esquina del plano)
const at = (x, y, w, h) => ({ x: Math.round((x - 35) * SCALE) + 20, y: Math.round((y - 52) * SCALE) + 20, w: Math.round(w * SCALE), h: Math.round(h * SCALE) });

// mesa = «una pieza del croquis», con su caja en píxeles de la imagen
const mesa = (label, x, y, w = 40, h = 29, { kind = 'cuadrada', cap = 2 } = {}) => ({
    id: `cht-${label}`.replace(/[^A-Za-z0-9-]+/g, '-').toLowerCase(),
    zona: 'salon', kind, label, ...at(x, y, w, h), cap,
});

// larga = «una de las mesas largas de la izquierda» (1 a 5, acostadas; 6 y 7, de pie)
const larga = (label, x, y, w, h) => mesa(label, x, y, w, h, { kind: 'larga', cap: 4 });

// mueble = «algo que se dibuja y no cuenta», con su id a mano
const mueble = (id, label, kind, x, y, w, h) => ({ ...mesa(label, x, y, w, h, { kind, cap: 0 }), id: `cht-${id}` });


export default {
    establishment: '6973a3e0ad31d7c5955657ff',   //  Charlatam
    name: 'Charlatam',
    board: { w: 1460, h: 740, grid: 20 },
    zonas: [
        { id: 'salon', label: 'Salón' },
    ],
    piezas: [
        //  Arriba: la salida, la barra, la entrada y el host
        mueble('salida', 'Salida', 'mueble', 137, 55, 51, 22),
        mueble('barra', 'Barra', 'barra', 203, 67, 369, 40),
        mueble('entrada', 'Entrada', 'mueble', 575, 55, 67, 22),
        mueble('host', 'Host', 'mueble', 685, 56, 50, 30),

        //  La izquierda: 1 a 5 acostadas, y la 7 y la 6 de pie
        larga('1', 38, 101, 64, 29), larga('2', 38, 150, 64, 30), larga('3', 38, 200, 64, 30),
        larga('4', 38, 249, 64, 30), larga('5', 38, 299, 64, 29),
        larga('7', 205, 189, 42, 64), larga('6', 206, 280, 42, 65),

        //  El centro, a los dos lados del separador: 8/9, 10, 11/12 y 17/16, 15, 14/13
        mesa('8', 326, 150), mesa('9', 326, 179), mesa('10', 326, 273), mesa('11', 326, 318), mesa('12', 326, 347),
        mesa('17', 408, 150), mesa('16', 408, 179), mesa('15', 408, 273), mesa('14', 408, 318), mesa('13', 408, 347),

        //  La derecha: 18/19 en medio y, contra la pared, 26/25, 24/23, 22 y 21/20
        mesa('18', 545, 196, 42), mesa('19', 545, 225, 42, 28),
        mesa('26', 696, 114, 42), mesa('25', 696, 143, 42), mesa('24', 696, 180, 42), mesa('23', 696, 209, 42),
        mesa('22', 696, 246, 42), mesa('21', 696, 283, 42), mesa('20', 696, 312, 42),

        //  Abajo: la cocina y el almacén
        mueble('cocina', 'Cocina', 'mueble', 144, 374, 56, 22),
        mueble('almacen', 'Almacén', 'mueble', 650, 347, 90, 51),
    ],
};
