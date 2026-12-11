// scripts/e2e-6.4.mjs
// Verificación END-TO-END local de 6.4 (emulador demo-finanzas, NUNCA el
// proyecto real). Recorre el flujo con los MISMOS servicios y helpers que usa
// la UI:
//
//   apertura-fiel (base + ciclo 2026-12 abierto)
//     → compra personal (1.760)
//     → compra «Reintegro» (3.000, crea la obligación de 6.3)
//     → cerrar factura (sin cargos)
//     → pagar resumen (5.830)
//     → cobrar el reintegro (3.000)
//   y verifica /tarjetas, /balances y /reintegros:
//     caja neta = tu parte (1.070 + 1.760 = 2.830), resultado intacto (0),
//     stock 0, reintegro neto +3.000 y fila «Tarjeta» −5.830.
//
// NO forma parte del runtime ni de los gates: es una corrida manual.
//
// Uso (en AppFinanciera/):
//   npx firebase emulators:start --only firestore,auth --project demo-finanzas
//   $env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
//   $env:AUTH_EMULATOR_HOST = "127.0.0.1:9099"
//   npm run seed:verificacion -- --escenario apertura-fiel
//   node --experimental-detect-module scripts/e2e-6.4.mjs
//   npm run seed:verificacion -- --escenario apertura-fiel   (deja el entorno)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, getDoc, Timestamp } from "firebase/firestore";

import { submitDevolucion } from "../app/agregar/components/reintegros/helpers/submitDevolucion.js";
import balanceDelMes from "../app/balance/services/balanceDelMes.js";
import { cuotaAperturaEnCiclo } from "../app/tarjetas/helpers/apertura.js";
import { cicloDeFecha } from "../app/tarjetas/helpers/ciclo.js";
import { estadoCiclo } from "../app/tarjetas/helpers/estados.js";
import { cicloBloqueado, cicloPendiente } from "../app/tarjetas/helpers/pendiente.js";
import { resumenCiclo } from "../app/tarjetas/helpers/resumen.js";
import { crearCompraConReintegro } from "../app/tarjetas/services/reintegroDeCompra.js";
import {
  agregarCompra,
  guardarEstadoCiclo,
  guardarPago,
  leerTarjetas,
} from "../app/tarjetas/services/tarjetas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PROYECTO = "demo-finanzas";
const TARJETA_ID = "oca";
const CICLO = "2026-12";
const CUENTA = { email: "usuario@demo.local", password: "Prueba-Usuario-2026" };

function log(linea = "") {
  console.log(`[e2e-6.4] ${linea}`);
}

function abort(motivo, extras = []) {
  console.error(`[e2e-6.4] ABORTADO: ${motivo}`);
  for (const linea of extras) console.error(`[e2e-6.4]   ${linea}`);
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
  return ok;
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

async function uidDeLaCuenta(apiKey) {
  const host = process.env.AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: CUENTA.email,
        password: CUENTA.password,
        returnSecureToken: true,
      }),
    },
  );
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    abort(`no se pudo entrar como ${CUENTA.email}`, [
      JSON.stringify(json?.error ?? {}),
      "Corré antes: npm run seed:verificacion -- --escenario apertura-fiel",
    ]);
  }
  return json.localId;
}

// ── guards: solo emulador local ────────────────────────────────────────────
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
const uid = await uidDeLaCuenta(apiKey);

const rulesSrc = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
const testEnv = await initializeTestEnvironment({
  projectId: PROYECTO,
  firestore: { rules: rulesSrc },
});

const db = testEnv.authenticatedContext(uid).firestore();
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

function contexto(tarjeta, cicloKey = CICLO) {
  return {
    compras: tarjeta?.compras ?? [],
    apertura: tarjeta?.apertura ?? [],
    ciclos: tarjeta?.ciclos ?? {},
    cicloActual: cicloDeFecha(ahora, tarjeta?.diaCierre, tarjeta?.diaVencimiento),
    diaCierre: tarjeta?.diaCierre,
    diaVencimiento: tarjeta?.diaVencimiento,
  };
}

try {
  log(`uid=${uid} · proyecto=${PROYECTO} (emulador) · ciclo=${CICLO}`);
  log("");

  // ── estado inicial (seed apertura-fiel) ────────────────────────────────
  const inicial = await leerTarjetas({ db, uid });
  if (!inicial.existe || !inicial.tarjetas?.[TARJETA_ID]) {
    abort("no hay tarjeta sembrada. Corré el seed apertura-fiel.");
  }
  const t0 = inicial.tarjetas[TARJETA_ID];
  const plan = (t0.apertura ?? [])[0];
  const cuota = cuotaAperturaEnCiclo(plan, CICLO);
  const r0 = resumenDe(t0);

  log("0) apertura fiel (12/12)");
  check("E0.1", "cuota de apertura", "12/12", `${cuota?.cuotaActual}/${plan?.cuotasTotal}`);
  check("E0.2", "a pagar", 1070, r0.total.UYU);
  check("E0.3", "deuda total", 1070, r0.deudaTotal.UYU);
  check("E0.4", "pendiente", null, cicloPendiente(contexto(t0)));
  check("E0.5", "ciclo abierto bloqueado", false, cicloBloqueado({ ...contexto(t0), cicloKey: CICLO }));
  check("E0.6", "estado del ciclo", "sin_verificar", estadoCiclo(t0.ciclos ?? {}, CICLO));
  log("");

  // ── 1) compra personal ─────────────────────────────────────────────────
  await agregarCompra({
    db,
    uid,
    tarjetaId: TARJETA_ID,
    compra: {
      fecha: new Date(2026, 10, 19),
      detalle: "URUIMPORTA WEB",
      monto: 1760,
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "personal",
    },
    ahora,
  });
  const t1 = (await leerTarjetas({ db, uid })).tarjetas[TARJETA_ID];
  const r1 = resumenDe(t1);
  log("1) compra personal 1.760 (19/11)");
  check("E1.1", "a pagar", 2830, r1.total.UYU);
  check("E1.2", "deuda total", 2830, r1.deudaTotal.UYU);
  log("");

  // ── 2) compra «Reintegro» (obligación de 6.3) ──────────────────────────
  const creada = await crearCompraConReintegro({
    db,
    uid,
    uidNombre: "Usuario Demo",
    tarjetaId: TARJETA_ID,
    compra: {
      fecha: new Date(2026, 11, 5),
      detalle: "Pasajes",
      monto: 3000,
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "reintegro",
    },
    contraparteNombre: "Tercero",
    ahora,
  });
  const t2 = (await leerTarjetas({ db, uid })).tarjetas[TARJETA_ID];
  const r2 = resumenDe(t2);
  const obl = (await getDoc(doc(db, "reintegros", creada.rid))).data();
  log("2) compra reintegro 3.000 (05/12) → obligación");
  check("E2.1", "a pagar", 5830, r2.total.UYU);
  check("E2.2", "deuda total", 5830, r2.deudaTotal.UYU);
  check("E2.3", "obligación (monto)", 3000, obl.monto);
  check("E2.4", "obligación (devuelto)", 0, obl.devuelto);
  check("E2.5", "obligación (movimiento inicial)", "ninguno", obl.movimientoInicial);
  log("");

  // ── 3) cerrar factura (sin cargos, como deja el modal al quitarlos) ────
  await guardarEstadoCiclo({
    db,
    uid,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    estado: "por_pagar",
    banco: {
      UYU: { total: null, cargos: [] },
      USD: { total: null, cargos: [] },
    },
    ahora,
  });
  const t3 = (await leerTarjetas({ db, uid })).tarjetas[TARJETA_ID];
  const r3 = resumenDe(t3);
  log("3) cerrar factura (sin cargos)");
  check("E3.1", "estado del ciclo", "por_pagar", estadoCiclo(t3.ciclos ?? {}, CICLO));
  check("E3.2", "cargos del banco", 0, r3.cargos.UYU);
  check("E3.3", "total del resumen", 5830, r3.total.UYU);
  log("");

  // ── 4) pagar resumen ───────────────────────────────────────────────────
  await guardarPago({
    db,
    uid,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    moneda: "UYU",
    pago: { monto: r3.total.UYU, fecha: ahora },
    ahora,
  });
  await guardarEstadoCiclo({
    db,
    uid,
    tarjetaId: TARJETA_ID,
    cicloKey: CICLO,
    estado: "pagada",
    ahora,
  });
  const t4 = (await leerTarjetas({ db, uid })).tarjetas[TARJETA_ID];
  const b4 = await balanceDelMes({ db, uid, mes: CICLO, ahora });
  log("4) pagar resumen 5.830 (hoy)");
  check("E4.1", "estado del ciclo", "pagada", estadoCiclo(t4.ciclos ?? {}, CICLO));
  check("E4.2", "pagosTarjeta del balance", 5830, b4.pagosTarjeta);
  check("E4.3", "movimiento (solo pago)", -5830, b4.movimientoEsperado);
  check("E4.4", "resultado", 0, b4.resultado);
  check("E4.5", "stock por cobrar", 3000, b4.stock.pendienteCobro);
  log("");

  // ── 5) cobrar el reintegro ─────────────────────────────────────────────
  await submitDevolucion({
    db,
    uid,
    uidNombre: "Usuario Demo",
    rid: creada.rid,
    monto: 3000,
    realizadoPorUid: null,
    realizadoPorNombre: "Tercero",
    fechaPago: Timestamp.fromDate(ahora),
    detalle: null,
  });
  const oblFinal = (await getDoc(doc(db, "reintegros", creada.rid))).data();
  const b5 = await balanceDelMes({ db, uid, mes: CICLO, ahora });
  log("5) cobrar el reintegro 3.000 (hoy)");
  check("E5.1", "obligación (devuelto)", 3000, oblFinal.devuelto);
  check("E5.2", "reintegros (entradas)", 3000, b5.reintegros.entradas);
  check("E5.3", "reintegros (neto)", 3000, b5.reintegros.neto);
  check("E5.4", "pagosTarjeta", 5830, b5.pagosTarjeta);
  check("E5.5", "movimiento = −tu parte", -2830, b5.movimientoEsperado);
  check("E5.6", "resultado intacto", 0, b5.resultado);
  check("E5.7", "stock por cobrar", 0, b5.stock.pendienteCobro);
  check("E5.8", "stock por devolver", 0, b5.stock.pendienteDevolucion);
  log("");

  log("──────────────────────────────────────────────────────────────");
  log(`tu parte = apertura 1.070 + compra personal 1.760 = ${monto(2830)}`);
  log(`caja: −pago 5.830 + cobro 3.000 = ${monto(-2830)} (movimiento del mes)`);
  log(`/balances ${CICLO}: Tarjeta −5.830 · Reintegros (neto) +3.000 · Movimiento −2.830 · Resultado 0`);
  log(`/reintegros: préstamo saldado (Activos 0 · Saldados 1) · stock 0`);
  log(`/tarjetas: ciclo ${CICLO} «Pagada» · Total 5.830 · Deuda total 5.830`);
  log(`RESULTADO: ${fallos === 0 ? "PASS" : `FAIL (${fallos} chequeo(s))`}`);
} finally {
  await testEnv.cleanup();
}

process.exit(fallos === 0 ? 0 : 1);
