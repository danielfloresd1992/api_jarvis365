import express from 'express';
import controller from './rotationAnalytics.controller.js';
import { asyncHandler } from '../../middleware/asyncHandler.js';
import { extendSession, validateSession } from '../../middleware/validateSessionAndUser.js';
import nameApi from '../../libs/name_api.js';
import { loadAccess } from '../access/access.middleware.js';
const routerRotationAnalytics = express.Router();



// ══════════════════════════════════════════════════════════════════════
// LA ANALÍTICA DE LAS ROTACIONES — la pestaña «Analítica» de insights365
// ══════════════════════════════════════════════════════════════════════
//
// Todas son GET, con sesión (o una llave de lectura) y con loadAccess: cada quien ve solo sus locales. En todas,
// `establishments` es una lista de _id separados por comas; sin ella, todos los locales de quien llama, y pedir uno
// que no puede ver responde 403. Los días son operativos (08:00 a 07:00 en America/Caracas), AAAA-MM-DD; sin `from`
// ni `to`, los últimos 30 días. Como mucho 400 días. `shift` = day | night, opcional.
//
//   GET /rotation/analytics?establishments=&from=&to=&shift=
//       El tablero del rango: totales y su periodo anterior, la serie por día (también de cada local), el mapa de
//       calor día × hora, horas y días pico, las duraciones (primera atención, limpieza, estancia), las etapas de los
//       pedidos, cada plato, las incidencias (demoras y avisos reportados, abandonadas, recuperadas), cada local, las
//       mesas con más rotaciones y los gerentes con más toques. En `reports`, las rotaciones de cada día según el
//       resumen de los informes diarios, con su periodo anterior (null si no se pudieron leer).
//
//   GET /rotation/analytics/history?establishments=&years=2024,2025,2026
//       Las rotaciones de cada mes de esos años (por defecto, este y los dos anteriores, como mucho 6): desde los
//       informes diarios (`reports`) y desde las rotaciones de Mesas (`rotations`).
//
//   GET /rotation/analytics/forecast?establishments=&horizon=14
//       Las predicciones: los próximos días (7 a 31) con su banda del 80 %, cómo acaban este mes y el siguiente, la
//       precisión que habría tenido en las dos últimas semanas, las horas pico esperadas y lo de cada local.
//
//   GET /rotation/analytics/alerts?establishments=&from=&to=&shift=
//       Las alertas aprobadas del rango: por categoría, por alerta, por local, por día y por hora.
//
//   GET /rotation/analytics/query?metric=&groupBy=&splitBy=&stat=&weekdays=&hourFrom=&hourTo=&dishType=&takeOut=&limit=
//       La consulta a medida, con piezas cerradas (QUERY_METRICS, QUERY_DIMENSIONS en rotationAnalytics.lib.js).
//
// Ninguna choca con las de /rotation: ahí no hay una ruta con parámetro suelto (/rotation/:x) que se las trague.



routerRotationAnalytics.get(`${nameApi}/rotation/analytics`, extendSession, validateSession, loadAccess, asyncHandler(controller.getAnalytics));

routerRotationAnalytics.get(`${nameApi}/rotation/analytics/history`, extendSession, validateSession, loadAccess, asyncHandler(controller.getHistory));

routerRotationAnalytics.get(`${nameApi}/rotation/analytics/forecast`, extendSession, validateSession, loadAccess, asyncHandler(controller.getForecast));

routerRotationAnalytics.get(`${nameApi}/rotation/analytics/alerts`, extendSession, validateSession, loadAccess, asyncHandler(controller.getAlerts));

routerRotationAnalytics.get(`${nameApi}/rotation/analytics/query`, extendSession, validateSession, loadAccess, asyncHandler(controller.runQuery));



export { routerRotationAnalytics };
