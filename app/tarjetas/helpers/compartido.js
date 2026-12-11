// tarjetas/helpers/compartido.js
// 6.5 — Compra de tarjeta COMPARTIDA con otro miembro del grupo (PURO).
//
// Plan: PROPUESTA-ETAPA-6.md §16. La tarjeta cobra el TOTAL (100 %) y la
// PARTE AJENA nace como obligación a cobrar en `reintegros`:
//
//   parteAjena = Math.round(monto * (100 - porcentajePropio) / 100)
//   partePropia = monto - parteAjena            (absorbe el resto)
//
// Sin centavos y sin porcentajes decimales: `porcentajePropio` es un entero
// 1..99 y ambas partes deben ser > 0. Este módulo NO lanza TarjetasError para
// no acoplarse a persistencia.js (que lo importa): devuelve null/0 cuando la
// forma no sirve y el validador decide el error.

/** Porcentaje propio como entero (sin validar rango). */
export function porcentajePropioDe(compra) {
  return Math.trunc(Number(compra?.porcentajePropio));
}

/** Parte de la otra persona (entero, redondeo único). 0 si la compra no sirve. */
export function parteAjenaDeCompra(compra) {
  const monto = Number(compra?.monto);
  const pct = porcentajePropioDe(compra);

  if (!Number.isInteger(monto) || monto <= 0) return 0;
  if (!Number.isInteger(pct)) return 0;

  return Math.round((monto * (100 - pct)) / 100);
}

/** Tu parte (el resto exacto del total). */
export function partePropiaDeCompra(compra) {
  const monto = Number(compra?.monto);
  return monto - parteAjenaDeCompra(compra);
}

/**
 * Monto de la obligación que nace de la compra:
 *   · reintegro  → el TOTAL (6.3)
 *   · compartido → la PARTE AJENA
 *   · personal   → null (no genera obligación)
 */
export function montoObligacionDeCompra(compra) {
  if (compra?.tipo === "reintegro") return Number(compra.monto);
  if (compra?.tipo === "compartido") return parteAjenaDeCompra(compra);
  return null;
}

/**
 * Grupo que comparten `uid` y `contraparteUid` (el primero, determinista).
 * La UI solo ofrece miembros de los grupos del usuario; este resolver fija el
 * `groupId` de la obligación. null si no comparten ningún grupo.
 */
export function resolverGrupoCompartido(groups, uid, contraparteUid) {
  if (!uid || !contraparteUid || contraparteUid === uid) return null;

  return (
    (groups ?? []).find(
      (grupo) =>
        (grupo?.members ?? []).includes(uid) &&
        (grupo?.members ?? []).includes(contraparteUid),
    ) ?? null
  );
}
