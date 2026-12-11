// tarjetas/helpers/obligacion.js
// 6.3 — Obligación de reintegro que nace de una compra con tarjeta (PURO).
//
// Plan: PROPUESTA-ETAPA-6.md §13.3.2. La compra NO es gasto (modelo de caja):
// la obligación nace con movimientoInicial "ninguno" y tipo "tarjeta", por el
// TOTAL de la compra (una sola, sin dividir por cuota). Contraparte externa en
// v1 y vínculo bidireccional (la obligación guarda el id de la compra; la compra
// guarda el rid de la obligación, que agrega el servicio).
//
// El helper NO toca Firestore ni conoce Timestamps: valida y arma el payload de
// dominio; el servicio agrega registradoPor/devuelto/createdAt y convierte fecha.

import { aDate } from "../../gastos/helpers/dateHelpers.js";
import { montoObligacionDeCompra } from "./compartido.js";
import { TarjetasError } from "./persistencia.js";

export const CONCEPTO_POR_DEFECTO = "Compra con tarjeta";
export const CONCEPTO_COMPARTIDO = "Compra compartida";
export const MOTIVO_ELIMINACION = "Se eliminó la compra con tarjeta";

function requerirTexto(valor, campo) {
  if (typeof valor !== "string" || !valor.trim()) {
    throw new TarjetasError(
      "REINTEGRO_INVALIDO",
      `El reintegro de la compra requiere ${campo}.`,
    );
  }
  return valor.trim();
}

// Payload de dominio (sin createdAt ni serverTimestamp).
export function obligacionDeCompra({
  uid,
  uidNombre,
  compra,
  contraparteNombre,
  groupId = null,
} = {}) {
  if (!compra || typeof compra !== "object") {
    throw new TarjetasError("REINTEGRO_INVALIDO", "Compra inválida.");
  }
  if (!uid || typeof uid !== "string") {
    throw new TarjetasError("REINTEGRO_INVALIDO", "Falta el usuario.");
  }

  const esCompartida = compra.tipo === "compartido";
  if (!esCompartida && compra.tipo !== "reintegro") {
    throw new TarjetasError(
      "REINTEGRO_INVALIDO",
      "Solo una compra de tipo reintegro o compartido genera obligación.",
    );
  }
  if (compra.moneda !== "UYU") {
    throw new TarjetasError(
      "REINTEGRO_EN_USD",
      "El reintegro de una compra en dólares no está disponible en v1.",
    );
  }

  // 6.5: reintegro = TOTAL (6.3); compartido = PARTE AJENA.
  const monto = montoObligacionDeCompra(compra);
  if (!Number.isInteger(monto) || monto <= 0) {
    throw new TarjetasError(
      "REINTEGRO_INVALIDO",
      "El monto de la obligación debe ser un entero mayor a 0.",
    );
  }

  const cuotasTotal =
    compra.cuotasTotal === undefined ? 1 : Number(compra.cuotasTotal);
  if (!Number.isInteger(cuotasTotal) || cuotasTotal < 1) {
    throw new TarjetasError(
      "REINTEGRO_INVALIDO",
      "Las cuotas deben ser un entero mayor o igual a 1.",
    );
  }
  if (typeof compra.id !== "string" || !compra.id) {
    throw new TarjetasError(
      "REINTEGRO_INVALIDO",
      "La compra necesita un id para vincular la obligación.",
    );
  }
  const fecha = aDate(compra.fecha);
  if (!fecha) {
    throw new TarjetasError("REINTEGRO_INVALIDO", "Fecha de la compra inválida.");
  }

  const nombre = requerirTexto(uidNombre, "el nombre del registrador");
  const contraparte = requerirTexto(
    contraparteNombre ?? compra.contraparteNombre,
    "el nombre de quien te debe",
  );
  const detalle =
    typeof compra.detalle === "string" ? compra.detalle.trim() : "";

  // 6.5 — miembro del grupo: contraparte con UID distinto del registrador.
  let contraparteUid = null;
  let participantes = [uid];
  let grupo = null;

  if (esCompartida) {
    contraparteUid =
      typeof compra.contraparteUid === "string"
        ? compra.contraparteUid.trim()
        : "";
    if (!contraparteUid || contraparteUid === uid) {
      throw new TarjetasError(
        "REINTEGRO_INVALIDO",
        "La compra compartida requiere otro miembro del grupo.",
      );
    }
    const grupoId = typeof groupId === "string" ? groupId.trim() : "";
    if (!grupoId) {
      throw new TarjetasError(
        "REINTEGRO_INVALIDO",
        "La compra compartida requiere el grupo de los dos.",
      );
    }

    participantes = [uid, contraparteUid];
    grupo = grupoId;
  }

  const payload = {
    sentido: "por_cobrar",
    monto,
    movimientoInicial: "ninguno",
    movimientoInicialTipo: "tarjeta",
    gastoVinculadoId: compra.id, // compraId
    contraparteUid,
    contraparteNombre: contraparte,
    participantes,
    groupId: grupo,
    concepto:
      detalle || (esCompartida ? CONCEPTO_COMPARTIDO : CONCEPTO_POR_DEFECTO),
    detalle: null,
    fecha,
    registradoPorNombre: nombre,
  };

  if (esCompartida) payload.origenDetalle = "compartido";

  return payload;
}
