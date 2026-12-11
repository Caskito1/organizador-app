// tarjetas/components/CompraModal.jsx
// Alta/edición de una compra (6.2 §12.6 + 6.3 §13.3.8). El tipo «Reintegro»
// crea una obligación por el total en /reintegros (contraparte externa, nombre
// obligatorio en el alta). En una compra vinculada, tipo y moneda son fijos.

"use client";

import { useState } from "react";

import { MODAL_SHEET_CLASSES } from "@/app/components/ui/modalSheet";
import { fechaLocal, hoyISO, isoDeFecha } from "@/app/gastos/helpers/dateHelpers";

import { fechaEnCiclo } from "../helpers/ciclo";
import { parteAjenaDeCompra } from "../helpers/compartido";
import { nuevoId } from "../helpers/persistencia";
import useMiembrosCompartida from "../hooks/useMiembrosCompartida";

function soloDigitos(valor) {
  return valor.replace(/[^\d]/g, "");
}

export default function CompraModal({
  inicial,
  contraparteInicial,
  montoBloqueado = false,
  motivoMontoBloqueado = null,
  cicloKey,
  diaCierre,
  diaVencimiento,
  rangoLabel,
  onGuardar,
  onClose,
  guardando,
}) {
  const [fechaISO, setFechaISO] = useState(() =>
    inicial ? isoDeFecha(inicial.fecha) : hoyISO(),
  );
  const [detalle, setDetalle] = useState(inicial?.detalle ?? "");
  const [monto, setMonto] = useState(inicial?.monto ? String(inicial.monto) : "");
  const [moneda, setMoneda] = useState(inicial?.moneda ?? "UYU");
  const [cuotas, setCuotas] = useState(
    inicial?.cuotasTotal ? String(inicial.cuotasTotal) : "1",
  );
  const [tipo, setTipo] = useState(inicial?.tipo ?? "personal");
  const [nombreTercero, setNombreTercero] = useState(
    inicial?.contraparteNombre ?? contraparteInicial ?? "",
  );
  // 6.5 — compra compartida: % propio y miembro del grupo (UID).
  const [porcentaje, setPorcentaje] = useState(() =>
    inicial?.porcentajePropio != null ? String(inicial.porcentajePropio) : "50",
  );
  const [contraparteUid, setContraparteUid] = useState(
    inicial?.contraparteUid ?? "",
  );
  const { miembros, loadingGroups, grupoDe } = useMiembrosCompartida();
  const [error, setError] = useState(null);

  const esEdicion = !!inicial;
  const esCompartida = tipo === "compartido";
  const miembroElegido =
    miembros.find((miembro) => miembro.uid === contraparteUid) ?? null;

  function elegirTipo(nuevo) {
    setTipo(nuevo);
    if (nuevo === "compartido" && !contraparteUid && miembros.length > 0) {
      setContraparteUid(miembros[0].uid);
    }
  }

  // Ids estables del alta: un reintento tras un timeout reusa los MISMOS ids y
  // el servicio no duplica compra ni obligación (patrón `rid` fijo de 4.2).
  const [ids] = useState(() => ({ compraId: nuevoId(), rid: nuevoId() }));

  function cambiarMoneda(m) {
    setMoneda(m);
    if (m === "USD" && tipo !== "personal") setTipo("personal");
  }

  async function guardar() {
    setError(null);

    const montoNum = Number(monto || 0);
    const cuotasNum = Number(cuotas || 0);

    if (!fechaISO) return setError("Elegí una fecha.");
    if (!Number.isInteger(montoNum) || montoNum <= 0) {
      return setError("El monto debe ser un entero mayor a 0 (sin centavos).");
    }
    if (!Number.isInteger(cuotasNum) || cuotasNum < 1) {
      return setError("Las cuotas deben ser un entero mayor o igual a 1.");
    }
    if (tipo === "reintegro" && moneda !== "UYU") {
      return setError("El reintegro de una compra en dólares no está disponible en v1.");
    }
    if (tipo === "reintegro" && !nombreTercero.trim()) {
      return setError("Indicá quién te debe para crear el reintegro.");
    }

    // 6.5 — validación de la compra compartida (v1: UYU, 2 personas).
    let porcentajeNum = null;
    let nombreCompartida = null;

    if (esCompartida) {
      if (moneda !== "UYU") {
        return setError("La compra compartida solo está disponible en pesos (v1).");
      }

      porcentajeNum = Number(porcentaje);
      if (
        !Number.isInteger(porcentajeNum) ||
        porcentajeNum < 1 ||
        porcentajeNum > 99
      ) {
        return setError("El porcentaje propio debe ser un entero entre 1 y 99.");
      }

      nombreCompartida = esEdicion
        ? inicial?.contraparteNombre ?? null
        : miembroElegido?.nombre ?? null;

      if (!contraparteUid || !nombreCompartida) {
        return setError("Elegí la persona con la que compartís la compra.");
      }

      const parteAjena = parteAjenaDeCompra({
        monto: montoNum,
        porcentajePropio: porcentajeNum,
      });
      if (parteAjena <= 0 || montoNum - parteAjena <= 0) {
        return setError("El porcentaje no deja una parte para cada uno.");
      }

      if (!esEdicion && !grupoDe(contraparteUid)) {
        return setError("No se encontró un grupo compartido con esa persona.");
      }
    }

    const fecha = fechaLocal(fechaISO);
    if (!fechaEnCiclo(fecha, cicloKey, diaCierre, diaVencimiento)) {
      return setError(
        `La fecha debe caer dentro del ciclo${rangoLabel ? ` (${rangoLabel})` : ""}.`,
      );
    }

    try {
      await onGuardar(
        {
          fecha,
          detalle: detalle.trim(),
          monto: montoNum,
          moneda,
          cuotasTotal: cuotasNum,
          tipo,
          ...(tipo === "reintegro"
            ? { contraparteNombre: nombreTercero.trim() }
            : {}),
          ...(esCompartida
            ? {
                porcentajePropio: porcentajeNum,
                contraparteUid,
                contraparteNombre: nombreCompartida,
                // Transitorio: el servicio lo usa para el groupId de la
                // obligación; validarCompra no lo persiste en la compra.
                ...(esEdicion ? {} : { groupId: grupoDe(contraparteUid)?.id }),
              }
            : {}),
        },
        ids,
      );
      onClose();
    } catch (e) {
      setError(e?.message ?? "No se pudo guardar la compra.");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[4px]"
      onClick={onClose}
    >
      <div className={MODAL_SHEET_CLASSES} onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-1 font-sora text-[17px] font-bold text-text">
          {inicial ? "Editar compra" : "Cargar compra"}
        </h2>
        <p className="mb-4 text-[12px] text-text-muted">
          {tipo === "reintegro"
            ? "El reintegro no afecta el resultado: crea una deuda por el total que se cobra desde /reintegros."
            : "La compra no afecta el resultado: vive en el detalle de la tarjeta. Las cuotas se pagan con el resumen de cada ciclo."}
        </p>

        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
              Fecha
            </span>
            <input
              type="date"
              value={fechaISO}
              onChange={(e) => setFechaISO(e.target.value)}
              className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 text-[14px] text-text outline-none focus:border-accent2"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
              Detalle
            </span>
            <input
              type="text"
              value={detalle}
              onChange={(e) => setDetalle(e.target.value)}
              placeholder="Heladera, pasajes…"
              maxLength={80}
              className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 text-[14px] text-text outline-none focus:border-accent2"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                Monto
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={monto}
                onChange={(e) => setMonto(soloDigitos(e.target.value))}
                placeholder="0"
                disabled={montoBloqueado}
                className={`w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 font-sora text-[18px] font-bold text-text outline-none focus:border-accent2 ${
                  montoBloqueado ? "cursor-not-allowed opacity-60" : ""
                }`}
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                Cuotas
              </span>
              <input
                type="text"
                inputMode="numeric"
                value={cuotas}
                onChange={(e) => setCuotas(soloDigitos(e.target.value))}
                placeholder="1"
                className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 font-sora text-[18px] font-bold text-text outline-none focus:border-accent2"
              />
            </label>
          </div>

          {montoBloqueado && (
            <p className="text-[10px] leading-[1.4] text-negative">
              {motivoMontoBloqueado ?? "No se puede cambiar el monto."}
            </p>
          )}

          <div className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
              Moneda
            </span>
            <div className="flex gap-2">
              {["UYU", "USD"].map((m) => (
                <button
                  key={m}
                  type="button"
                  disabled={esEdicion}
                  onClick={() => cambiarMoneda(m)}
                  className={`flex-1 rounded-[12px] border py-[10px] text-[13px] font-semibold transition-all ${
                    moneda === m
                      ? "border-accent2 bg-accent/20 text-text"
                      : "border-border bg-white/4 text-text-muted"
                  } ${esEdicion ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
                >
                  {m === "USD" ? "US$ (USD)" : "$ (UYU)"}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
              Tipo
            </span>
            <div className="flex gap-2">
              {["personal", "reintegro", "compartido"].map((t) => {
                const activo = tipo === t;
                const bloqueadoPorMoneda =
                  t !== "personal" && moneda === "USD";
                const fijo = !!inicial;
                const etiqueta =
                  t === "reintegro"
                    ? "Reintegro"
                    : t === "compartido"
                      ? "Compartido"
                      : "Personal";

                if (fijo || bloqueadoPorMoneda) {
                  return (
                    <span
                      key={t}
                      title={
                        bloqueadoPorMoneda
                          ? "Solo en pesos (v1)"
                          : t === "reintegro"
                            ? "Crea una obligación por el total"
                            : t === "compartido"
                              ? "Reparte el costo con un miembro del grupo"
                              : undefined
                      }
                      className={`flex-1 rounded-[12px] border py-[10px] text-center text-[13px] font-semibold ${
                        activo
                          ? "border-accent2 bg-accent/20 text-text"
                          : "border-border bg-white/3 text-text-muted/50"
                      }`}
                    >
                      {etiqueta}
                    </span>
                  );
                }

                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => elegirTipo(t)}
                    className={`flex-1 cursor-pointer rounded-[12px] border py-[10px] text-[13px] font-semibold transition-all ${
                      activo
                        ? "border-accent2 bg-accent/20 text-text"
                        : "border-border bg-white/4 text-text-muted"
                    }`}
                  >
                    {etiqueta}
                  </button>
                );
              })}
            </div>
            {moneda === "USD" && (
              <p className="text-[10px] leading-[1.4] text-text-muted">
                El reintegro y la compra compartida solo están disponibles en
                pesos (v1).
              </p>
            )}
            {esCompartida && !esEdicion && !loadingGroups && miembros.length === 0 && (
              <p className="text-[10px] leading-[1.4] text-negative">
                Necesitás un grupo con otra persona para compartir una compra.
              </p>
            )}
            {esEdicion && (
              <p className="text-[10px] leading-[1.4] text-text-muted">
                Definido en el alta. Para cambiarlo, eliminá la compra y recreala.
              </p>
            )}
          </div>

          {esCompartida && (
            <div className="rounded-[12px] border border-border bg-white/3 px-3 py-3">
              <div className="grid grid-cols-[92px_1fr] items-end gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                    % propio
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={porcentaje}
                    onChange={(e) =>
                      setPorcentaje(e.target.value.replace(/\D/g, "").slice(0, 2))
                    }
                    placeholder="50"
                    disabled={montoBloqueado}
                    className={`w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 font-sora text-[16px] font-bold text-text outline-none focus:border-accent2 ${
                      montoBloqueado ? "cursor-not-allowed opacity-60" : ""
                    }`}
                  />
                </label>

                <div className="flex flex-col gap-1">
                  <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                    Persona
                  </span>
                  {esEdicion ? (
                    <p className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 text-[14px] text-text">
                      {inicial?.contraparteNombre || "Miembro del grupo"}
                    </p>
                  ) : (
                    <select
                      value={contraparteUid}
                      onChange={(e) => setContraparteUid(e.target.value)}
                      className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 text-[14px] text-text outline-none focus:border-accent2"
                    >
                      <option value="">Elegí a la persona…</option>
                      {miembros.map((miembro) => (
                        <option key={miembro.uid} value={miembro.uid}>
                          {miembro.nombre ?? miembro.uid.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <p className="mt-2 text-[10px] leading-[1.4] text-text-muted">
                La tarjeta muestra el total (100 %). La parte de la otra persona
                se cobra desde /reintegros.
              </p>
            </div>
          )}

          {tipo === "reintegro" && (
            <label className="flex flex-col gap-1">
              <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                ¿Quién te debe?
              </span>
              <input
                type="text"
                value={nombreTercero}
                onChange={(e) => setNombreTercero(e.target.value)}
                placeholder="Nombre del tercero"
                maxLength={80}
                className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 text-[14px] text-text outline-none focus:border-accent2"
              />
            </label>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-[10px] bg-negative/10 px-[14px] py-[10px] text-[13px] text-negative">
            {error}
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="w-[38%] cursor-pointer rounded-[16px] border border-border py-[12px] text-[14px] font-semibold text-text-muted"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={guardar}
            disabled={guardando}
            className={`flex-1 rounded-[16px] py-[12px] text-[14px] font-bold text-white transition-all ${
              guardando
                ? "cursor-default bg-accent/30"
                : "cursor-pointer bg-gradient-to-br from-[#9d7bff] to-[#5b35d5] shadow-[0_8px_28px_rgba(138,100,255,0.38)] hover:scale-[1.01]"
            }`}
          >
            {guardando ? "Guardando…" : inicial ? "Guardar cambios" : "Cargar compra"}
          </button>
        </div>
      </div>
    </div>
  );
}
