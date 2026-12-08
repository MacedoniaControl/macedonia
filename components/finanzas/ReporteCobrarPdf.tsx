"use client";

// «Reporte PDF» de Cuentas por Cobrar: cuánto debe cada cliente por lo emitido
// en la semana, el mes o el año elegido, y el total de la cartera al final.
// La lógica vive en lib/finanzas/reporte-cobrar.ts; el PDF lo dibuja tablaPdf.

import { useState } from "react";
import { PildoraPanel } from "@/components/ui/PildoraPanel";
import { Button } from "@/components/ui/Button";
import { useSesion } from "@/components/auth/SesionProvider";
import { EMPRESAS, isEmpresaId } from "@/lib/ux/empresas";
import { fmtUsd } from "@/lib/ux/format";
import { ahoraCaracas, nombreArchivo, textoCelda, type TablaExport } from "@/lib/ux/tabla-export";
import { periodoDe, reporteCobrar, type CuentaReporte, type TipoPeriodo } from "@/lib/finanzas/reporte-cobrar";

const hoyCaracas = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas" }).format(new Date());

export function ReporteCobrarPdf({ empresa, cuentas, detalle }: {
  empresa: string;
  /** Las cuentas con los filtros de la pantalla (clase y cartera) ya aplicados. */
  cuentas: CuentaReporte[];
  /** Qué filtros de la pantalla se aplicaron, para el encabezado del PDF. */
  detalle: string[];
}) {
  const sesion = useSesion();
  const [tipo, setTipo] = useState<TipoPeriodo>("mes");
  const [fecha, setFecha] = useState(hoyCaracas);
  const [yendo, setYendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const emp = isEmpresaId(empresa) ? EMPRESAS[empresa] : null;

  const periodo = periodoDe(tipo, fecha || hoyCaracas());
  const rep = reporteCobrar(cuentas, periodo);

  async function descargar() {
    if (!emp) return;
    setYendo(true); setError(null);
    try {
      const tabla: TablaExport = {
        modulo: "",
        seccion: `Reporte CxC ${periodo.etiqueta}`,
        titulo: "Reporte de Cuentas por Cobrar",
        detalle: [
          `${periodo.etiqueta} (emitidas del ${textoCelda(periodo.desde, "fecha")} al ${textoCelda(periodo.hasta, "fecha")})`,
          ...detalle,
          `Vencido ${textoCelda(rep.total.vencido, "usd")}`,
        ],
        columnas: [
          { titulo: "Cliente" }, { titulo: "Documentos", tipo: "num" }, { titulo: "Monto", tipo: "usd" },
          { titulo: "Abonado", tipo: "usd" }, { titulo: "Debe", tipo: "usd" },
        ],
        filas: rep.filas.map((f) => [f.cliente, f.documentos, f.monto, f.abonado, f.saldo]),
        totales: [`Total · ${rep.total.clientes} cliente(s)`, rep.total.documentos, rep.total.monto, rep.total.abonado, rep.total.saldo],
        nota: "Montos en USD. Solo documentos pendientes emitidos en el período; «Debe» es el monto menos lo abonado.",
      };
      const { fecha: hoy, fechaHora } = ahoraCaracas();
      const arch = await import("@/lib/ux/tabla-archivos");
      const blob = await arch.tablaPdf(tabla, { empresa: emp.nombre, rif: emp.rif, generado: fechaHora, por: sesion?.nombre ?? "—" });
      arch.descargarBlob(blob, nombreArchivo(tabla, emp.nombreCorto, hoy, "pdf"));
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
            <input type="date" className="sumi-campo" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </label>
          <div className="rounded-xl bg-surface-2 px-3 py-2 text-sm">
            <p className="font-medium text-text">{periodo.etiqueta}</p>
            <p className="text-xs text-muted">
              {rep.total.clientes} cliente(s) · {rep.total.documentos} documento(s) · deben {fmtUsd(rep.total.saldo)}
            </p>
          </div>
          {rep.total.clientes === 0 && <p className="text-xs text-muted">No hay cuentas pendientes emitidas en ese período.</p>}
          {error && <p role="alert" className="rounded-xl bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
          <Button icon="report" className="w-full" onClick={descargar} disabled={yendo || !emp || rep.total.clientes === 0}
            cargando={yendo} textoCargando="Generando…">Descargar PDF</Button>
        </div>
      )}
    </PildoraPanel>
  );
}
