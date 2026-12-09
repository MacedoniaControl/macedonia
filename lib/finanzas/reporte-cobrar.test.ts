import { test } from "node:test";
import assert from "node:assert/strict";
import { corteDe, periodoDe, reporteCobrar, type CuentaReporte } from "./reporte-cobrar.ts";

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

const HOY = "2026-12-08";
const CARTERA = () => [
  c(1, "TAGUICHO", "2026-12-02", 100, 30, { dias: 5 }),
  c(2, "taguicho ", "2026-11-20", 50, 0, { dias: -3 }),        // de noviembre: también se debe hoy
  c(3, "COSTA NORTE", "2025-06-01", 400, 0, { dias: -300 }),   // vieja y sin pagar
  c(5, "PAGADO SA", "2026-12-05", 80, 80, { dias: 1 }),        // ya no debe
  c(6, "LIQUIDADO SA", "2026-11-05", 70, 0, { estado: "liquidada", liquidadaEn: "2026-12-01" }),
];

test("período en curso: el cierre es hoy y el total es el del panel", () => {
  const p = periodoDe("mes", HOY);
  assert.equal(corteDe(p, HOY), HOY);
  const r = reporteCobrar(CARTERA(), corteDe(p, HOY), HOY);
  assert.deepEqual(r.filas.map((f) => [f.cliente, f.documentos, f.saldo]), [["COSTA NORTE", 1, 400], ["TAGUICHO", 2, 120]]);
  // El «Total por Cobrar» del panel: lo pendiente de todas las cuentas no liquidadas.
  const panel = CARTERA().filter((x) => x.estado !== "liquidada").reduce((a, x) => a + x.saldo, 0);
  assert.equal(r.total.saldo, panel);
  assert.deepEqual(r.total, { clientes: 2, documentos: 3, monto: 550, abonado: 30, saldo: 520, vencido: 450 });
});

test("período pasado: lo que se debía al cierre, con los abonos posteriores devueltos", () => {
  const p = periodoDe("mes", "2026-11-15");
  const corte = corteDe(p, HOY);
  assert.equal(corte, "2026-11-30");
  // Lo de diciembre no existía; la 6 se liquidó el 01-12, así que al 30-11 se debía;
  // a la 1 nada; a la 2 le abonaron 20 en diciembre (hoy debe 30, entonces 50).
  const cs = CARTERA().map((x) => (x.id === 2 ? { ...x, abonado: 20, saldo: 30 } : x));
  const r = reporteCobrar(cs, corte, HOY, [{ cuentaId: 2, monto: 20 }]);
  assert.deepEqual(r.filas.map((f) => [f.cliente, f.saldo]), [["COSTA NORTE", 400], ["LIQUIDADO SA", 70], ["taguicho", 50]]);
  assert.equal(r.total.saldo, 520);
  // Vencido a esa fecha: 2 vence el 20-11 y la 3 en 2025; la 6 vence el 05-11.
  assert.equal(r.total.vencido, 520);
});

test("liquidada antes del cierre: ya no se debía", () => {
  const r = reporteCobrar(CARTERA(), "2026-12-03", HOY);
  assert.ok(!r.filas.some((f) => f.cliente === "LIQUIDADO SA"));
});

test("sin deuda a esa fecha: vacío y en cero, nunca inventado", () => {
  const r = reporteCobrar([c(1, "X", "2025-01-01", 10, 0)], "2024-12-31", HOY);
  assert.equal(r.filas.length, 0);
  assert.equal(r.total.saldo, 0);
});
