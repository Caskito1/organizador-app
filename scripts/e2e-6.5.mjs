// scripts/e2e-6.5.mjs
// Verificación END-TO-END local de 6.5 (emulador demo-finanzas, NUNCA el
// proyecto real): compra compartida → obligación por la parte ajena → cierre →
// pago → cobro → /tarjetas, /balances y /reintegros de ambos miembros.
//
//   apertura-fiel (grupo de dos) + URUIMPORTA 1.760 al 50 %
//     → obligación 880 (B), tarjeta 2.830 (total), caja neta −1.950 = tu parte
//
// Uso (en AppFinanciera/):
//   npx firebase emulators:start --only firestore,auth --project demo-finanzas
//   $env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
//   $env:AUTH_EMULATOR_HOST = "127.0.0.1:9099"
//   npm run seed:verificacion -- --escenario apertura-fiel
//   node --experimental-detect-module scripts/e2e-6.5.mjs
//   npm run seed:verificacion -- --escenario apertura-fiel   (deja el entorno)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, Timestamp } from "firebase/firestore";

import { submitDevolucion } from "../app/agregar/components/reintegros/helpers/submitDevolucion.js";
import balanceDelMes from "../app/balance/services/balanceDelMes.js";
import { cicloDeFecha } from "../app/tarjetas/helpers/ciclo.js";
import { estadoCiclo } from "../app/tarjetas/helpers/estados.js";
import { sentidoDelViewer, saldoDe } from "../app/reintegros/helpers/modelo.js";
import { resumenCiclo } from "../app/tarjetas/helpers/resumen.js";
import { crearCompraConReintegro } from "../app/tarjetas/services/reintegroDeCompra.js";
import {
  guardarEstadoCiclo,
  guardarPago,
  leerTarjetas,
} from "../app/tarjetas/services/tarjetas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PROYECTO = "demo-finanzas";
const TARJETA_ID = "oca";
const CICLO = "2026-12";
const GRUPO = "grupo-verificacion";
const CUENTAS = {
  A: { email: "usuario@demo.local", password: "Prueba-Usuario-2026", nombre: "Usuario Demo" },
  B: { email: "pareja@demo.local", password: "Prueba-Pareja-2026", nombre: "Compañera Demo" },
};

function log(linea = "") {
  console.log(`[e2e-6.5] ${linea}`);
}

function abort(motivo, extras = []) {
  console.error(`[e2e-6.5] ABORTADO: ${motivo}`);
  for (const linea of extras) console.error(`[e2e-6.5]   ${linea}`);
  process.exit(1);
}

function monto(n) {
  return Number(n).toLocaleString("es-AR");
}

let fallos = 0;

function check(id, etiqueta, esperado, real) {
  const ok = Object.is(esperado, real) || `${esperado}` === `${real}`;
  if (!ok) fallos += 1;
  log(
    `  ${ok ? "PASS" : "FAIL"} ${id} · ${etiqueta}: esperado ${esperado} · real ${real}`,
  );
}

function leerEnvLocal() {
  const ruta = path.join(ROOT, ".env.local");
  const cfg = {};
  if (!fs.existsSync(ruta)) return cfg;

  for (const linea of fs.readFileSync(ruta, "utf8").split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) cfg[m[1]] = m[2];
  }
  return cfg;
}

async function uidDe(cuenta, apiKey) {
  const host = process.env.AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: cuenta.email,
        password: cuenta.password,
        returnSecureToken: true,
      }),
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    abort(`no se pudo entrar como ${cuenta.email}`, [
      JSON.stringify(json?.error ?? {}),
      "Corré antes: npm run seed:verificacion -- --escenario apertura-fiel",
    ]);
  }
  return json.localId;
}

if (PROYECTO !== "demo-finanzas") abort("este script es solo para demo-finanzas.");

const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
if (!fsHost) {
  abort("falta FIRESTORE_EMULATOR_HOST (nunca contra el proyecto real).", [
    'Levantá: npx firebase emulators:start --only firestore,auth --project demo-finanzas',
  ]);
}
if (!["127.0.0.1", "localhost"].includes(fsHost.split(":")[0])) {
  abort(`FIRESTORE_EMULATOR_HOST apunta a "${fsHost}": solo 127.0.0.1/localhost.`);
}

const apiKey = leerEnvLocal().NEXT_PUBLIC_FIREBASE_API_KEY || "demo-key";
const uidA = await uidDe(CUENTAS.A, apiKey);
const uidB = await uidDe(CUENTAS.B, apiKey);

const rulesSrc = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
const testEnv = await initializeTestEnvironment({
  projectId: PROYECTO,
  firestore: { rules: rulesSrc },
});

const dbA = testEnv.authenticatedContext(uidA).firestore();
const dbB = testEnv.authenticatedContext(uidB).firestore();
const ahora = new Date();

function resumenDe(tarjeta, cicloKey = CICLO) {
  return resumenCiclo({
    compras: tarjeta?.compras ?? [],
    apertura: tarjeta?.apertura ?? [],
    cicloKey,
    diaCierre: tarjeta?.diaCierre,
    diaVencimiento: tarjeta?.diaVencimiento,
    banco: tarjeta?.banco?.[cicloKey],
  });
}

try {
  log(`A=${uidA} (${CUENTAS.A.email}) · B=${uidB} (${CUENTAS.B.email}) · grupo=${GRUPO}`);
  log("");

  // ── 0) estado inicial: apertura fiel ────────────────────────────────────
  const inicial = await leerTarjetas({ db: dbA, uid: uidA });
  const t0 = inicial.tarjetas?.[TARJETA_ID];
  if (!inicial.existe || !t0) {
    abort("no hay tarjeta sembrada. Corré el seed apertura-fiel.");
  }
  const r0 = resumenDe(t0);
  log("0) apertura fiel");
  check("E0.1", "a pagar", 1070, r0.total.UYU);
  check("E0.2", "ciclo", "2026-12", cicloDeFecha(ahora, t0.diaCierre, t0.diaVencimiento));
  log("");

  // ── 1) alta compartida 1.760 al 50 % con la compañera ──────────────────
  const creada = await crearCompraConReintegro({
    db: dbA,
    uid: uidA,
    uidNombre: CUENTAS.A.nombre,
    tarjetaId: TARJETA_ID,
    compra: {
      fecha: new Date(2026, 10, 19),
      detalle: "URUIMPORTA WEB",
      monto: 1760,
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "compartido",
      porcentajePropio: 50,
      contraparteUid: uidB,
      contraparteNombre: CUENTAS.B.nombre,
    },
    contraparteNombre: CUENTAS.B.nombre,
    groupId: GRUPO,
    ahora,
  });

  const t1 = (await leerTarjetas({ db: dbA, uid: uidA })).tarjetas[TARJETA_ID];
  const r1 = resumenDe(t1);
  const oSnap = await getDoc(doc(dbA, "reintegros", creada.rid));
  const o = { id: oSnap.id, ...oSnap.data() };
  log("1) alta compartida 1.760 / 50 % → obligación");
  check("E1.1", "a pagar (total 100 %)", 2830, r1.total.UYU);
  check("E1.2", "personales (apertura)", 1070, r1.personales.UYU);
  check("E1.3", "compartidas (total compra)", 1760, r1.compartidas.UYU);
  check("E1.4", "deuda total", 2830, r1.deudaTotal.UYU);
  check("E1.5", "compra: % propio", 50, t1.compras[0].porcentajePropio);
  check("E1.6", "compra: contraparte", uidB, t1.compras[0].contraparteUid);
  check("E1.7", "obligación: parte ajena", 880, o.monto);
  check("E1.8", "obligación: participantes", `${uidA},${uidB}`, o.participantes.join(","));
  check("E1.9", "obligación: grupo", GRUPO, o.groupId);
  check("E1.10", "obligación: origen", "compartido", o.origenDetalle);
  check("E1.11", "obligación: movimientoInicial", "ninguno", o.movimientoInicial);
  log("");

  // ── 2) la compañera ve su por_devolver sin caja ─────────────────────────
  const ob = { id: oSnap.id, ...(await getDoc(doc(dbB, "reintegros", creada.rid))).data() };
  const b2 = await balanceDelMes({ db: dbB, uid: uidB, mes: CICLO, ahora });
  log("2) vista de la compañera");
  check("E2.1", "sentido desde B", "por_devolver", sentidoDelViewer(ob, uidB));
  check("E2.2", "saldo desde B", 880, saldoDe(ob));
  check("E2.3", "stock por devolver (B)", 880, b2.stock.pendienteDevolucion);
  check("E2.4", "movimiento (B)", 0, b2.movimientoEsperado);
  log("");

  // ── 3) cierre y pago del resumen (100 %) ────────────────────────────────
  await guardarEstadoCiclo({
    db: dbA,
    uid: uidA,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    estado: "por_pagar",
    banco: {
      UYU: { total: null, cargos: [] },
      USD: { total: null, cargos: [] },
    },
    ahora,
  });
  await guardarPago({
    db: dbA,
    uid: uidA,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    moneda: "UYU",
    pago: { monto: r1.total.UYU, fecha: ahora },
    ahora,
  });
  await guardarEstadoCiclo({
    db: dbA,
    uid: uidA,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    estado: "pagada",
    ahora,
  });

  const t3 = (await leerTarjetas({ db: dbA, uid: uidA })).tarjetas[TARJETA_ID];
  const b3 = await balanceDelMes({ db: dbA, uid: uidA, mes: CICLO, ahora });
  log("3) cerrar factura + pagar resumen 2.830");
  check("E3.1", "estado del ciclo", "pagada", estadoCiclo(t3.ciclos ?? {}, CICLO));
  check("E3.2", "pagosTarjeta (A)", 2830, b3.pagosTarjeta);
  check("E3.3", "movimiento (A)", -2830, b3.movimientoEsperado);
  check("E3.4", "resultado (A)", 0, b3.resultado);
  check("E3.5", "stock por cobrar (A)", 880, b3.stock.pendienteCobro);
  log("");

  // ── 4) cobro de la parte ajena ──────────────────────────────────────────
  await submitDevolucion({
    db: dbA,
    uid: uidA,
    uidNombre: CUENTAS.A.nombre,
    rid: creada.rid,
    monto: 880,
    realizadoPorUid: uidB,
    realizadoPorNombre: CUENTAS.B.nombre,
    fechaPago: Timestamp.fromDate(ahora),
    detalle: null,
  });

  const b4 = await balanceDelMes({ db: dbA, uid: uidA, mes: CICLO, ahora });
  const b4b = await balanceDelMes({ db: dbB, uid: uidB, mes: CICLO, ahora });
  log("4) cobrar la parte ajena 880");
  check("E4.1", "reintegros neto (A)", 880, b4.reintegros.neto);
  check("E4.2", "tarjeta (A)", 2830, b4.pagosTarjeta);
  check("E4.3", "movimiento = −tu parte (A)", -1950, b4.movimientoEsperado);
  check("E4.4", "resultado (A)", 0, b4.resultado);
  check("E4.5", "stock por cobrar (A)", 0, b4.stock.pendienteCobro);
  check("E4.6", "stock por devolver (B)", 0, b4b.stock.pendienteDevolucion);
  log("");

  log("──────────────────────────────────────────────────────────────");
  log("tu parte = apertura 1.070 + 50 % de 1.760 (880) = 1.950");
  log("caja: −pago 2.830 + cobro 880 = −1.950 (movimiento de diciembre)");
  log("/tarjetas: a pagar 2.830 (100 %) · tag «Reintegro 50%» · ciclo Pagada");
  log("/reintegros: A → 880 por cobrar, chip «Tarjeta · Compartido»; B → 880 por devolver");
  log("/balances: Tarjeta −2.830 · Reintegros (neto) +880 · Movimiento −1.950 · Resultado 0");
  log(`RESULTADO: ${fallos === 0 ? "PASS" : `FAIL (${fallos} chequeo(s))`}`);
} finally {
  await testEnv.cleanup();
}

process.exit(fallos === 0 ? 0 : 1);
