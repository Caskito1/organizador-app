// scripts/seed-verificacion.mjs
// 6.4/6.5 — Fixtures de verificación LOCAL (emulador Firestore + Auth).
//
// NO toca el proyecto real. Crea dos usuarios de Auth del emulador, el grupo,
// `users/{uid}.tarjetas.oca` y, según el escenario, compras, obligaciones,
// pagos, banco, ingresos y gastos fijos.
//
// Los casos V1–V5 comparten ciclos y se pisan entre sí (V1 y V2 esperan
// totales distintos para 2026-10). Por eso el seed es POR ESCENARIO: cada
// corrida limpia el emulador y deja UN caso listo. `--plan` no escribe nada.
//
// Uso:
//   npm run seed:verificacion -- --plan
//   npm run seed:verificacion -- --escenario v1
//   npm run seed:verificacion -- --escenario real
//   npm run seed:verificacion -- --escenario compartida
//   npm run seed:verificacion -- --escenario base     (solo config + V6)
//
// Requiere los emuladores levantados:
//   npx firebase emulators:start --only firestore,auth --project demo-finanzas

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { Timestamp, doc, writeBatch } from "firebase/firestore";

import {
  validarApertura,
  validarConfig,
} from "../app/tarjetas/helpers/persistencia.js";
import { cicloDeFecha } from "../app/tarjetas/helpers/ciclo.js";
import { cuotaAperturaEnCiclo } from "../app/tarjetas/helpers/apertura.js";
import { cicloBloqueado, cicloPendiente } from "../app/tarjetas/helpers/pendiente.js";
import { matcheoCiclo } from "../app/tarjetas/helpers/banco.js";
import { resumenCiclo } from "../app/tarjetas/helpers/resumen.js";
import {
  calcularBalanceDelMes,
  pagosTarjetaPorMes,
} from "../app/balance/helpers/balance.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PROYECTO = "demo-finanzas";
const GRUPO_ID = "grupo-verificacion";
const TARJETA_ID = "oca";
const CONFIG = { nombre: "OCA", diaCierre: 18, diaVencimiento: 30, activa: true };

// Fecha de referencia de la verificación (10/12/2026). El ciclo actual de la
// app es 2026-12 mientras se corra en diciembre.
const NOW = new Date(2026, 11, 10, 12, 0, 0);
const F = (anio, mes1, dia) => new Date(anio, mes1 - 1, dia);
const ts = (fecha) => Timestamp.fromDate(fecha);

const USUARIO = {
  email: "usuario@demo.local",
  password: "Prueba-Usuario-2026",
  displayName: "Usuario Demo",
};
const PAREJA = {
  email: "pareja@demo.local",
  password: "Prueba-Pareja-2026",
  displayName: "Compañera Demo",
};

function parseArgs(argv) {
  const opciones = { escenario: null, plan: false, reset: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plan") opciones.plan = true;
    else if (arg === "--reset") opciones.reset = true;
    else if (arg === "--escenario") opciones.escenario = argv[(i += 1)] ?? null;
    else if (arg === "--help" || arg === "-h") {
      console.log("Escenarios: base, apertura-fiel, v1, v2, v3, v4, v5, v8, real, v12, compartida");
      process.exit(0);
    } else {
      abort(`argumento desconocido: ${arg}`);
    }
  }

  return opciones;
}

function abort(motivo, extras = []) {
  console.error(`[seed-verificacion] ABORTADO: ${motivo}`);
  for (const linea of extras) console.error(`[seed-verificacion]   ${linea}`);
  process.exit(1);
}

function log(linea = "") {
  console.log(`[seed-verificacion] ${linea}`);
}

function monto(n) {
  return n.toLocaleString("es-AR");
}

// ── builders ───────────────────────────────────────────────────────────────

function compra({
  id,
  fecha,
  detalle,
  monto,
  cuotasTotal = 1,
  tipo = "personal",
  gastoVinculadoId = null,
  contraparteNombre = null,
  contraparteUid = null,
  porcentajePropio = null,
}) {
  const base = {
    id,
    fecha,
    detalle,
    monto,
    moneda: "UYU",
    cuotasTotal,
    tipo,
    gastoVinculadoId,
    contraparteNombre,
    contraparteUid,
    createdAt: NOW,
  };

  if (porcentajePropio !== null) base.porcentajePropio = porcentajePropio;

  return base;
}

function obligacion({
  id,
  compraId,
  monto,
  fecha,
  concepto,
  contraparteNombre,
  contraparteUid = null,
  participantes,
  groupId = null,
  entregas = [],
  origenDetalle = null,
}) {
  const devuelto = entregas.reduce((acc, e) => acc + e.monto, 0);

  return {
    id,
    data: {
      registradoPor: "UID_A",
      registradoPorNombre: USUARIO.displayName,
      contraparteUid,
      contraparteNombre,
      participantes,
      groupId,
      sentido: "por_cobrar",
      monto,
      devuelto,
      movimientoInicial: "ninguno",
      movimientoInicialTipo: "tarjeta",
      gastoVinculadoId: compraId,
      concepto,
      detalle: null,
      fecha,
      ...(origenDetalle ? { origenDetalle } : {}),
      createdAt: fecha,
    },
    entregas,
  };
}

function entrega({ id, reintegroId, monto, fecha, quien, nombre }) {
  return {
    id,
    reintegroId,
    monto,
    realizadoPorUid: quien,
    realizadoPorNombre: nombre,
    registradoPor: quien ?? "UID_A",
    registradoPorNombre: quien ? nombre : USUARIO.displayName,
    fechaPago: fecha,
    detalle: null,
    createdAt: fecha,
  };
}

// Forma del CORTE (v5 / real): desdeCiclo = primer ciclo con cuota desde el
// corte y cuotasTotal = cuotas restantes incluyendo diciembre.
function aperturaPenarol() {
  return {
    id: "apertura-penarol",
    ...validarApertura({
      descripcion: "Peñarol 12/12",
      moneda: "UYU",
      montoCuota: 1070,
      cuotasTotal: 1,
      desdeCiclo: "2026-12",
    }),
  };
}

// Forma FIEL (apertura-fiel / e2e): la apertura como está en el banco —12
// cuotas desde 2026-01— con 2026-01..2026-11 ya pagados. 2026-12 debe derivar
// cuota 12/12 sin pendientes falsos ni CICLO_BLOQUEADO.
function aperturaPenarolFiel() {
  return {
    id: "apertura-penarol",
    ...validarApertura({
      descripcion: "Peñarol 12/12",
      moneda: "UYU",
      montoCuota: 1070,
      cuotasTotal: 12,
      desdeCiclo: "2026-01",
    }),
  };
}

// 2026-01..2026-11 pagados (11 ciclos): el historial de la apertura fiel.
const CICLOS_APERTURA_PAGADOS = Object.fromEntries(
  Array.from({ length: 11 }, (_, i) => {
    const mes = String(i + 1).padStart(2, "0");
    return [`2026-${mes}`, { estado: "pagada" }];
  }),
);

const BANCO_DICIEMBRE = {
  "2026-12": {
    UYU: {
      total: 4239,
      cargos: [
        { id: "cargo-oca-352", detalle: "Con OCA pagás menos", monto: -352, recurrente: false },
        { id: "cargo-seguro-35", detalle: "Seguro de vida sobre saldo", monto: 35, recurrente: true },
      ],
    },
    USD: { total: 0, cargos: [] },
  },
};

// ── escenarios ─────────────────────────────────────────────────────────────

function escenarioBase() {
  return { nombre: "base", descripcion: "solo config + V6 (gastos fijos)", compras: [], apertura: [], pagos: {}, ciclos: {}, banco: {}, reintegros: [], ingresos: [], ciclo: "2026-12" };
}

function escenarioV1() {
  const pasajes = compra({
    id: "v1-pasajes",
    fecha: F(2026, 10, 12),
    detalle: "Pasajes",
    monto: 56000,
    tipo: "reintegro",
    gastoVinculadoId: "r-v1-pasajes",
    contraparteNombre: "Tercero",
  });
  const e = entrega({ id: "e-v1", reintegroId: "r-v1-pasajes", monto: 28000, fecha: F(2026, 10, 20), quien: null, nombre: "Tercero" });

  return {
    nombre: "v1",
    descripcion: "ciclo con cuotas y reintegro parcial",
    compras: [
      compra({ id: "v1-zapatillas", fecha: F(2026, 10, 5), detalle: "Zapatillas", monto: 12000 }),
      compra({ id: "v1-heladera", fecha: F(2026, 10, 10), detalle: "Heladera", monto: 108000, cuotasTotal: 6 }),
      pasajes,
    ],
    apertura: [],
    pagos: {},
    ciclos: {},
    banco: {},
    reintegros: [
      obligacion({ id: "r-v1-pasajes", compraId: "v1-pasajes", monto: 56000, fecha: F(2026, 10, 12), concepto: "Pasajes", contraparteNombre: "Tercero", participantes: ["UID_A"], entregas: [e] }),
    ],
    ingresos: [],
    ciclo: "2026-10",
  };
}

function escenarioV2() {
  return {
    nombre: "v2",
    descripcion: "ciclo con arrastre y compra del 19",
    compras: [
      compra({ id: "v2-computadora", fecha: F(2026, 9, 10), detalle: "Computadora", monto: 108000, cuotasTotal: 6 }),
      compra({ id: "v2-notebook", fecha: F(2026, 10, 2), detalle: "Notebook", monto: 300000, cuotasTotal: 12 }),
      compra({ id: "v2-cena", fecha: F(2026, 10, 15), detalle: "Cena", monto: 9000 }),
      compra({ id: "v2-del19", fecha: F(2026, 10, 19), detalle: "Compra del 19", monto: 50000 }),
    ],
    apertura: [],
    pagos: {},
    ciclos: {},
    banco: {},
    reintegros: [],
    ingresos: [],
    ciclo: "2026-10",
  };
}

function escenarioV3() {
  const e = entrega({ id: "e-v3", reintegroId: "r-v3", monto: 10000, fecha: F(2026, 8, 10), quien: null, nombre: "Tercero" });

  return {
    nombre: "v3",
    descripcion: "ciclo cerrado sin deuda (3/3, cobros)",
    compras: [
      compra({ id: "v3-celular", fecha: F(2026, 7, 10), detalle: "Celular", monto: 270000, cuotasTotal: 3 }),
      compra({ id: "v3-silla", fecha: F(2026, 8, 15), detalle: "Silla", monto: 5000 }),
      compra({ id: "v3-reintegro", fecha: F(2026, 8, 5), detalle: "Reintegro saldado", monto: 10000, tipo: "reintegro", gastoVinculadoId: "r-v3", contraparteNombre: "Tercero" }),
    ],
    apertura: [],
    pagos: {},
    ciclos: {
      "2026-07": { estado: "pagada" },
      "2026-08": { estado: "pagada" },
      "2026-09": { estado: "pagada" },
    },
    banco: {},
    reintegros: [
      obligacion({ id: "r-v3", compraId: "v3-reintegro", monto: 10000, fecha: F(2026, 8, 5), concepto: "Reintegro saldado", contraparteNombre: "Tercero", participantes: ["UID_A"], entregas: [e] }),
    ],
    ingresos: [],
    ciclo: "2026-09",
  };
}

function escenarioV4() {
  const e1 = entrega({ id: "e-v4-1", reintegroId: "r-v4", monto: 28000, fecha: F(2026, 10, 20), quien: null, nombre: "Tercero" });
  const e2 = entrega({ id: "e-v4-2", reintegroId: "r-v4", monto: 28000, fecha: F(2026, 10, 28), quien: null, nombre: "Tercero" });

  return {
    nombre: "v4",
    descripcion: "pasajes cobrados en dos pagos + resumen pagado",
    compras: [
      compra({ id: "v4-pasajes", fecha: F(2026, 10, 12), detalle: "Pasajes", monto: 56000, tipo: "reintegro", gastoVinculadoId: "r-v4", contraparteNombre: "Tercero" }),
    ],
    apertura: [],
    pagos: {
      "2026-10": { UYU: { monto: 56000, fecha: F(2026, 10, 30) } },
    },
    ciclos: { "2026-10": { estado: "pagada" } },
    banco: {},
    reintegros: [
      obligacion({ id: "r-v4", compraId: "v4-pasajes", monto: 56000, fecha: F(2026, 10, 12), concepto: "Pasajes", contraparteNombre: "Tercero", participantes: ["UID_A"], entregas: [e1, e2] }),
    ],
    ingresos: [],
    ciclo: "2026-10",
  };
}

function escenarioV5() {
  return {
    nombre: "v5",
    descripcion: "omisión contra el banco (falta MERPAGO)",
    compras: [
      compra({ id: "v5-uruimporta", fecha: F(2026, 11, 19), detalle: "URUIMPORTA WEB", monto: 1760 }),
    ],
    apertura: [aperturaPenarol()],
    pagos: {},
    ciclos: {},
    banco: BANCO_DICIEMBRE,
    reintegros: [],
    ingresos: [],
    ciclo: "2026-12",
  };
}

function escenarioV8() {
  const e = entrega({ id: "e-v8", reintegroId: "r-v8", monto: 20000, fecha: F(2026, 12, 8), quien: null, nombre: "Tercero" });

  return {
    nombre: "v8",
    descripcion: "reintegro 60.000 en 3 con cobro parcial",
    compras: [
      compra({ id: "v8-reintegro", fecha: F(2026, 12, 5), detalle: "Reintegro 60.000", monto: 60000, cuotasTotal: 3, tipo: "reintegro", gastoVinculadoId: "r-v8", contraparteNombre: "Tercero" }),
    ],
    apertura: [],
    pagos: {},
    ciclos: {},
    banco: {},
    reintegros: [
      obligacion({ id: "r-v8", compraId: "v8-reintegro", monto: 60000, fecha: F(2026, 12, 5), concepto: "Reintegro 60.000", contraparteNombre: "Tercero", participantes: ["UID_A"], entregas: [e] }),
    ],
    ingresos: [],
    ciclo: "2026-12",
  };
}

function escenarioReal() {
  return {
    nombre: "real",
    descripcion: "diciembre real (V7 + V10 + V11) + pago 4.239",
    compras: [
      compra({ id: "real-uruimporta", fecha: F(2026, 11, 19), detalle: "URUIMPORTA WEB", monto: 1760 }),
      compra({ id: "real-merpago", fecha: F(2026, 12, 6), detalle: "MERPAGO*SEP", monto: 5179, cuotasTotal: 3 }),
    ],
    apertura: [aperturaPenarol()],
    pagos: {
      "2026-12": { UYU: { monto: 4239, fecha: F(2026, 12, 30) } },
    },
    ciclos: { "2026-12": { estado: "pagada" } },
    banco: BANCO_DICIEMBRE,
    reintegros: [],
    ingresos: [],
    ciclo: "2026-12",
  };
}

function escenarioV12() {
  return {
    nombre: "v12",
    descripcion: "control US$ 350 vs ficha 355",
    compras: [],
    apertura: [],
    pagos: {},
    ciclos: {},
    banco: {},
    reintegros: [],
    ingresos: [
      { id: "i-v12-usd", tipo: "sueldo", subtipo: "sueldo_dolares", monto: 350, moneda: "USD", fecha: F(2026, 12, 1), createdAt: NOW },
      { id: "i-v12-uyu", tipo: "sueldo", subtipo: "sueldo_pesos", monto: 1000, moneda: "UYU", fecha: F(2026, 12, 2), createdAt: NOW },
    ],
    ciclo: "2026-12",
  };
}

function escenarioCompartida() {
  const compraCompartida = compra({
    id: "comp-uruimporta",
    fecha: F(2026, 11, 19),
    detalle: "URUIMPORTA WEB",
    monto: 1760,
    tipo: "compartido",
    gastoVinculadoId: "r-comp-uruimporta",
    contraparteNombre: PAREJA.displayName,
    contraparteUid: "UID_B",
    porcentajePropio: 50,
  });

  return {
    nombre: "compartida",
    descripcion: "6.5 — URUIMPORTA compartido 50% con la compañera",
    compras: [
      compraCompartida,
      compra({ id: "comp-merpago", fecha: F(2026, 12, 6), detalle: "MERPAGO*SEP", monto: 5179, cuotasTotal: 3 }),
    ],
    apertura: [aperturaPenarol()],
    pagos: {},
    ciclos: { "2026-12": { estado: "por_pagar" } },
    banco: BANCO_DICIEMBRE,
    reintegros: [
      obligacion({
        id: "r-comp-uruimporta",
        compraId: "comp-uruimporta",
        monto: 880,
        fecha: F(2026, 11, 19),
        concepto: "URUIMPORTA WEB",
        contraparteNombre: PAREJA.displayName,
        contraparteUid: "UID_B",
        participantes: ["UID_A", "UID_B"],
        groupId: GRUPO_ID,
        origenDetalle: "compartido",
      }),
    ],
    ingresos: [],
    ciclo: "2026-12",
  };
}

function escenarioAperturaFiel() {
  return {
    nombre: "apertura-fiel",
    descripcion:
      "apertura real 12/12 desde 2026-01 (01..11 pagadas) + ciclo 2026-12 abierto",
    compras: [],
    apertura: [aperturaPenarolFiel()],
    pagos: {},
    ciclos: CICLOS_APERTURA_PAGADOS,
    banco: {},
    reintegros: [],
    ingresos: [],
    ciclo: "2026-12",
  };
}

const ESCENARIOS = {
  base: escenarioBase,
  "apertura-fiel": escenarioAperturaFiel,
  v1: escenarioV1,
  v2: escenarioV2,
  v3: escenarioV3,
  v4: escenarioV4,
  v5: escenarioV5,
  v8: escenarioV8,
  real: escenarioReal,
  v12: escenarioV12,
  compartida: escenarioCompartida,
};

// ── plan / resumen ─────────────────────────────────────────────────────────

function resumenDe(escenario) {
  const r = resumenCiclo({
    compras: escenario.compras,
    apertura: escenario.apertura,
    cicloKey: escenario.ciclo,
    diaCierre: CONFIG.diaCierre,
    diaVencimiento: CONFIG.diaVencimiento,
    banco: escenario.banco?.[escenario.ciclo],
  });

  const stock = escenario.reintegros.reduce(
    (acc, o) => acc + (o.data.monto - o.data.devuelto),
    0,
  );

  return { r, stock };
}

function imprimirEscenario(escenario) {
  const { r, stock } = resumenDe(escenario);

  log(`escenario ${escenario.nombre}: ${escenario.descripcion}`);
  log(
    `  compras=${escenario.compras.length} · apertura=${escenario.apertura.length} · ` +
      `reintegros=${escenario.reintegros.length} · ingresos=${escenario.ingresos.length}`,
  );
  for (const c of escenario.compras) {
    const cicloCompra = cicloDeFecha(
      c.fecha,
      CONFIG.diaCierre,
      CONFIG.diaVencimiento,
    );
    log(
      `    · ${c.detalle} ${monto(c.monto)} ${c.moneda} ${c.cuotasTotal}c ` +
        `tipo=${c.tipo}${c.porcentajePropio ? ` ${c.porcentajePropio}%` : ""} ` +
        `fecha=${c.fecha.toISOString().slice(0, 10)} · ciclo=${cicloCompra ?? "—"}`,
    );
  }
  for (const plan of escenario.apertura) {
    log(
      `    · apertura ${plan.descripcion}: ${monto(plan.montoCuota)} ${plan.moneda} ` +
        `× ${plan.cuotasTotal} desde ${plan.desdeCiclo}`,
    );
  }
  for (const o of escenario.reintegros) {
    log(
      `    · obligación ${o.id}: ${monto(o.data.monto)} · devuelto ${monto(o.data.devuelto)} · ` +
        `participantes=[${o.data.participantes.join(", ")}] · groupId=${o.data.groupId ?? "null"} · ` +
        `origenDetalle=${o.data.origenDetalle ?? "—"}`,
    );
  }
  for (const i of escenario.ingresos) {
    log(
      `    · ingreso ${i.id}: ${monto(i.monto)} ${i.moneda} · ${i.subtipo} · ` +
        `fecha=${i.fecha.toISOString().slice(0, 10)}`,
    );
  }
  for (const [ciclo, porMoneda] of Object.entries(escenario.pagos ?? {})) {
    for (const [moneda, pago] of Object.entries(porMoneda)) {
      log(
        `    · pago ${ciclo} ${moneda}: ${monto(pago.monto)} · ` +
          `fecha=${pago.fecha.toISOString().slice(0, 10)}`,
      );
    }
  }
  log(
    `  ciclo ${escenario.ciclo}: a pagar ${monto(r.total.UYU)} UYU + US$ ${r.total.USD} · ` +
      `por vencer ${monto(r.deudaPorVencer.UYU)} · deuda total ${monto(r.deudaTotal.UYU)} · ` +
      `stock reintegros ${monto(stock)}`,
  );

  // 6.4 — chequeo de forma de la apertura y del bloqueo por pendientes. Mismo
  // criterio que el hook de /tarjetas (cicloActual = ciclo del día del fixture).
  const cicloActual = cicloDeFecha(NOW, CONFIG.diaCierre, CONFIG.diaVencimiento);
  const contexto = {
    compras: escenario.compras,
    apertura: escenario.apertura,
    ciclos: escenario.ciclos ?? {},
    cicloActual,
    diaCierre: CONFIG.diaCierre,
    diaVencimiento: CONFIG.diaVencimiento,
  };
  const pendiente = cicloPendiente(contexto);
  const bloqueado = cicloBloqueado({ ...contexto, cicloKey: escenario.ciclo });
  const pagados = Object.values(escenario.ciclos ?? {}).filter(
    (ciclo) => ciclo?.estado === "pagada",
  ).length;
  log(
    `  forma: ciclo actual ${cicloActual} · ${pagados} ciclo(s) pagado(s) · ` +
      `pendiente ${pendiente ?? "—"} · ciclo ${escenario.ciclo} ` +
      `${bloqueado ? "BLOQUEADO" : "habilitado"}`,
  );
  for (const plan of escenario.apertura) {
    const cuota = cuotaAperturaEnCiclo(plan, escenario.ciclo);
    if (!cuota) continue;
    log(
      `  apertura en ${escenario.ciclo}: ${plan.descripcion} cuota ` +
        `${cuota.cuotaActual}/${plan.cuotasTotal} · ${monto(cuota.monto)} ${plan.moneda ?? "UYU"}`,
    );
  }

  // Verificación de caja con el mismo núcleo de 5.1/6.4.
  const pagos = pagosTarjetaPorMes({
    tarjetas: { oca: { pagos: escenario.pagos ?? {} } },
  });
  const balance = calcularBalanceDelMes({
    mes: escenario.ciclo,
    uid: "UID_A",
    ahora: NOW,
    datos: {
      gastos: [],
      fixedEntries: [
        {
          id: "oca-2026-11",
          usuario: "UID_A",
          periodo: "2026-11",
          montoTotal: 7332,
          paidByUid: "UID_A",
          groupId: null,
          participantes: [{ uid: "UID_A", corresponde: 7332, pagado: 7332 }],
        },
      ],
      ingresos: escenario.ingresos.map((i) => ({ ...i, usuario: "UID_A" })),
      obligaciones: escenario.reintegros.map((o) => ({
        id: o.id,
        ...o.data,
      })),
      entregas: escenario.reintegros.flatMap((o) => o.entregas),
    },
    pagosTarjeta: pagos[escenario.ciclo] ?? 0,
  });
  log(
    `  caja ${escenario.ciclo}: movimiento ${monto(balance.movimientoEsperado)} · ` +
      `resultado ${monto(balance.resultado)} · reintegros neto ${monto(balance.reintegros.neto)} · ` +
      `pagosTarjeta ${monto(balance.pagosTarjeta)} · ingresos US$ ${balance.ingresos.usd}`,
  );

  const banco = escenario.banco?.[escenario.ciclo];
  if (banco) {
    const m = matcheoCiclo({ resumen: r, banco });
    for (const moneda of ["UYU", "USD"]) {
      if (m[moneda].factura === null) continue;
      log(
        `  banco ${moneda}: factura ${monto(m[moneda].factura)} · ` +
          `esperado ${monto(m[moneda].esperado)} · diferencia ${monto(m[moneda].diferencia)}`,
      );
    }
    log("  (el fixture usa el total entero 4.239; el real 4.239,52 deja 0,52)");
  }
  log("");
}

// ── auth (solo apply) ──────────────────────────────────────────────────────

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

async function authRest(endpoint, body, apiKey) {
  const host = process.env.AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/${endpoint}?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, json };
}

async function ensureUser(cuenta, apiKey) {
  const creado = await authRest(
    "accounts:signUp",
    {
      email: cuenta.email,
      password: cuenta.password,
      returnSecureToken: true,
      displayName: cuenta.displayName,
    },
    apiKey,
  );
  if (creado.ok) return { uid: creado.json.localId, nuevo: true };

  const existe = String(creado.json?.error?.message || "").includes("EMAIL_EXISTS");
  if (!existe) {
    abort(`Auth rechazó ${cuenta.email}: ${JSON.stringify(creado.json?.error ?? {})}`);
  }

  const acceso = await authRest(
    "accounts:signInWithPassword",
    { email: cuenta.email, password: cuenta.password, returnSecureToken: true },
    apiKey,
  );
  if (!acceso.ok) {
    abort(`la cuenta ${cuenta.email} existe con OTRA contraseña.`);
  }
  return { uid: acceso.json.localId, nuevo: false };
}

// ── escritura (solo apply) ─────────────────────────────────────────────────

function pagosDe(pagos) {
  const salida = {};

  for (const [ciclo, porMoneda] of Object.entries(pagos ?? {})) {
    salida[ciclo] = {};

    for (const [moneda, pago] of Object.entries(porMoneda)) {
      salida[ciclo][moneda] = {
        monto: pago.monto,
        fecha: ts(pago.fecha),
      };
    }
  }

  return salida;
}

function tarjetaDe(escenario, uids) {
  const config = validarConfig(CONFIG);

  return {
    ...config,
    compras: escenario.compras.map((c) => ({
      ...c,
      contraparteUid:
        c.contraparteUid === "UID_B"
          ? uids.B
          : c.contraparteUid === "UID_A"
            ? uids.A
            : c.contraparteUid,
      fecha: ts(c.fecha),
      createdAt: ts(c.createdAt ?? NOW),
    })),
    pagos: pagosDe(escenario.pagos),
    ciclos: escenario.ciclos ?? {},
    banco: escenario.banco ?? {},
    apertura: escenario.apertura,
    createdAt: ts(NOW),
    updatedAt: ts(NOW),
  };
}

async function aplicar(escenario, uids) {
  const rulesSrc = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  const testEnv = await initializeTestEnvironment({
    projectId: PROYECTO,
    firestore: { rules: rulesSrc },
  });

  try {
    await testEnv.clearFirestore();

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      const batch = writeBatch(db);
      const A = uids.A;
      const B = uids.B;
      const tarjeta = tarjetaDe(escenario, uids);

      batch.set(doc(db, "users", A), {
        uid: A,
        displayName: USUARIO.displayName,
        email: USUARIO.email,
        balances: { meses: {} },
        tarjetas: { [TARJETA_ID]: tarjeta },
      });
      batch.set(doc(db, "users", B), {
        uid: B,
        displayName: PAREJA.displayName,
        email: PAREJA.email,
        balances: { meses: {} },
      });
      batch.set(doc(db, "groups", GRUPO_ID), {
        name: "Grupo verificación",
        members: [A, B],
      });

      // V6 — gasto fijo oca: config + entry 2026-11; sin entry 2026-12.
      batch.set(doc(db, "fixed_expenses", "oca-verificacion"), {
        expenseId: "oca",
        usuario: A,
        montoDefault: null,
        activo: true,
        createdAt: ts(NOW),
      });
      batch.set(doc(db, "fixed_expense_entries", "oca-2026-11"), {
        fixedExpenseId: "oca",
        nombre: "OCA",
        periodo: "2026-11",
        montoTotal: 7332,
        vencimiento: null,
        pagoHasta: null,
        paidByUid: A,
        paidByNombre: USUARIO.displayName,
        usuario: A,
        groupId: null,
        participantes: [{ uid: A, corresponde: 7332, pagado: 7332 }],
        estado: "saldado",
        createdAt: ts(NOW),
      });

      for (const ingreso of escenario.ingresos) {
        batch.set(doc(db, "ingresos", ingreso.id), {
          usuario: A,
          tipo: ingreso.tipo,
          subtipo: ingreso.subtipo,
          monto: ingreso.monto,
          moneda: ingreso.moneda,
          fecha: ts(ingreso.fecha),
          createdAt: ts(ingreso.createdAt ?? NOW),
        });
      }

      for (const o of escenario.reintegros) {
        batch.set(doc(db, "reintegros", o.id), {
          ...o.data,
          registradoPor:
            o.data.registradoPor === "UID_A"
              ? A
              : o.data.registradoPor === "UID_B"
                ? B
                : o.data.registradoPor,
          contraparteUid:
            o.data.contraparteUid === "UID_B"
              ? B
              : o.data.contraparteUid === "UID_A"
                ? A
                : o.data.contraparteUid,
          participantes: o.data.participantes.map((p) =>
            p === "UID_A" ? A : p === "UID_B" ? B : p,
          ),
          fecha: ts(o.data.fecha),
          createdAt: ts(o.data.createdAt),
        });

        batch.set(doc(db, "reintegros", o.id, "eventos", `ev-${o.id}`), {
          registradoPor: A,
          tipo: "creacion",
          entidad: "obligacion",
          monto: o.data.monto,
          sentido: "por_cobrar",
          createdAt: ts(o.data.createdAt),
        });

        for (const e of o.entregas) {
          batch.set(doc(db, "reintegro_devoluciones", e.id), {
            reintegroId: o.id,
            monto: e.monto,
            realizadoPorUid: e.realizadoPorUid === "UID_B" ? B : e.realizadoPorUid,
            realizadoPorNombre: e.realizadoPorNombre,
            registradoPor: e.registradoPor === "UID_A" ? A : e.registradoPor === "UID_B" ? B : e.registradoPor,
            registradoPorNombre: e.registradoPorNombre,
            fechaPago: ts(e.fechaPago),
            detalle: null,
            createdAt: ts(e.createdAt),
          });
        }
      }

      await batch.commit();
    });

    log("APPLY OK — emulador demo-finanzas limpio y sembrado.");
  } finally {
    await testEnv.cleanup();
  }
}

// ── main ───────────────────────────────────────────────────────────────────

const opciones = parseArgs(process.argv.slice(2));
const nombres = opciones.escenario ? [opciones.escenario] : Object.keys(ESCENARIOS);

if (opciones.escenario && !ESCENARIOS[opciones.escenario]) {
  abort(`escenario desconocido: ${opciones.escenario}`, [
    `Disponibles: ${Object.keys(ESCENARIOS).join(", ")}`,
  ]);
}

if (opciones.plan) {
  log(`PROYECTO=${PROYECTO} (emulador) · grupo=${GRUPO_ID} · tarjeta=${TARJETA_ID}`);
  log(`usuarios: ${USUARIO.email} y ${PAREJA.email}`);
  log("todos los escenarios incluyen V6: config oca + entry 2026-11 (7.332, saldado) y sin entry 2026-12");
  log("");
  for (const nombre of nombres) imprimirEscenario(ESCENARIOS[nombre]());
  log("PLAN: no se escribió nada. Para aplicar: --escenario <nombre> (sin --plan).");
  process.exit(0);
}

const fsHost = process.env.FIRESTORE_EMULATOR_HOST;
if (!fsHost) {
  abort("falta FIRESTORE_EMULATOR_HOST (nunca escribir contra el proyecto real).", [
    'Levantá: npx firebase emulators:start --only firestore,auth --project demo-finanzas',
    'Luego: $env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"',
    '       $env:AUTH_EMULATOR_HOST = "127.0.0.1:9099"',
  ]);
}
const hostname = fsHost.split(":")[0];
if (!["127.0.0.1", "localhost"].includes(hostname)) {
  abort(`FIRESTORE_EMULATOR_HOST apunta a "${hostname}": solo 127.0.0.1/localhost.`);
}

if (PROYECTO !== "demo-finanzas") {
  abort("este seed es solo para demo-finanzas.");
}

try {
  await fetch(`http://${fsHost}/`);
} catch {
  abort(`el emulador de Firestore no responde en http://${fsHost}/`);
}

const apiKey = leerEnvLocal().NEXT_PUBLIC_FIREBASE_API_KEY || "demo-key";
const usuario = await ensureUser(USUARIO, apiKey);
const pareja = await ensureUser(PAREJA, apiKey);
const uids = { A: usuario.uid, B: pareja.uid };

log(`usuarios del emulador: A=${uids.A} (${USUARIO.email}) · B=${uids.B} (${PAREJA.email})`);

const nombre = opciones.reset ? "base" : opciones.escenario ?? "base";
const escenario = ESCENARIOS[nombre]();
imprimirEscenario(escenario);
await aplicar(escenario, uids);

log("credenciales (Auth del emulador):");
log(`  Usuario:   ${USUARIO.email} · ${USUARIO.password}`);
log(`  Compañera: ${PAREJA.email} · ${PAREJA.password}`);
log("reset: npm run seed:verificacion -- --reset");
log("la app: http://localhost:3000 (con NEXT_PUBLIC_USE_EMULATOR=true)");
