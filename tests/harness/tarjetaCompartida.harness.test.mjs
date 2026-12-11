// tests/harness/tarjetaCompartida.harness.test.mjs
// 6.5 — compra compartida de tarjeta contra el emulador demo-finanzas y las
// reglas reales (PROPUESTA-ETAPA-6.md §16.7, H65-1..H65-8).
//
// Cubre: alta transaccional (obligación por la PARTE AJENA), edición de monto
// y porcentaje, bloqueo con cobros, baja/recrear, cobro parcial y caja, y la
// lectura de la compañera (por_devolver, sin caja al nacer).

import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  Timestamp,
  where,
} from "firebase/firestore";

import {
  guardarTarjeta,
  leerTarjetas,
} from "../../app/tarjetas/services/tarjetas.js";
import {
  crearCompraConReintegro,
  editarCompraVinculada,
  eliminarCompraVinculada,
  recrearReintegro,
} from "../../app/tarjetas/services/reintegroDeCompra.js";
import { submitDevolucion } from "../../app/agregar/components/reintegros/helpers/submitDevolucion.js";
import { calcularBalanceDelMes } from "../../app/balance/helpers/balance.js";
import { saldoDe, sentidoDelViewer } from "../../app/reintegros/helpers/modelo.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rulesSrc = fs.readFileSync(
  path.join(__dirname, "..", "..", "firestore.rules"),
  "utf8",
);

const A = "uid_65_a";
const B = "uid_65_b";
const GRUPO = "g65";
const OCA = { nombre: "OCA", diaCierre: 18, diaVencimiento: 30 };

let testEnv = null;

function dbAs(uid) {
  return testEnv.authenticatedContext(uid).firestore();
}

function fecha(anio, mes1, dia) {
  return new Date(anio, mes1 - 1, dia);
}

async function rechaza(promesa, codigo) {
  await assert.rejects(promesa, (error) => error?.codigo === codigo);
}

async function altaCompartida(over = {}) {
  return crearCompraConReintegro({
    db: dbAs(A),
    uid: A,
    uidNombre: "Alice",
    tarjetaId: "oca",
    ahora: fecha(2026, 12, 10),
    compra: {
      fecha: fecha(2026, 12, 5),
      detalle: "URUIMPORTA WEB",
      monto: 10000,
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "compartido",
      porcentajePropio: 50,
      contraparteUid: B,
      contraparteNombre: "Bea",
      ...over.compra,
    },
    contraparteNombre: "Bea",
    groupId: GRUPO,
    compraId: over.compraId,
    rid: over.rid,
  });
}

async function leerObligacion(rid, uid = A) {
  const snap = await getDoc(doc(dbAs(uid), "reintegros", rid));
  return snap.exists() ? snap.data() : null;
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: "demo-finanzas",
    firestore: { rules: rulesSrc },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();

    await setDoc(doc(db, "users", A), {
      uid: A,
      displayName: "Alice",
      email: "alice@example.com",
    });
    await setDoc(doc(db, "users", B), {
      uid: B,
      displayName: "Bea",
      email: "bea@example.com",
    });
    await setDoc(doc(db, "groups", GRUPO), {
      name: "Grupo 65",
      members: [A, B],
    });
  });

  await guardarTarjeta({ db: dbAs(A), uid: A, tarjetaId: "oca", config: OCA });
});

after(async () => {
  await testEnv.cleanup();
});

test("H65-1 — alta compartida: compra + obligación por la parte ajena + evento", async () => {
  const { compraId, rid, compra } = await altaCompartida();

  assert.equal(typeof compraId, "string");
  assert.equal(compra.gastoVinculadoId, rid);
  assert.equal(compra.tipo, "compartido");
  assert.equal(compra.porcentajePropio, 50);
  assert.equal(compra.contraparteUid, B);
  assert.equal(compra.contraparteNombre, "Bea");

  const t = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t.tarjetas.oca.compras.length, 1);
  assert.equal(t.tarjetas.oca.compras[0].porcentajePropio, 50);
  assert.equal(t.tarjetas.oca.compras[0].contraparteUid, B);

  const o = await leerObligacion(rid);
  assert.equal(o.sentido, "por_cobrar");
  assert.equal(o.monto, 5000);
  assert.equal(o.devuelto, 0);
  assert.equal(o.movimientoInicial, "ninguno");
  assert.equal(o.movimientoInicialTipo, "tarjeta");
  assert.equal(o.gastoVinculadoId, compraId);
  assert.equal(o.contraparteUid, B);
  assert.equal(o.contraparteNombre, "Bea");
  assert.deepEqual(o.participantes, [A, B]);
  assert.equal(o.groupId, GRUPO);
  assert.equal(o.origenDetalle, "compartido");
  assert.equal(o.registradoPor, A);

  const ev = await getDocs(collection(dbAs(A), "reintegros", rid, "eventos"));
  assert.equal(ev.size, 1);
  assert.equal(ev.docs[0].data().monto, 5000);
  assert.equal(ev.docs[0].data().entidad, "obligacion");
});

test("H65-2 — editar monto re-sincroniza la obligación (parte ajena)", async () => {
  const { compraId, rid } = await altaCompartida();

  await editarCompraVinculada({
    db: dbAs(A),
    uid: A,
    tarjetaId: "oca",
    compraId,
    cambios: { monto: 12000 },
    ahora: fecha(2026, 12, 10),
  });

  const o = await leerObligacion(rid);
  assert.equal(o.monto, 6000);

  const t = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t.tarjetas.oca.compras[0].monto, 12000);
  assert.equal(t.tarjetas.oca.compras[0].porcentajePropio, 50);
});

test("H65-3 — editar porcentaje re-sincroniza la obligación", async () => {
  const { compraId, rid } = await altaCompartida({
    compra: { monto: 12000 },
  });

  await editarCompraVinculada({
    db: dbAs(A),
    uid: A,
    tarjetaId: "oca",
    compraId,
    cambios: { porcentajePropio: 40 },
    ahora: fecha(2026, 12, 10),
  });

  const o = await leerObligacion(rid);
  assert.equal(o.monto, 7200);

  const t = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t.tarjetas.oca.compras[0].porcentajePropio, 40);
});

test("H65-4 — con cobros: cambiar monto o % queda bloqueado", async () => {
  const { compraId, rid } = await altaCompartida();

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), "reintegros", rid),
      { devuelto: 1000 },
      { merge: true },
    );
  });

  await rechaza(
    editarCompraVinculada({
      db: dbAs(A),
      uid: A,
      tarjetaId: "oca",
      compraId,
      cambios: { porcentajePropio: 30 },
      ahora: fecha(2026, 12, 10),
    }),
    "MONTO_BLOQUEADO",
  );

  const o = await leerObligacion(rid);
  assert.equal(o.monto, 5000);

  const t = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t.tarjetas.oca.compras[0].porcentajePropio, 50);
});

test("H65-5 — baja: sin cobros elimina lógicamente; con cobros bloquea", async () => {
  const primera = await altaCompartida();

  await eliminarCompraVinculada({
    db: dbAs(A),
    uid: A,
    tarjetaId: "oca",
    compraId: primera.compraId,
    ahora: fecha(2026, 12, 10),
  });

  const o1 = await leerObligacion(primera.rid);
  assert.ok("eliminacion" in o1);

  const t1 = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t1.tarjetas.oca.compras.length, 0);

  const segunda = await altaCompartida({ compra: { monto: 8000 } });
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), "reintegros", segunda.rid),
      { devuelto: 500 },
      { merge: true },
    );
  });

  await rechaza(
    eliminarCompraVinculada({
      db: dbAs(A),
      uid: A,
      tarjetaId: "oca",
      compraId: segunda.compraId,
      ahora: fecha(2026, 12, 10),
    }),
    "COMPRA_CON_COBROS",
  );

  const t2 = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t2.tarjetas.oca.compras.length, 1);
  assert.equal(t2.tarjetas.oca.compras[0].id, segunda.compraId);
});

test("H65-6 — recrear vínculo compartido: parte ajena, participantes y grupo", async () => {
  const { compraId, rid } = await altaCompartida({ compra: { monto: 10000 } });

  // Escenario real de «Recrear reintegro»: la obligación se eliminó desde
  // /reintegros y la compra quedó con el vínculo huérfano (la compra NO se
  // elimina en este flujo).
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(
      doc(ctx.firestore(), "reintegros", rid),
      {
        eliminacion: {
          eliminadaPor: A,
          createdAt: Timestamp.fromDate(fecha(2026, 12, 8)),
          motivo: "prueba",
        },
      },
      { merge: true },
    );
  });

  const r = await recrearReintegro({
    db: dbAs(A),
    uid: A,
    uidNombre: "Alice",
    tarjetaId: "oca",
    compraId,
    ahora: fecha(2026, 12, 10),
  });

  assert.equal(typeof r.rid, "string");
  assert.notEqual(r.rid, rid);

  const o = await leerObligacion(r.rid);
  assert.equal(o.monto, 5000);
  assert.equal(o.contraparteUid, B);
  assert.deepEqual(o.participantes, [A, B]);
  assert.equal(o.groupId, GRUPO);
  assert.equal(o.origenDetalle, "compartido");

  const viejo = await leerObligacion(rid);
  assert.ok("eliminacion" in viejo);

  const t = await leerTarjetas({ db: dbAs(A), uid: A });
  assert.equal(t.tarjetas.oca.compras[0].gastoVinculadoId, r.rid);
});

test("H65-7 — cobro parcial: devuelto, stock y caja del acreedor", async () => {
  const { rid } = await altaCompartida();

  await submitDevolucion({
    db: dbAs(A),
    uid: A,
    uidNombre: "Alice",
    rid,
    monto: 2000,
    realizadoPorUid: B,
    realizadoPorNombre: "Bea",
    fechaPago: Timestamp.fromDate(fecha(2026, 12, 10)),
    detalle: null,
  });

  const oSnap = await getDoc(doc(dbAs(A), "reintegros", rid));
  const o = { id: oSnap.id, ...oSnap.data() };
  assert.equal(o.devuelto, 2000);
  assert.equal(saldoDe(o), 3000);

  const entregasSnap = await getDocs(
    query(
      collection(dbAs(A), "reintegro_devoluciones"),
      where("reintegroId", "==", rid),
    ),
  );
  const entregas = entregasSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  const balance = calcularBalanceDelMes({
    mes: "2026-12",
    uid: A,
    ahora: fecha(2026, 12, 31),
    datos: {
      gastos: [],
      fixedEntries: [],
      ingresos: [],
      obligaciones: [o],
      entregas,
      pagosTarjetaPorMes: {},
    },
    pagosTarjeta: 0,
  });

  assert.equal(balance.reintegros.entradas, 2000);
  assert.equal(balance.reintegros.neto, 2000);
  assert.equal(balance.stock.pendienteCobro, 3000);
  assert.equal(balance.resultado, 0);
  assert.equal(balance.movimientoEsperado, 2000);
});

test("H65-8 — la compañera lee la obligación como por_devolver (sin caja)", async () => {
  const { rid } = await altaCompartida();

  const o = await leerObligacion(rid, B);
  assert.ok(o);
  assert.equal(sentidoDelViewer(o, B), "por_devolver");
  assert.equal(saldoDe(o), 5000);
  assert.equal(o.origenDetalle, "compartido");

  const lista = await getDocs(
    query(
      collection(dbAs(B), "reintegros"),
      where("participantes", "array-contains", B),
    ),
  );
  assert.equal(lista.size, 1);
  assert.equal(lista.docs[0].id, rid);
});
