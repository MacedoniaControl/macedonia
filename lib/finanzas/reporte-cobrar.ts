// Reporte de Cuentas por Cobrar por período, en PDF: cuánto debe cada cliente
// y, al final, el total de la cartera.
//
// Pedido del usuario (07-12-2026): elegir semana, mes o año. El período filtra
// por la EMISIÓN de cada documento: «lo que se vendió a crédito en esa semana
// y todavía se debe». Solo entra lo pendiente: una nota pagada o liquidada ya
// no se debe.
//
// Pura, para probarla sin navegador (reporte-cobrar.test.ts). El PDF lo dibuja
// tablaPdf (lib/ux/tabla-archivos.ts), el mismo de «Descargar».

import { agruparPorCliente, type CuentaCartera } from "./cartera.ts";
import { CASI_CERO } from "../ux/decimales.ts";

export type TipoPeriodo = "semana" | "mes" | "anio";

export type Periodo = { tipo: TipoPeriodo; desde: string; hasta: string; etiqueta: string };

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// Fechas ISO en UTC: sin la zona del navegador, un día no se corre al anterior.
const aFecha = (iso: string) => new Date(`${iso}T00:00:00Z`);
const aIso = (d: Date) => d.toISOString().slice(0, 10);
const vista = (iso: string) => iso.split("-").reverse().join("-");

/** La semana (lunes a domingo), el mes o el año en que cae `fecha` (AAAA-MM-DD). */
export function periodoDe(tipo: TipoPeriodo, fecha: string): Periodo {
  const [y, m] = fecha.split("-").map(Number);
  if (tipo === "anio") return { tipo, desde: `${y}-01-01`, hasta: `${y}-12-31`, etiqueta: `Año ${y}` };
  if (tipo === "mes") {
    const ultimo = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const mm = String(m).padStart(2, "0");
    return { tipo, desde: `${y}-${mm}-01`, hasta: `${y}-${mm}-${ultimo}`, etiqueta: `${MESES[m - 1][0].toUpperCase()}${MESES[m - 1].slice(1)} ${y}` };
  }
  const d = aFecha(fecha);
  const lunes = new Date(d);
  lunes.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const domingo = new Date(lunes);
  domingo.setUTCDate(lunes.getUTCDate() + 6);
  const desde = aIso(lunes), hasta = aIso(domingo);
  return { tipo, desde, hasta, etiqueta: `Semana del ${vista(desde)} al ${vista(hasta)}` };
}

export type CuentaReporte = CuentaCartera & { emitida: string };

export type FilaReporte = { cliente: string; documentos: number; monto: number; abonado: number; saldo: number; vencido: number };

export type ReporteCobrar = { filas: FilaReporte[]; total: Omit<FilaReporte, "cliente"> & { clientes: number } };

/** Lo pendiente emitido en el período, por cliente (quien más debe primero), y el total. */
export function reporteCobrar(cuentas: CuentaReporte[], p: Pick<Periodo, "desde" | "hasta">): ReporteCobrar {
  const pendientes = cuentas.filter((c) =>
    c.emitida >= p.desde && c.emitida <= p.hasta && c.estado !== "liquidada" && c.saldo > CASI_CERO);
  const filas = agruparPorCliente(pendientes).map((g) => ({
    cliente: g.cliente, documentos: g.documentos, monto: g.monto, abonado: g.abonado, saldo: g.saldo, vencido: g.vencido,
  }));
  const suma = (k: keyof Omit<FilaReporte, "cliente">) => filas.reduce((a, f) => a + f[k], 0);
  return {
    filas,
    total: { clientes: filas.length, documentos: suma("documentos"), monto: suma("monto"), abonado: suma("abonado"), saldo: suma("saldo"), vencido: suma("vencido") },
  };
}
