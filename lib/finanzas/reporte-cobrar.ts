// Reporte de Cuentas por Cobrar por período, en PDF: cuánto debe cada cliente
// y, al final, el total de la cartera.
//
// Pedido del usuario (07-12-2026): elegir semana, mes o año. Decidido el
// 08-12-2026: es la DEUDA AL CIERRE del período —todo lo que se debía ese día,
// emitido cuando sea—, y del período en curso el cierre es hoy, así que el
// total es el mismo «Total por Cobrar» del panel. Para un período pasado se
// reconstruye: el saldo de hoy más lo abonado después del cierre, y una nota
// liquidada después del cierre todavía se debía.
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

/** El día al que se calcula la deuda: el fin del período, o hoy si el período no terminó. */
export const corteDe = (p: Pick<Periodo, "hasta">, hoy: string) => (p.hasta < hoy ? p.hasta : hoy);

export type CuentaReporte = CuentaCartera & { emitida: string; liquidadaEn?: string | null };

export type FilaReporte = { cliente: string; documentos: number; monto: number; abonado: number; saldo: number; vencido: number };

export type ReporteCobrar = { corte: string; filas: FilaReporte[]; total: Omit<FilaReporte, "cliente"> & { clientes: number } };

const diasEntre = (desde: string, hasta: string) => Math.round((aFecha(hasta).getTime() - aFecha(desde).getTime()) / 86400000);

/**
 * Lo que cada cliente debía al `corte` (quien más debe primero) y el total.
 * `abonosPosteriores`: los abonos con fecha DESPUÉS del corte; con el corte en
 * hoy no hacen falta y cada cuenta queda tal como la muestra el panel.
 */
export function reporteCobrar(cuentas: CuentaReporte[], corte: string, hoy: string, abonosPosteriores: { cuentaId: number; monto: number }[] = []): ReporteCobrar {
  const despues = new Map<number, number>();
  if (corte < hoy) for (const a of abonosPosteriores) despues.set(a.cuentaId, (despues.get(a.cuentaId) ?? 0) + a.monto);

  const alCorte: CuentaReporte[] = [];
  for (const c of cuentas) {
    if (c.emitida > corte) continue;                       // todavía no existía
    // Cerrada a esa fecha: ya no se debía. Sin fecha de cierre, se toma como cerrada.
    if (c.estado === "liquidada" && (corte >= hoy || !c.liquidadaEn || c.liquidadaEn <= corte)) continue;
    const saldo = c.saldo + (despues.get(c.id) ?? 0);
    if (saldo <= CASI_CERO) continue;
    alCorte.push({
      ...c, estado: "abierta", saldo, abonado: c.monto - saldo,
      // Con el corte en hoy, los días los da la base, igual que en el panel.
      dias: corte >= hoy ? c.dias : diasEntre(corte, c.vence),
    });
  }
  const filas = agruparPorCliente(alCorte).map((g) => ({
    cliente: g.cliente, documentos: g.documentos, monto: g.monto, abonado: g.abonado, saldo: g.saldo, vencido: g.vencido,
  }));
  const suma = (k: keyof Omit<FilaReporte, "cliente">) => filas.reduce((a, f) => a + f[k], 0);
  return {
    corte,
    filas,
    total: { clientes: filas.length, documentos: suma("documentos"), monto: suma("monto"), abonado: suma("abonado"), saldo: suma("saldo"), vencido: suma("vencido") },
  };
}
