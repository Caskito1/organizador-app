// tests/unit/tarjetaBanco.test.mjs
// 6.4 — matcheo contra el banco (sin emulador). Protege
// PROPUESTA-ETAPA-6.md §15.6: cargos con signo, neto con cargos, tolerancia
// de centavos y diferencia contra la factura.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CARGOS_DEFAULT,
  aPagarConCargos,
  cargosNetos,
  matcheoCiclo,
  validarBanco,
} from "../../app/tarjetas/helpers/banco.js";
import { TarjetasError } from "../../app/tarjetas/helpers/persistencia.js";

function lanza(fn, codigo) {
  assert.throws(
    fn,
    (error) => error instanceof TarjetasError && error.codigo === codigo,
  );
}

const BANCO_DICIEMBRE = {
  UYU: {
    total: 4239,
    cargos: [
      { detalle: "Con OCA pagás menos", monto: -352, recurrente: false },
      { detalle: "Seguro de vida sobre saldo", monto: 35, recurrente: true },
    ],
  },
  USD: { total: 16, cargos: [] },
};

test("validarBanco: normaliza ambas monedas y agrega id a los cargos", () => {
  const banco = validarBanco(BANCO_DICIEMBRE);

  assert.equal(banco.UYU.total, 4239);
  assert.equal(banco.UYU.cargos.length, 2);
  assert.ok(banco.UYU.cargos[0].id);
  assert.equal(banco.UYU.cargos[0].monto, -352);
  assert.equal(banco.USD.total, 16);
  assert.deepEqual(banco.USD.cargos, []);
});

test("validarBanco: total null y moneda ausente", () => {
  const banco = validarBanco({ UYU: { cargos: [] } });

  assert.equal(banco.UYU.total, null);
  assert.deepEqual(banco.USD, { total: null, cargos: [] });
});

test("validarBanco: rechaza formas inválidas", () => {
  lanza(() => validarBanco(null), "BANCO_INVALIDO");
  lanza(() => validarBanco({ UYU: { total: -1 } }), "BANCO_INVALIDO");
  lanza(() => validarBanco({ UYU: { total: 1.5 } }), "BANCO_INVALIDO");
  lanza(
    () => validarBanco({ UYU: { cargos: [{ detalle: "x", monto: 0 }] } }),
    "BANCO_INVALIDO",
  );
  lanza(
    () => validarBanco({ UYU: { cargos: [{ detalle: "", monto: 5 }] } }),
    "BANCO_INVALIDO",
  );
  lanza(
    () =>
      validarBanco({
        UYU: {
          cargos: Array.from({ length: 11 }, (_, i) => ({
            detalle: `c${i}`,
            monto: 1,
          })),
        },
      }),
    "BANCO_INVALIDO",
  );
});

test("cargosNetos: suma con signo y tolera docs sin cargos", () => {
  assert.equal(cargosNetos(BANCO_DICIEMBRE, "UYU"), -317);
  assert.equal(cargosNetos(BANCO_DICIEMBRE, "USD"), 0);
  assert.equal(cargosNetos(undefined, "UYU"), 0);
});

test("aPagarConCargos: 4.556 − 352 + 35 = 4.239; sin banco = bruto", () => {
  const total = { UYU: 4556, USD: 16 };

  assert.deepEqual(aPagarConCargos({ total, banco: BANCO_DICIEMBRE }), {
    UYU: 4239,
    USD: 16,
  });
  assert.deepEqual(aPagarConCargos({ total }), { UYU: 4556, USD: 16 });
  // Nunca negativo: un crédito mayor que las compras da 0.
  assert.equal(
    aPagarConCargos({
      total: { UYU: 100, USD: 0 },
      banco: { UYU: { cargos: [{ detalle: "c", monto: -500 }] } },
    }).UYU,
    0,
  );
});

test("matcheoCiclo: factura 4.239 cierra con diferencia 0 (bruto 4.556)", () => {
  const resumen = { bruto: { UYU: 4556, USD: 16 } };
  const r = matcheoCiclo({ resumen, banco: BANCO_DICIEMBRE });

  assert.equal(r.UYU.factura, 4239);
  assert.equal(r.UYU.esperado, 4239);
  assert.equal(r.UYU.diferencia, 0);
  assert.equal(r.USD.diferencia, 0);
});

test("matcheoCiclo: factura 4.204 (abierto sin seguro) da −35", () => {
  const banco = {
    UYU: { total: 4204, cargos: [{ detalle: "Con OCA", monto: -352 }] },
    USD: { total: 16, cargos: [] },
  };
  const r = matcheoCiclo({ resumen: { bruto: { UYU: 4556, USD: 16 } }, banco });

  assert.equal(r.UYU.esperado, 4204);
  assert.equal(r.UYU.diferencia, 0);
  assert.equal(r.USD.diferencia, 0);
});

test("matcheoCiclo: sin factura la diferencia es null", () => {
  const r = matcheoCiclo({
    resumen: { bruto: { UYU: 4556, USD: 0 } },
    banco: { UYU: { total: null, cargos: [] } },
  });

  assert.equal(r.UYU.factura, null);
  assert.equal(r.UYU.diferencia, null);
  assert.equal(r.UYU.esperado, 4556);
});

test("CARGOS_DEFAULT: seguro activo 35 y comisión 0, por moneda", () => {
  const seguro = CARGOS_DEFAULT.find((c) => c.detalle.includes("Seguro"));
  const comision = CARGOS_DEFAULT.find((c) => c.detalle.includes("Comisión"));

  assert.deepEqual(
    { moneda: seguro.moneda, monto: seguro.monto, recurrente: seguro.recurrente },
    { moneda: "UYU", monto: 35, recurrente: true },
  );
  assert.deepEqual(
    {
      moneda: comision.moneda,
      monto: comision.monto,
      recurrente: comision.recurrente,
    },
    { moneda: "USD", monto: 0, recurrente: true },
  );
});
