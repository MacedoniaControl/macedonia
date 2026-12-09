"use client";

// «Reporte PDF» de Cuentas por Cobrar: cuánto debía cada cliente al cierre de
// la semana, el mes o el año elegido, y el total de la cartera al final.
//
// Antes de emitirlo se ve la vista previa con las mismas cifras del PDF y el
// lapso al que corresponden (pedido del usuario, 08-12-2026). Del período en
// curso, el total tiene que ser el «Total por Cobrar» del panel.
// La lógica vive en lib/finanzas/reporte-cobrar.ts; el PDF lo dibuja tablaPdf.

import { useState } from "react";
import { PildoraPanel } from "@/components/ui/PildoraPanel";
import { Button } from "@/components/ui/Button";
import { useSesion } from "@/components/auth/SesionProvider";
import { EMPRESAS, isEmpresaId } from "@/lib/ux/empresas";
import { fmtUsd } from "@/lib/ux/format";
import { useCarga } from "@/lib/ux/use-carga";
import { CASI_CERO } from "@/lib/ux/decimales";
import { ahoraCaracas, nombreArchivo, textoCelda, type TablaExport } from "@/lib/ux/tabla-export";
import { abonosPosterioresA } from "@/lib/finanzas/cuentas-db";
import { corteDe, periodoDe, reporteCobrar, type CuentaReporte, type TipoPeriodo } from "@/lib/finanzas/reporte-cobrar";

const hoyCaracas = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas" }).format(new Date());
const f = (iso: string) => textoCelda(iso, "fecha");

export function ReporteCobrarPdf({ empresa, cuentas, totalPanel, detalle }: {
  empresa: string;
  /** Las cuentas con los filtros de la pantalla (clase y cartera) ya aplicados. */
  cuentas: CuentaReporte[];
  /** El «Total por Cobrar» que muestra el panel, para compararlo. */
  totalPanel: number;
  /** Qué filtros de la pantalla se aplicaron, para el encabezado del PDF. */
  detalle: string[];
}) {
  const sesion = useSesion();
  const [tipo, setTipo] = useState<TipoPeriodo>("mes");
  const [fecha, setFecha] = useState(hoyCaracas);
  const [yendo, setYendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emp = isEmpresaId(empresa) ? EMPRESAS[empresa] : null;

  const hoy = hoyCaracas();
  const periodo = periodoDe(tipo, fecha || hoy);
  const corte = corteDe(periodo, hoy);
  const enCurso = corte === hoy;
  // Para un cierre pasado hacen falta los abonos posteriores; del período en curso, no.
  const abonos = useCarga(`abonos-despues:${empresa}:${enCurso ? "hoy" : corte}`,
    () => (enCurso ? Promise.resolve([]) : abonosPosterioresA(empresa, "cobrar", corte)));
  const listo = enCurso || !!abonos.datos;
  const rep = reporteCobrar(cuentas, corte, hoy, abonos.datos ?? []);
  const lapso = `${periodo.etiqueta}: del ${f(periodo.desde)} al ${f(periodo.hasta)}`;
  const queEs = enCurso
    ? `Deuda a hoy ${f(corte)}: el período no ha terminado.`
    : `Deuda al cierre del ${f(corte)}.`;
  const cuadra = Math.abs(rep.total.saldo - totalPanel) < 0.005;

  async function descargar() {
    if (!emp || !listo) return;
    setYendo(true); setError(null);
    try {
      const tabla: TablaExport = {
        modulo: "",
        seccion: `Reporte CxC ${periodo.etiqueta}`,
        titulo: "Reporte de Cuentas por Cobrar",
        detalle: [lapso, queEs, ...detalle, `Vencido al ${f(corte)}: ${textoCelda(rep.total.vencido, "usd")}`],
        columnas: [
          { titulo: "Cliente" }, { titulo: "Documentos", tipo: "num" }, { titulo: "Monto", tipo: "usd" },
          { titulo: "Abonado", tipo: "usd" }, { titulo: "Debe", tipo: "usd" },
        ],
        filas: rep.filas.map((x) => [x.cliente, x.documentos, x.monto, x.abonado, x.saldo]),
        totales: [`Total · ${rep.total.clientes} cliente(s)`, rep.total.documentos, rep.total.monto, rep.total.abonado, rep.total.saldo],
        nota: `Montos en USD. Lo que cada cliente debía al ${f(corte)}, emitido en cualquier fecha hasta ese día; «Debe» es el monto menos lo abonado hasta entonces. Las cuentas liquidadas no se deben.`,
      };
      const { fecha: dia, fechaHora } = ahoraCaracas();
      const arch = await import("@/lib/ux/tabla-archivos");
      const blob = await arch.tablaPdf(tabla, { empresa: emp.nombre, rif: emp.rif, generado: fechaHora, por: sesion?.nombre ?? "—" });
      arch.descargarBlob(blob, nombreArchivo(tabla, emp.nombreCorto, dia, "pdf"));
    } catch (e) {
      setError(`No se pudo generar el PDF: ${(e as Error).message}`);
    } finally {
      setYendo(false);
    }
  }

  return (
    <PildoraPanel etiqueta="Reporte PDF" icono="report">
      {() => (
        <div className="space-y-3">
          <p className="text-sm font-semibold text-text">Reporte por cliente</p>
          <div className="flex h-11 items-center rounded-full border border-border bg-surface-2 p-[3px]" role="group" aria-label="Período">
            {([["semana", "Semana"], ["mes", "Mes"], ["anio", "Año"]] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tipo === id} onClick={() => setTipo(id)}
                className={`h-full flex-1 rounded-full px-3.5 text-sm font-medium transition-colors ${tipo === id ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text"}`}>{label}</button>
            ))}
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Un día dentro del período</span>
            <input type="date" className="sumi-campo" value={fecha} max={hoy} onChange={(e) => setFecha(e.target.value)} />
          </label>

          {/* Vista previa: lo mismo que va a decir el PDF, antes de emitirlo. */}
          <div className="rounded-xl border border-border bg-surface-2 p-3 text-sm" aria-live="polite">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">Vista previa</p>
            <p className="mt-1 font-medium text-text">{lapso}</p>
            <p className="text-xs text-muted">{queEs}</p>
            {abonos.error ? (
              <p role="alert" className="mt-2 text-xs text-danger">No se pudieron leer los abonos: {abonos.error}</p>
            ) : !listo ? (
              <p className="mt-2 text-xs text-muted">Calculando la deuda a esa fecha…</p>
            ) : (
              <>
                {rep.filas.length > 0 && (
                  <ul className="mt-2 max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-surface">
                    {rep.filas.map((x) => (
                      <li key={x.cliente} className="flex items-center justify-between gap-3 px-2.5 py-1.5 text-xs">
                        <span className="min-w-0 truncate text-text">{x.cliente}</span>
                        <span className="shrink-0 tabular-nums font-medium text-text">{fmtUsd(x.saldo)}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex items-baseline justify-between gap-3">
                  <span className="text-xs text-muted">{rep.total.clientes} cliente(s) · {rep.total.documentos} documento(s)</span>
                  <span className="text-base font-semibold tabular-nums text-text">{fmtUsd(rep.total.saldo)}</span>
                </div>
                <p className="text-xs text-muted">Vencido al {f(corte)}: {fmtUsd(rep.total.vencido)}</p>
                <p className="mt-2 rounded-lg bg-info/10 px-2 py-1.5 text-xs text-info">
                  Este monto corresponde al lapso solicitado ({periodo.etiqueta.toLowerCase()}).
                  {enCurso
                    ? cuadra ? " Coincide con el Total por Cobrar del panel." : ` El panel muestra ${fmtUsd(totalPanel)}.`
                    : ` El Total por Cobrar del panel es la deuda de hoy (${fmtUsd(totalPanel)}).`}
                </p>
              </>
            )}
          </div>

          {listo && rep.total.saldo <= CASI_CERO && <p className="text-xs text-muted">No había deuda pendiente a esa fecha.</p>}
          {error && <p role="alert" className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
          <Button icon="report" className="w-full" onClick={descargar} disabled={yendo || !emp || !listo || rep.total.clientes === 0}
            cargando={yendo} textoCargando="Generando…">Emitir PDF</Button>
        </div>
      )}
    </PildoraPanel>
  );
}
