// tests/unit/gastosFijosRetiros.test.mjs
// 6.4 — retiro de gastos fijos desde un período (sin emulador). Protege
// PROPUESTA-ETAPA-6.md §15.5: oca visible hasta 2026-11 y oculto desde 2026-12.

import { test } from "node:test";
import assert from "node:assert/strict";

import { estaRetirado } from "../../app/gastos-fijos/helpers/retiros.js";
import { GASTOS_FIJOS_PERSONALES_CATALOGO } from "../../lib/fixedExpensesTaxonomia.js";

const OCA = GASTOS_FIJOS_PERSONALES_CATALOGO.find((item) => item.id === "oca");

test("estaRetirado: oca se oculta desde 2026-12 (inclusive)", () => {
  assert.equal(estaRetirado(OCA, "2026-11"), false);
  assert.equal(estaRetirado(OCA, "2026-12"), true);
  assert.equal(estaRetirado(OCA, "2027-01"), true);
  assert.equal(estaRetirado(OCA, "2025-12"), false);
});

test("estaRetirado: sin retiradoDesde el ítem nunca se retira", () => {
  assert.equal(estaRetirado({ id: "luz" }, "2030-01"), false);
  assert.equal(estaRetirado({ id: "luz", retiradoDesde: null }, "2030-01"), false);
});

test("estaRetirado: período vacío no rompe", () => {
  assert.equal(estaRetirado(OCA, ""), false);
  assert.equal(estaRetirado(OCA, null), false);
  assert.equal(estaRetirado(null, "2026-12"), false);
});

test("catálogo: oca se conserva (no se borra) y el resto sigue disponible", () => {
  assert.ok(OCA, "oca debe seguir en el catálogo");
  assert.equal(OCA.retiradoDesde, "2026-12");
  assert.equal(
    GASTOS_FIJOS_PERSONALES_CATALOGO.some((item) => item.id === "celular"),
    true,
  );
});
