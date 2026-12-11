// tests/unit/tarjetaCompartido.test.mjs
// 6.5 — compra de tarjeta compartida (sin emulador). Protege
// PROPUESTA-ETAPA-6.md §16: parte ajena/propia, obligación por la parte ajena,
// buckets del resumen, persistencia de los campos y espejo de la compañera.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  normalizarTarjeta,
  conCompraEditada,
  validarCompra,
} from "../../app/tarjetas/helpers/persistencia.js";
import { desgloseCiclo } from "../../app/tarjetas/helpers/deuda.js";
import { resumenCiclo } from "../../app/tarjetas/helpers/resumen.js";
import { obligacionDeCompra } from "../../app/tarjetas/helpers/obligacion.js";
import {
  montoObligacionDeCompra,
  parteAjenaDeCompra,
  partePropiaDeCompra,
  resolverGrupoCompartido,
} from "../../app/tarjetas/helpers/compartido.js";
import {
  entradasDelMes,
  saldoDe,
  salidasDelMes,
  sentidoDelViewer,
  tipoDineroDe,
} from "../../app/reintegros/helpers/modelo.js";

const A = "uid_alice";
const B = "uid_bea";
const FECHA = new Date(2026, 11, 5);

function compra(over = {}) {
  return {
    fecha: FECHA,
    detalle: "URUIMPORTA WEB",
    monto: 10000,
    moneda: "UYU",
    cuotasTotal: 1,
    tipo: "compartido",
    porcentajePropio: 50,
    contraparteUid: B,
    contraparteNombre: "Bea",
    ...over,
  };
}

function lanza(fn, codigo) {
  assert.throws(fn, (error) => error?.codigo === codigo);
}

// ── P-U: validarCompra ─────────────────────────────────────────────────────

test("P-U1 — compartido 50 %: devuelve tipo, porcentaje, UID y nombre", () => {
  const c = validarCompra(compra());

  assert.equal(c.tipo, "compartido");
  assert.equal(c.porcentajePropio, 50);
  assert.equal(c.contraparteUid, B);
  assert.equal(c.contraparteNombre, "Bea");
  assert.equal(c.monto, 10000);
  assert.equal(c.moneda, "UYU");
});

test("P-U2 — porcentaje fuera de 1..99, decimal o ausente: COMPRA_INVALIDA", () => {
  for (const porcentajePropio of [0, 100, 101, 50.5, undefined, null, "x"]) {
    lanza(
      () => validarCompra(compra({ porcentajePropio })),
      "COMPRA_INVALIDA",
    );
  }
});

test("P-U3 — compartido sin persona o sin nombre: COMPRA_INVALIDA", () => {
  lanza(() => validarCompra(compra({ contraparteUid: "  " })), "COMPRA_INVALIDA");
  lanza(() => validarCompra(compra({ contraparteNombre: "  " })), "COMPRA_INVALIDA");
  lanza(() => validarCompra(compra({ moneda: "USD" })), "COMPRA_INVALIDA");
});

test("P-U4 — resolverGrupoCompartido: solo miembros que comparten grupo", () => {
  const groups = [
    { id: "g1", members: [A, B] },
    { id: "g2", members: ["uid_c"] },
  ];

  assert.equal(resolverGrupoCompartido(groups, A, B)?.id, "g1");
  assert.equal(resolverGrupoCompartido(groups, A, "uid_c"), null);
  assert.equal(resolverGrupoCompartido(groups, A, A), null);
  assert.equal(resolverGrupoCompartido([], A, B), null);
});

test("P-U5 — porcentaje 1..99 pero el monto no deja dos partes: COMPRA_INVALIDA", () => {
  // 1 peso al 50 % → ajena 1, propia 0.
  lanza(
    () => validarCompra(compra({ monto: 1, porcentajePropio: 50 })),
    "COMPRA_INVALIDA",
  );
});

test("P-U6 — normalizarTarjeta conserva y normaliza los campos de la compartida", () => {
  const t = normalizarTarjeta({
    compras: [
      {
        id: "c1",
        tipo: "compartido",
        monto: 1000,
        porcentajePropio: "50",
        contraparteUid: " B ",
        contraparteNombre: " Bea ",
      },
      { id: "c2", tipo: "personal", monto: 500 },
    ],
  });

  assert.equal(t.compras[0].porcentajePropio, 50);
  assert.equal(t.compras[0].contraparteUid, "B");
  assert.equal(t.compras[0].contraparteNombre, "Bea");
  assert.equal(t.compras[1].porcentajePropio, undefined);
  assert.equal(t.compras[1].contraparteUid, undefined);
});

test("P-U7 — editar porcentaje/monto no borra los campos (I-16-1)", () => {
  const tarjetas = {
    oca: {
      compras: [
        {
          id: "c1",
          ...validarCompra(compra()),
          createdAt: "T1",
        },
      ],
    },
  };

  const editada = conCompraEditada(tarjetas, "oca", "c1", {
    porcentajePropio: 40,
  });

  assert.equal(editada.compra.porcentajePropio, 40);
  assert.equal(editada.compra.contraparteUid, B);
  assert.equal(editada.compra.contraparteNombre, "Bea");
  assert.equal(editada.compra.tipo, "compartido");
});

// ── C-U: parte ajena / propia ──────────────────────────────────────────────

test("C-U1 — redondeo: la parte propia absorbe el resto", () => {
  assert.deepEqual(
    [parteAjenaDeCompra(compra({ monto: 100000 })), partePropiaDeCompra(compra({ monto: 100000 }))],
    [50000, 50000],
  );
  assert.deepEqual(
    [parteAjenaDeCompra(compra({ monto: 99999 })), partePropiaDeCompra(compra({ monto: 99999 }))],
    [50000, 49999],
  );
  assert.deepEqual(
    [parteAjenaDeCompra(compra({ monto: 1000, porcentajePropio: 33 })), partePropiaDeCompra(compra({ monto: 1000, porcentajePropio: 33 }))],
    [670, 330],
  );
});

test("C-U2 — montoObligacionDeCompra: reintegro = total; compartida = ajena", () => {
  assert.equal(
    montoObligacionDeCompra(compra({ tipo: "reintegro", monto: 56000 })),
    56000,
  );
  assert.equal(
    montoObligacionDeCompra(compra({ monto: 100000, porcentajePropio: 50 })),
    50000,
  );
  assert.equal(montoObligacionDeCompra(compra({ tipo: "personal" })), null);
});

// ── O-U: obligación ────────────────────────────────────────────────────────

test("O-U1 — obligación compartida: parte ajena, participantes, grupo y origen", () => {
  const o = obligacionDeCompra({
    uid: A,
    uidNombre: "Alice",
    compra: {
      id: "c1",
      ...validarCompra(compra({ monto: 10000, porcentajePropio: 50 })),
      fecha: FECHA,
    },
    contraparteNombre: "Bea",
    groupId: "g1",
  });

  assert.equal(o.sentido, "por_cobrar");
  assert.equal(o.monto, 5000);
  assert.equal(o.movimientoInicial, "ninguno");
  assert.equal(o.movimientoInicialTipo, "tarjeta");
  assert.equal(o.gastoVinculadoId, "c1");
  assert.equal(o.contraparteUid, B);
  assert.equal(o.contraparteNombre, "Bea");
  assert.deepEqual(o.participantes, [A, B]);
  assert.equal(o.groupId, "g1");
  assert.equal(o.origenDetalle, "compartido");
  assert.equal(o.concepto, "URUIMPORTA WEB");
});

test("O-U2 — compartida sin grupo o con uno mismo: REINTEGRO_INVALIDO", () => {
  const base = {
    uid: A,
    uidNombre: "Alice",
    compra: {
      id: "c1",
      ...validarCompra(compra()),
      fecha: FECHA,
    },
    contraparteNombre: "Bea",
  };

  lanza(() => obligacionDeCompra({ ...base, groupId: null }), "REINTEGRO_INVALIDO");

  const conUnoMismo = {
    ...base,
    compra: { ...base.compra, contraparteUid: A },
    groupId: "g1",
  };
  lanza(() => obligacionDeCompra(conUnoMismo), "REINTEGRO_INVALIDO");
});

// ── D-U: desglose y resumen ────────────────────────────────────────────────

const COMPRAS = [
  compra({ monto: 1000, tipo: "personal", contraparteUid: undefined, contraparteNombre: undefined }),
  compra({ monto: 2000, porcentajePropio: 50 }),
  compra({ monto: 3000, tipo: "reintegro", contraparteUid: undefined, contraparteNombre: "Tercero" }),
];

test("D-U1 — buckets separados: personal / compartida / reintegro", () => {
  const d = desgloseCiclo({
    compras: COMPRAS,
    apertura: [],
    cicloKey: "2026-12",
    diaCierre: 18,
    diaVencimiento: 30,
  });

  assert.equal(d.personales.UYU, 1000);
  assert.equal(d.compartidas.UYU, 2000);
  assert.equal(d.reintegros.UYU, 3000);
  assert.equal(d.total.UYU, 6000);
});

test("D-U2 — resumen con banco: invariante personales + reintegros + compartidas + cargos = total", () => {
  const r = resumenCiclo({
    compras: COMPRAS,
    apertura: [],
    cicloKey: "2026-12",
    diaCierre: 18,
    diaVencimiento: 30,
    banco: {
      UYU: {
        total: 5683,
        cargos: [
          { id: "c1", detalle: "Con OCA pagás menos", monto: -352 },
          { id: "c2", detalle: "Seguro de vida sobre saldo", monto: 35 },
        ],
      },
    },
  });

  assert.equal(r.personales.UYU, 1000);
  assert.equal(r.reintegros.UYU, 3000);
  assert.equal(r.compartidas.UYU, 2000);
  assert.equal(r.cargos.UYU, -317);
  assert.equal(r.total.UYU, 5683);
  assert.equal(
    r.personales.UYU + r.reintegros.UYU + r.compartidas.UYU + r.cargos.UYU,
    r.total.UYU,
  );
});

// ── S-U: edición re-sincroniza la parte ajena ─────────────────────────────

test("S-U1 — editar monto o % recalcula el monto de la obligación", () => {
  assert.equal(
    montoObligacionDeCompra({ monto: 12000, porcentajePropio: 50, tipo: "compartido" }),
    6000,
  );
  assert.equal(
    montoObligacionDeCompra({ monto: 12000, porcentajePropio: 40, tipo: "compartido" }),
    7200,
  );
});

// ── M-U: espejo de la compañera ───────────────────────────────────────────

test("M-U1 — la compañera ve por_devolver sin caja al nacer", () => {
  const o = {
    id: "r1",
    registradoPor: A,
    ...obligacionDeCompra({
      uid: A,
      uidNombre: "Alice",
      compra: {
        id: "c1",
        ...validarCompra(compra({ monto: 10000, porcentajePropio: 50 })),
        fecha: FECHA,
      },
      contraparteNombre: "Bea",
      groupId: "g1",
    }),
    devuelto: 0,
  };

  assert.equal(sentidoDelViewer(o, B), "por_devolver");
  assert.equal(saldoDe(o), 5000);
  // La obligación de tarjeta no muestra chip Dinero/Ítem (deriva de la
  // obligación, no del viewer).
  assert.equal(tipoDineroDe(o), null);

  const start = new Date(2026, 11, 1);
  const nextStart = new Date(2027, 0, 1);
  assert.equal(
    entradasDelMes({ obligaciones: [o], entregas: [], uid: B, start, nextStart }),
    0,
  );
  assert.equal(
    salidasDelMes({ obligaciones: [o], entregas: [], uid: B, start, nextStart }),
    0,
  );
});
