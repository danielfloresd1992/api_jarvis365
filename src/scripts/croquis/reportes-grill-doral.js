// ══════════════════════════════════════════════════════════════════════
// EL CROQUIS DE REPORTES GRILL DORAL — sacado del plano que usa el local
// ══════════════════════════════════════════════════════════════════════
// Pasado a mano de la imagen del plano (2026-11-29), con el formato de
// floorPlan.schema.js. La imagen llegó GIRADA 180° (los números se leían boca
// abajo): aquí se gira de vuelta (girada), de modo que las mesas quedan derechas.
// Las posiciones son las de la imagen, en píxeles, al doble. Ya girado, de
// izquierda a derecha:
//
//   1 PG a 5 PG   la columna de la izquierda (la 5 PG, redonda, arriba)
//   24 y 23       las dos largas de abajo
//   19 a 22       las redondas, de arriba abajo
//   18 a 13       la columna del medio, con la 16B y la 16A pegadas
//   7 a 12        la siguiente, con la 9B y la 9A pegadas
//   6 a 1         la de la derecha (la 6, más baja, arriba)
//
// Lo que el plano no dice y aquí es una suposición, para corregir en Client365:
//   - todo va en una sola zona, «Salón»: el plano no nombra zonas, y las PG
//     quedan tan pegadas a la 24 que dos placas se pisarían;
//   - las sillas (cap): 2 en las pequeñas (6, 9A, 9B, 16A y 16B), 6 en la 24 y
//     4 en las demás;
//   - las etiquetas van tal cual el plano («1 PG», «9A»): una rotación casa con
//     su mesa por la etiqueta (sin espacios a los lados y en mayúsculas).
//
// Lo carga scripts/cargar-croquis.js. Una vez guardado, manda lo que haya en la
// base: lo que se corrija en Client365 no se pisa salvo con --forzar.



// SCALE = «unidades del croquis por píxel de la imagen»
const SCALE = 2;

// girada = «de la caja de una pieza en la imagen a su sitio en el croquis, girada 180°»: lo que estaba abajo a la
// derecha pasa arriba a la izquierda. 481 y 360 son el borde derecho y el de abajo de lo dibujado, en la imagen
const girada = (x, y, w, h) => ({
    x: Math.round((481 - (x + w)) * SCALE) + 20,
    y: Math.round((360 - (y + h)) * SCALE) + 20,
    w: Math.round(w * SCALE),
    h: Math.round(h * SCALE),
});

// mesa = «una pieza del croquis», con su caja en píxeles de la imagen
const mesa = (label, x, y, w = 38, h = 38, { kind = 'cuadrada', cap = 4 } = {}) => ({
    id: `rgd-${label}`.replace(/[^A-Za-z0-9-]+/g, '-').toLowerCase(),
    zona: 'salon', kind, label, ...girada(x, y, w, h), cap,
});

// pequena = «una de las mesas bajas que van en pareja» (9A/9B, 16A/16B) y redonda = «una de las redondas»
const pequena = (label, x, y) => mesa(label, x, y, 38, 22, { cap: 2 });
const redonda = (label, x, y) => mesa(label, x, y, 38, 38, { kind: 'redonda' });


export default {
    establishment: '637a7a5c1a8ed7ed7d7e71db',   //  Reportes Grill Doral
    name: 'Reportes Grill Doral',
    board: { w: 900, h: 660, grid: 20 },
    zonas: [
        { id: 'salon', label: 'Salón' },
    ],
    piezas: [
        //  La columna de 1 a 6 (en la imagen, a la izquierda)
        mesa('1', 60, 52), mesa('2', 60, 108), mesa('3', 60, 165), mesa('4', 60, 222), mesa('5', 60, 272),
        mesa('6', 60, 329, 38, 23, { cap: 2 }),

        //  La de 12 a 7, con la 9A y la 9B pegadas
        mesa('12', 143, 52), mesa('11', 143, 101), mesa('10', 143, 152),
        pequena('9A', 143, 202), pequena('9B', 143, 224),
        mesa('8', 143, 265), mesa('7', 143, 322),

        //  La de 13 a 18, con la 16A y la 16B pegadas
        mesa('13', 236, 52), mesa('14', 236, 101), mesa('15', 236, 152),
        pequena('16A', 236, 202), pequena('16B', 236, 224),
        mesa('17', 236, 265), mesa('18', 236, 322),

        //  Las redondas, y la 23 y la 24, largas
        redonda('22', 343, 116), redonda('21', 343, 180), redonda('20', 343, 243), redonda('19', 343, 314),
        mesa('23', 329, 52, 45, 30, { kind: 'larga' }),
        mesa('24', 393, 52, 59, 30, { kind: 'larga', cap: 6 }),

        //  Las PG, la 5 PG redonda
        mesa('1 PG', 443, 116), mesa('2 PG', 443, 166), mesa('3 PG', 443, 216), mesa('4 PG', 443, 271),
        redonda('5 PG', 443, 321),
    ],
};
