// tarjetas/sections/ComprasCicloCard.jsx
// Compras + resumen en UN solo card (6.2, ajuste visual):
//   título · lista de compras · raya interna · resumen al pie.
// Si el ciclo no tiene datos, solo «Sin datos de este mes» (sin resumen de ceros).

"use client";

import GlassCard from "@/app/components/layout/GlassCard";
import { formatearMonto, formatearUSD } from "@/app/balances/helpers/formato";

import FilaCompra from "../components/FilaCompra";

function Monto({ valor, grande }) {
  return (
    <span className="text-right">
      <span
        className={`block font-sora font-semibold text-text ${
          grande ? "text-[15px]" : "text-[13px]"
        }`}
      >
        {formatearMonto(valor.UYU)}
      </span>
      {valor.USD > 0 && (
        <span
          className={`block text-[var(--user-b)] ${
            grande ? "text-[11px]" : "text-[10px]"
          }`}
        >
          {formatearUSD(valor.USD)}
        </span>
      )}
    </span>
  );
}

function FilaResumen({ etiqueta, valor, detalle, total }) {
  return (
    <div className="flex items-start justify-between gap-3 py-[5px]">
      <div className="min-w-0">
        <p
          className={`font-semibold text-text ${
            total ? "text-[13px]" : "text-[12px]"
          }`}
        >
          {etiqueta}
        </p>
        {detalle && (
          <p className="mt-[1px] text-[10px] text-text-muted">{detalle}</p>
        )}
      </div>
      <Monto valor={valor} grande={total} />
    </div>
  );
}

// 6.4: la deuda de apertura se lista en el ciclo como SOLO LECTURA (sin ⋮).
function FilaApertura({ plan, cuota }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-[rgba(138,100,255,0.1)] py-[10px]">
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium text-text">
          {plan.descripcion || "Apertura"}
        </p>
        <span className="mt-[2px] inline-block rounded-[4px] border border-border bg-white/4 px-[4px] text-[9px] text-text-muted">
          Apertura · solo lectura
        </span>
      </div>

      <div className="flex flex-shrink-0 flex-col items-end gap-[1px]">
        <span className="text-[10px] text-text-muted">
          {cuota.cuotaActual}/{plan.cuotasTotal}
        </span>
        <span className="font-sora text-[13px] font-semibold text-text">
          {formatearMonto(cuota.monto)}
        </span>
      </div>
    </div>
  );
}

export default function ComprasCicloCard({
  comprasCiclo,
  aperturaCiclo = [],
  resumen,
  esEditable,
  onMenu,
  vinculos = {},
  onRecrear,
}) {
  const sinDatos =
    comprasCiclo.length === 0 && aperturaCiclo.length === 0;

  return (
    <GlassCard>
      <p className="text-[13px] font-semibold text-text">Compras del ciclo</p>

      {sinDatos ? (
        <p className="mt-3 text-[12px] text-text-muted">
          Sin datos de este mes.
        </p>
      ) : (
        <>
          <div className="mt-2">
            {aperturaCiclo.map(({ plan, cuota }) => (
              <FilaApertura key={plan.id} plan={plan} cuota={cuota} />
            ))}

            {comprasCiclo.map(({ compra, cuota }) => (
              <FilaCompra
                key={compra.id}
                compra={compra}
                cuota={cuota}
                editable={esEditable(compra)}
                onMenu={onMenu}
                vinculo={
                  compra.gastoVinculadoId
                    ? vinculos?.[compra.gastoVinculadoId]
                    : null
                }
                onRecrear={onRecrear}
              />
            ))}
          </div>

          <div className="mt-3 border-t border-border pt-2">
            {/* 6.4: el pie expone Total, Cargos (si hay) y Deuda total. Con
                `banco` cargado, Total y Deuda ya vienen NETOS del matcheo;
                `personales` y `reintegros` siguen existiendo en `resumenCiclo`
                (invariante personales + reintegros + cargos = total). */}
            {resumen.cargos &&
              (resumen.cargos.UYU !== 0 || resumen.cargos.USD !== 0) && (
                <FilaResumen
                  etiqueta="Cargos del banco"
                  valor={resumen.cargos}
                  detalle="seguro, comisión y ajustes"
                />
              )}
            <FilaResumen etiqueta="Total" valor={resumen.total} total />
            <FilaResumen
              etiqueta="Deuda total"
              valor={resumen.deudaTotal}
              detalle={`${resumen.cuotasTotales} cuota(s)`}
            />
          </div>
        </>
      )}
    </GlassCard>
  );
}
