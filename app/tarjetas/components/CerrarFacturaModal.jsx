// tarjetas/components/CerrarFacturaModal.jsx
// Consolidar la factura (6.2, §12.8; 6.4, §15.6). El total del banco y los
// cargos/ajustes se ingresan acá y se persisten en `tarjeta.banco[ciclo]`
// (una sola transacción con el estado `por_pagar`). No agrega una línea
// persistente «según el banco» a la pantalla.

"use client";

import { useState } from "react";

import { MODAL_SHEET_CLASSES } from "@/app/components/ui/modalSheet";
import { formatearMonto, formatearUSD } from "@/app/balances/helpers/formato";

import { CARGOS_DEFAULT } from "../helpers/banco";
import { nuevoId } from "../helpers/persistencia";

function soloDigitos(valor) {
  return valor.replace(/[^\d]/g, "");
}

function montoTexto(valor) {
  return valor.replace(/[^\d-]/g, "").replace(/(?!^)-/g, "");
}

function signo(n) {
  if (n === null || n === undefined) return "";
  return n > 0 ? `+${formatearMonto(n)}` : formatearMonto(n);
}

function cargosIniciales(banco, moneda) {
  const guardados = banco?.[moneda]?.cargos;

  if (Array.isArray(guardados)) {
    return guardados.map((cargo) => ({
      id: cargo.id ?? nuevoId(),
      detalle: cargo.detalle ?? "",
      monto: String(cargo.monto ?? 0),
    }));
  }

  return CARGOS_DEFAULT.filter((cargo) => cargo.moneda === moneda).map(
    (cargo) => ({
      id: nuevoId(),
      detalle: cargo.detalle,
      monto: String(cargo.monto),
    }),
  );
}

function neto(lista) {
  return lista.reduce((acc, cargo) => acc + (Number(cargo.monto) || 0), 0);
}

function CargosMoneda({ moneda, cargos, onCambiar, onAgregar, onQuitar }) {
  const formatear = moneda === "USD" ? formatearUSD : formatearMonto;

  return (
    <div className="rounded-[12px] border border-border bg-white/3 px-3 py-2">
      <div className="flex items-center justify-between">
        <p className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
          Cargos del banco ({moneda})
        </p>
        <button
          type="button"
          onClick={onAgregar}
          className="cursor-pointer rounded-[8px] border border-border2 px-2 py-[2px] text-[11px] font-semibold text-text-muted transition-all hover:bg-white/5"
        >
          + Agregar
        </button>
      </div>

      {cargos.length === 0 && (
        <p className="mt-1 text-[11px] text-text-muted">Sin cargos.</p>
      )}

      <div className="mt-1 flex flex-col gap-1">
        {cargos.map((cargo) => (
          <div key={cargo.id} className="flex items-center gap-1">
            <input
              type="text"
              value={cargo.detalle}
              onChange={(e) => onCambiar(cargo.id, "detalle", e.target.value)}
              placeholder="Detalle"
              className="min-w-0 flex-1 rounded-[8px] border border-border bg-white/5 px-2 py-[5px] text-[12px] text-text outline-none focus:border-accent2"
            />
            <input
              type="text"
              inputMode="numeric"
              value={cargo.monto}
              onChange={(e) =>
                onCambiar(cargo.id, "monto", montoTexto(e.target.value))
              }
              className="w-[74px] rounded-[8px] border border-border bg-white/5 px-2 py-[5px] text-right font-sora text-[12px] font-semibold text-text outline-none focus:border-accent2"
            />
            <button
              type="button"
              onClick={() => onQuitar(cargo.id)}
              aria-label={`Quitar cargo de ${moneda}`}
              className="cursor-pointer px-1 text-[13px] text-text-muted transition-all hover:text-negative"
            >
              ×
            </button>
          </div>
        ))}
      </div>

      <p className="mt-1 text-right text-[10px] text-text-muted">
        Neto: {formatear(neto(cargos))}
      </p>
    </div>
  );
}

export default function CerrarFacturaModal({
  resumen,
  banco,
  onConfirmar,
  onClose,
  guardando,
}) {
  const bruto = resumen.bruto ?? resumen.total;
  const [facturaUYU, setFacturaUYU] = useState(
    banco?.UYU?.total !== null && banco?.UYU?.total !== undefined
      ? String(banco.UYU.total)
      : "",
  );
  const [facturaUSD, setFacturaUSD] = useState(
    banco?.USD?.total !== null && banco?.USD?.total !== undefined
      ? String(banco.USD.total)
      : "",
  );
  const [cargosUYU, setCargosUYU] = useState(() =>
    cargosIniciales(banco, "UYU"),
  );
  const [cargosUSD, setCargosUSD] = useState(() =>
    cargosIniciales(banco, "USD"),
  );
  const [error, setError] = useState(null);

  const esperadoUYU = bruto.UYU + neto(cargosUYU);
  const esperadoUSD = bruto.USD + neto(cargosUSD);
  const difUYU = facturaUYU ? Number(facturaUYU) - esperadoUYU : null;
  const difUSD = facturaUSD ? Number(facturaUSD) - esperadoUSD : null;

  function cambiar(moneda, id, campo, valor) {
    const setter = moneda === "USD" ? setCargosUSD : setCargosUYU;
    setter((lista) =>
      lista.map((cargo) =>
        cargo.id === id ? { ...cargo, [campo]: valor } : cargo,
      ),
    );
  }

  function agregar(moneda) {
    const setter = moneda === "USD" ? setCargosUSD : setCargosUYU;
    setter((lista) => [...lista, { id: nuevoId(), detalle: "", monto: "" }]);
  }

  function quitar(moneda, id) {
    const setter = moneda === "USD" ? setCargosUSD : setCargosUYU;
    setter((lista) => lista.filter((cargo) => cargo.id !== id));
  }

  function armarBanco() {
    const limpiar = (lista) =>
      lista
        .map((cargo) => ({
          id: cargo.id,
          detalle: cargo.detalle.trim(),
          monto: Number(cargo.monto) || 0,
          recurrente: false,
        }))
        .filter((cargo) => cargo.detalle && cargo.monto !== 0);

    return {
      UYU: {
        total: facturaUYU ? Number(facturaUYU) : null,
        cargos: limpiar(cargosUYU),
      },
      USD: {
        total: facturaUSD ? Number(facturaUSD) : null,
        cargos: limpiar(cargosUSD),
      },
    };
  }

  async function confirmar() {
    setError(null);
    try {
      await onConfirmar(armarBanco());
      onClose();
    } catch (e) {
      setError(e?.message ?? "No se pudo cerrar la factura.");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-[4px]"
      onClick={onClose}
    >
      <div
        className={`${MODAL_SHEET_CLASSES} max-h-[92vh] overflow-y-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-1 font-sora text-[17px] font-bold text-text">
          Cerrar factura
        </h2>
        <p className="mb-4 text-[12px] leading-[1.5] text-text-muted">
          Verificá contra tu factura real antes de cerrar. Después, las compras
          de este ciclo quedan bloqueadas (solo se editan en «sin verificar» y
          cuota 1/n).
        </p>

        <div className="rounded-[12px] bg-white/4 px-4 py-3">
          <p className="flex items-center justify-between text-[12px] text-text-muted">
            <span>Total según compras (UYU)</span>
            <span className="font-sora font-semibold text-text">
              {formatearMonto(bruto.UYU)}
            </span>
          </p>
          {bruto.USD > 0 && (
            <p className="mt-1 flex items-center justify-between text-[12px] text-text-muted">
              <span>Total según compras (USD)</span>
              <span className="font-sora font-semibold text-text">
                {formatearUSD(bruto.USD)}
              </span>
            </p>
          )}
        </div>

        <div className="mt-3 flex flex-col gap-3">
          <CargosMoneda
            moneda="UYU"
            cargos={cargosUYU}
            onCambiar={(id, campo, valor) => cambiar("UYU", id, campo, valor)}
            onAgregar={() => agregar("UYU")}
            onQuitar={(id) => quitar("UYU", id)}
          />

          <p className="flex items-center justify-between px-1 text-[12px] text-text-muted">
            <span>Esperado UYU (compras + cargos)</span>
            <span className="font-sora font-semibold text-text">
              {formatearMonto(esperadoUYU)}
            </span>
          </p>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
              Total de la factura (UYU) — opcional
            </span>
            <input
              type="text"
              inputMode="numeric"
              value={facturaUYU}
              onChange={(e) => setFacturaUYU(soloDigitos(e.target.value))}
              placeholder="Para contrastar"
              className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 font-sora text-[18px] font-bold text-text outline-none focus:border-accent2"
            />
            {difUYU !== null && (
              <span className="text-[10px] text-text-muted">
                Diferencia: {signo(difUYU)} · tolerancia menor a 1 peso
              </span>
            )}
          </label>

          {bruto.USD > 0 && (
            <>
              <CargosMoneda
                moneda="USD"
                cargos={cargosUSD}
                onCambiar={(id, campo, valor) =>
                  cambiar("USD", id, campo, valor)
                }
                onAgregar={() => agregar("USD")}
                onQuitar={(id) => quitar("USD", id)}
              />

              <p className="flex items-center justify-between px-1 text-[12px] text-text-muted">
                <span>Esperado USD (compras + cargos)</span>
                <span className="font-sora font-semibold text-text">
                  {formatearUSD(esperadoUSD)}
                </span>
              </p>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] uppercase tracking-[0.5px] text-text-muted">
                  Total de la factura (USD) — opcional
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={facturaUSD}
                  onChange={(e) => setFacturaUSD(soloDigitos(e.target.value))}
                  placeholder="Para contrastar"
                  className="w-full rounded-[12px] border border-border bg-white/5 px-4 py-3 font-sora text-[18px] font-bold text-text outline-none focus:border-accent2"
                />
                {difUSD !== null && (
                  <span className="text-[10px] text-text-muted">
                    Diferencia: {signo(difUSD)} · tolerancia menor a 1 USD
                  </span>
                )}
              </label>
            </>
          )}
        </div>

        <p className="mt-3 text-[10px] leading-[1.5] text-text-muted">
          Los cargos del banco (seguro, comisión del exterior, créditos) no son
          compras: se suman acá para cerrar el total y quedan guardados con la
          factura.
        </p>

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
            onClick={confirmar}
            disabled={guardando}
            className={`flex-1 rounded-[16px] py-[12px] text-[14px] font-bold text-white transition-all ${
              guardando
                ? "cursor-default bg-accent/30"
                : "cursor-pointer bg-gradient-to-br from-[#9d7bff] to-[#5b35d5] shadow-[0_8px_28px_rgba(138,100,255,0.38)] hover:scale-[1.01]"
            }`}
          >
            {guardando ? "Cerrando…" : "Cerrar factura"}
          </button>
        </div>
      </div>
    </div>
  );
}
