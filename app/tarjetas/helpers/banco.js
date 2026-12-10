// tarjetas/helpers/banco.js
// 6.4 — matcheo contra el banco (PURO, sin SDK). Plan: PROPUESTA-ETAPA-6.md
// §15.6.
//
// `tarjeta.banco[ciclo]` guarda lo que dice la factura del banco, por moneda:
//   { UYU: { total, cargos: [{ id, detalle, monto, recurrente }] }, USD: {…} }
//
// · `total` = factura del banco (entero o null).
// · `cargos[].monto` = entero con signo (positivo = cargo, negativo = crédito).
// · Los cargos NO son compras y NO se mezclan con `resumen`; sí ajustan lo que
//   se muestra/paga del ciclo (D-6.4-6) y alimentan la diferencia del matcheo.

import { TarjetasError, nuevoId } from "./persistencia.js";

export const MONEDAS = ["UYU", "USD"];

// Defaults de UI (no constantes de cálculo): se precargan en «Cerrar factura»
// y el usuario los edita/elimina. El seguro queda activo en 2026-12.
export const CARGOS_DEFAULT = [
  {
    detalle: "Seguro de vida sobre saldo",
    moneda: "UYU",
    monto: 35,
    recurrente: true,
  },
  {
    detalle: "Comisión utilización exterior",
    moneda: "USD",
    monto: 0,
    recurrente: true,
  },
];

function esObjeto(valor) {
  return !!valor && typeof valor === "object" && !Array.isArray(valor);
}

function bancoInvalido(mensaje) {
  return new TarjetasError("BANCO_INVALIDO", mensaje);
}

function validarCargo(cargo) {
  if (!esObjeto(cargo)) throw bancoInvalido("Cargo del banco inválido.");

  const detalle =
    typeof cargo.detalle === "string" ? cargo.detalle.trim() : "";
  if (!detalle) {
    throw bancoInvalido("El detalle del cargo es obligatorio.");
  }

  const monto = Number(cargo.monto);
  if (!Number.isInteger(monto) || monto === 0) {
    throw bancoInvalido("El monto del cargo debe ser un entero distinto de 0.");
  }

  return {
    id: typeof cargo.id === "string" && cargo.id ? cargo.id : nuevoId(),
    detalle,
    monto,
    recurrente: cargo.recurrente === true,
  };
}

// Valida y normaliza el `banco` de UN ciclo. Siempre devuelve ambas monedas.
export function validarBanco(banco) {
  if (!esObjeto(banco)) throw bancoInvalido("Banco inválido.");

  const salida = {};

  for (const moneda of MONEDAS) {
    const entrada = banco[moneda];

    if (entrada === undefined || entrada === null) {
      salida[moneda] = { total: null, cargos: [] };
      continue;
    }

    if (!esObjeto(entrada)) {
      throw bancoInvalido(`Banco ${moneda} inválido.`);
    }

    const total =
      entrada.total === undefined || entrada.total === null
        ? null
        : Number(entrada.total);

    if (total !== null && (!Number.isInteger(total) || total < 0)) {
      throw bancoInvalido(`Total ${moneda} debe ser un entero >= 0 o null.`);
    }

    const cargos = entrada.cargos ?? [];
    if (!Array.isArray(cargos) || cargos.length > 10) {
      throw bancoInvalido(`Cargos ${moneda} deben ser una lista de hasta 10.`);
    }

    salida[moneda] = { total, cargos: cargos.map(validarCargo) };
  }

  return salida;
}

// Σ de cargos de una moneda (tolerante a docs viejos/incompletos).
export function cargosNetos(banco, moneda) {
  const cargos = banco?.[moneda]?.cargos;

  if (!Array.isArray(cargos)) return 0;

  return cargos.reduce((acc, cargo) => acc + Number(cargo?.monto ?? 0), 0);
}

// Lo que efectivamente se paga del ciclo: compras + cargos, nunca negativo.
export function aPagarConCargos({ total, banco } = {}) {
  const salida = {};

  for (const moneda of MONEDAS) {
    const bruto = Number(total?.[moneda] ?? 0);
    salida[moneda] = Math.max(0, bruto + cargosNetos(banco, moneda));
  }

  return salida;
}

// Contraste por moneda: factura del banco vs compras + cargos.
export function matcheoCiclo({ resumen, banco } = {}) {
  const salida = {};

  for (const moneda of MONEDAS) {
    const cargos = cargosNetos(banco, moneda);
    const bruto = Number(resumen?.bruto?.[moneda] ?? 0);
    const esperado = bruto + cargos;
    const factura =
      banco?.[moneda]?.total === undefined || banco?.[moneda]?.total === null
        ? null
        : Number(banco[moneda].total);

    salida[moneda] = {
      factura,
      bruto,
      cargos,
      esperado,
      diferencia: factura === null ? null : factura - esperado,
    };
  }

  return salida;
}
