import { test } from "node:test";
import assert from "node:assert/strict";
import { periodoDe, reporteCobrar, type CuentaReporte } from "./reporte-cobrar.ts";

const c = (id: number, contraparte: string, emitida: string, monto: number, abonado: number, extra: Partial<CuentaReporte> = {}): CuentaReporte => ({
  id, contraparte, emitida, clase: "nota_entrega", monto, abonado, saldo: monto - abonado,
  vence: emitida, dias: -1, estado: "abierta", ...extra,
});

test("semana: de lunes a domingo, aunque la fecha sea domingo", () => {
  assert.deepEqual(
    [periodoDe("semana", "2026-12-07").desde, periodoDe("semana", "2026-12-07").hasta],
    ["2026-12-07", "2026-12-13"]);
  const dom = periodoDe("semana", "2026-12-13");
  assert.equal(dom.desde, "2026-12-07");
  // Cruza el año.
  const fin = periodoDe("semana", "2027-01-01");
  assert.deepEqual([fin.desde, fin.hasta], ["2026-12-28", "2027-01-03"]);
});

test("mes: del 1 al último día, febrero bisiesto incluido", () => {
  const f = periodoDe("mes", "2028-02-10");
  assert.deepEqual([f.desde, f.hasta, f.etiqueta], ["2028-02-01", "2028-02-29", "Febrero 2028"]);
  assert.equal(periodoDe("mes", "2026-12-31").hasta, "2026-12-31");
});

test("año: del 1 de enero al 31 de diciembre", () => {
  const a = periodoDe("anio", "2026-06-15");
  assert.deepEqual([a.desde, a.hasta, a.etiqueta], ["2026-01-01", "2026-12-31", "Año 2026"]);
});

test("por cliente lo pendiente emitido en el período, y el total", () => {
  const p = periodoDe("mes", "2026-12-01");
  const r = reporteCobrar([
    c(1, "TAGUICHO", "2026-12-02", 100, 30),
    c(2, "taguicho ", "2026-12-20", 50, 0),
    c(3, "COSTA NORTE", "2026-12-31", 400, 0),
    c(4, "COSTA NORTE", "2026-11-30", 999, 0),                         // fuera del período
    c(5, "PAGADO SA", "2026-12-05", 80, 80),                           // ya no debe
    c(6, "LIQUIDADO SA", "2026-12-05", 70, 0, { estado: "liquidada" }), // cerrada
  ], p);
  assert.deepEqual(r.filas.map((f) => [f.cliente, f.documentos, f.saldo]), [["COSTA NORTE", 1, 400], ["TAGUICHO", 2, 120]]);
  assert.deepEqual(r.total, { clientes: 2, documentos: 3, monto: 550, abonado: 30, saldo: 520, vencido: 520 });
});

test("sin cuentas en el período: vacío y en cero, nunca inventado", () => {
  const r = reporteCobrar([c(1, "X", "2025-01-01", 10, 0)], periodoDe("anio", "2026-01-01"));
  assert.equal(r.filas.length, 0);
  assert.equal(r.total.saldo, 0);
});
