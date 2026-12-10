// gastos-fijos/helpers/retiros.js
// 6.4 — visibilidad de los gastos fijos retirados. PURO (sin SDK ni alias).
//
// Plan: PROPUESTA-ETAPA-6.md §15.5. `oca` se retira desde 2026-12: deja de
// ofrecerse y de listarse desde ese período, pero el ítem del catálogo y sus
// entries históricas se conservan (los totales se leen de las entries).
//
// Comparación lexicográfica de "YYYY-MM": mismo criterio que `periodoMayorA`
// (useFixedExpenses.js:23). Sin `retiradoDesde`, el ítem nunca está retirado.

export function estaRetirado(item, periodo) {
  const desde = item?.retiradoDesde;

  if (typeof desde !== "string" || !desde) return false;
  if (typeof periodo !== "string" || !periodo) return false;

  return periodo >= desde;
}
