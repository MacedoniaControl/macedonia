"use server";

// Cuentas por cobrar y por pagar. Ver supabase/13-cuentas.sql.
//
// Una sola capa para las dos: la única diferencia es hacia dónde va el dinero.
// Duplicarla serían dos sitios donde arreglar el mismo error.

import { createAdminClient, createClient } from "@/lib/supabase/server";
import { getUsuarioSesion, puedeEntrarAEmpresa, sesionPuede } from "@/lib/auth/sesion-servidor";
import { retencionDe, claseDeDocumento, revisarDesglose } from "./retencion.ts";
import type { ClaseCuenta, Revision } from "./retencion.ts";
import { aMonto, CASI_CERO } from "../ux/decimales.ts";
import { fmtUsd } from "../ux/format.ts";
import { clienteNormal } from "../inventory/ventas-valery.ts";
import { todasLasFilas } from "../supabase/paginar.ts";
import { clienteRecordado, clientesParecidos } from "./cliente-parecido.ts";
// Las constantes NO se reexportan desde aqui: este archivo es "use server" y
// solo admite exportar funciones asincronas. Quien las necesite importa
// directamente de ./retencion.
export type EstadoCuenta = "abierta" | "liquidada";

/**
 * "La columna no existe", dicho de dos formas distintas.
 *
 * Al LEER contesta Postgres: 42703. Al ESCRIBIR contesta PostgREST antes de
 * llegar a Postgres, con su propio codigo PGRST204, porque valida contra su
 * cache de esquema. Comprobado contra la base real: mirar solo 42703 dejaba
 * pasar el caso de escritura, que es justo el que hay que degradar.
 *
 * La migracion 21 agrega clase, estado, retencion y el comprobante. Mientras no
 * se corra, cada operacion tiene que decir QUE no pudo hacer, en vez de fallar
 * con un mensaje de Postgres que no le sirve a nadie.
 */
const redondear = aMonto;

/**
 * Lo que queda por pagarle a la contraparte: el total, menos lo retenido,
 * menos lo ya abonado.
 *
 * La retencion no se le paga al proveedor sino al SENIAT, asi que la deuda CON
 * EL es el neto. Si la pantalla mostrara el neto y la base validara contra el
 * bruto, una cuenta pagada por completo nunca terminaria de cerrarse.
 */
async function saldoNetoDe(
  sb: Awaited<ReturnType<typeof createClient>>,
  id: number,
): Promise<number | null> {
  const { data: s } = await sb.from("cuentas_saldo").select("monto, abonado").eq("id", id).maybeSingle();
  if (!s) return null;

  // `iva_retenido` vive en la tabla: la vista no lo expone hasta que la
  // migracion 21 la recree. Sin el, el neto es el total.
  const { data: c } = await sb.from("cuentas").select("iva_retenido").eq("id", id).maybeSingle();
  const ret = Number(c?.iva_retenido ?? 0);
  return redondear(Number(s.monto) - ret - Number(s.abonado));
}

function faltaColumna(error: { code?: string } | null): boolean {
  return error?.code === "42703" || error?.code === "PGRST204";
}
const AVISO_MIGRACION =
  "Falta correr la actualización de la base (21-cuentas-historial.sql).";

export type TipoCuenta = "cobrar" | "pagar";

export type Cuenta = {
  id: number;
  tipo: TipoCuenta;
  contraparte: string;
  documento: string;
  monto: number;
  abonado: number;
  saldo: number;
  emitida: string;
  vence: string;
  /** Días hasta el vencimiento. Negativo = vencida. Sale de la fecha de HOY. */
  dias: number;
  nota: string | null;
  clase: ClaseCuenta;
  estado: EstadoCuenta;
  baseImponible: number | null;
  iva: number | null;
  ivaRetenido: number | null;
  /**
   * Si el desglose se aparta del 16% plano, y por que. Greeg pidio que estas
   * cuentas queden marcadas en el panel: cargarlas con el IVA automatico
   * inflaria la retencion, que es plata que se entera al SENIAT.
   */
  revision: Revision;
  /**
   * Lo que de verdad cambia de manos: el total menos lo retenido.
   *
   * La retencion no se le paga al proveedor, se le entera al SENIAT. La deuda
   * CON EL es el neto; el total es el valor de cara de la factura. Greeg pidio
   * que el panel muestre el neto, que es la plata que hay que mover.
   */
  neto: number;
  /** Neto menos lo abonado. Es lo que queda por pagarle. */
  saldoNeto: number;
  /** Por cobrar: el vendedor externo de la cuenta (null = cartera propia). Migración 36. */
  vendedorExterno: string | null;
  /** true = marcado en la cuenta (manda sobre el cliente); false = lo sigue del cliente. */
  vendedorFijo: boolean;
  /** Día (Venezuela) en que se cerró, si está liquidada. Para la deuda a una fecha pasada. */
  liquidadaEn: string | null;
};

export type CuentaNueva = {
  tipo: TipoCuenta;
  contraparte: string;
  documento: string;
  /** Lo que se debe. Con desglose sale de BI + IVA - retencion. */
  monto: number;
  vence: string;
  /** Fecha del documento. Sin ella, la de hoy (y una cuenta ya vencida no entra). */
  emitida?: string;
  nota?: string;
  // Desglose fiscal, opcional: una cuenta sin factura -un anticipo, un
  // prestamo entre empresas- no tiene ninguno de los tres.
  baseImponible?: number | null;
  iva?: number | null;
  ivaRetenido?: number | null;
  clase?: ClaseCuenta;
  aplicaRetencion?: boolean;
  /** Foto del documento. Va al bucket privado, igual que los comprobantes. */
  imagen?: File | null;
  /**
   * Por cobrar. Sin indicar (undefined): lo decide la base (la nota de Macedonia
   * o el vendedor del cliente). null: cartera propia, marcada. Un nombre: ese
   * vendedor externo, marcado. Lo marcado manda sobre el cliente.
   */
  vendedorExterno?: string | null;
};

/** Lo que la vista no expone: el desglose fiscal de cada cuenta. */
type DesgloseFila = {
  base: number | null; iva: number | null; retenido: number | null;
  /** null = la migracion 21 no corrio todavia y la columna no existe. */
  clase: ClaseCuenta | null; estado: EstadoCuenta | null;
  vendedor: string | null; vendedorFijo: boolean; liquidadaEn: string | null;
};

/** Un instante de la base como día de Venezuela (AAAA-MM-DD). */
const diaCaracas = (ts: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas" }).format(new Date(ts));

/**
 * El desglose por cuenta, leido de la tabla.
 *
 * `cuentas_saldo` enumera sus columnas, asi que no expone `base_imponible`,
 * `iva` ni `iva_retenido` hasta que la migracion 21 la recree. Mientras tanto
 * se leen aparte y se cruzan por id: es una consulta mas, no una por cuenta.
 */
async function desgloseDe(
  sb: Awaited<ReturnType<typeof createClient>>,
  empresa: string,
  tipo: TipoCuenta,
): Promise<Map<number, DesgloseFila>> {
  // Supabase entrega como máximo 1.000 filas por pedido y corta sin avisar:
  // con más cuentas, las que quedaban afuera se mostraban abiertas aunque
  // estuvieran liquidadas. Se pide de a tramos, conservando el error de la
  // base para saber si falta una columna.
  const consulta = async (columnas: string) => {
    const data: unknown[] = [];
    for (let desde = 0; ; desde += 1000) {
      const r = await sb.from("cuentas").select(columnas).eq("empresa_id", empresa).eq("tipo", tipo).order("id").range(desde, desde + 999);
      if (r.error) return { data: null, error: r.error };
      data.push(...(r.data ?? []));
      if ((r.data ?? []).length < 1000) return { data, error: null };
    }
  };
  // Con la 21 corrida, la clase y el estado se leen de la tabla: una cuenta
  // liquidada tiene que verse liquidada. Sin ella, se piden sin esas columnas.
  // Con la 36, también el vendedor externo de cada cuenta.
  let r = await consulta("id, base_imponible, iva, iva_retenido, clase, estado, liquidada_en, vendedor_externo, vendedor_fijo");
  if (faltaColumna(r.error)) r = await consulta("id, base_imponible, iva, iva_retenido, clase, estado, liquidada_en");
  if (faltaColumna(r.error)) r = await consulta("id, base_imponible, iva, iva_retenido");
  // Sin las columnas el desglose es desconocido: el neto queda igual al total
  // y ninguna cuenta se marca, que es como se comportaba antes de existir.
  if (r.error) return new Map();
  const num = (v: unknown) => (v == null ? null : Number(v));
  const filas = (r.data ?? []) as unknown as Record<string, unknown>[];
  return new Map(
    filas.map((c) => [
      Number(c.id),
      {
        base: num(c.base_imponible), iva: num(c.iva), retenido: num(c.iva_retenido),
        clase: (c.clase as ClaseCuenta | undefined) ?? null,
        estado: (c.estado as EstadoCuenta | undefined) ?? null,
        vendedor: (c.vendedor_externo as string | null | undefined) ?? null,
        vendedorFijo: c.vendedor_fijo === true,
        liquidadaEn: c.liquidada_en ? diaCaracas(String(c.liquidada_en)) : null,
      },
    ]),
  );
}

export async function listarCuentas(empresa: string, tipo: TipoCuenta): Promise<Cuenta[]> {
  const sb = await createClient();
  const [vista, desgloses] = await Promise.all([
    // Todas, no las primeras 1.000: el total por cobrar se quedaba corto.
    todasLasFilas((desde, hasta, contar) => sb
      .from("cuentas_saldo")
      .select("id, tipo, contraparte, documento, monto, abonado, saldo, emitida, vence, dias, nota", contar ? { count: "exact" } : undefined)
      .eq("empresa_id", empresa)
      .eq("tipo", tipo)
      .order("vence").order("id")
      .range(desde, hasta))
      .then((data) => ({ data, error: null }), (e: Error) => ({ data: null, error: e })),
    desgloseDe(sb, empresa, tipo),
  ]);
  if (vista.error) throw new Error(`No se pudieron leer las cuentas: ${vista.error.message}`);

  type Fila = Omit<Cuenta, "monto" | "abonado" | "saldo" | "dias" | "clase" | "estado" | "baseImponible" | "iva" | "ivaRetenido" | "revision" | "neto" | "saldoNeto"> & {
    monto: number; abonado: number; saldo: number; dias: number;
  };
  return ((vista.data as Fila[] | null) ?? []).map((c) => {
    const d = desgloses.get(Number(c.id));
    const retenido = d?.retenido ?? null;
    return {
      ...c,
      monto: Number(c.monto),
      abonado: Number(c.abonado),
      saldo: Number(c.saldo),
      dias: Number(c.dias),
      // Sin la migracion 21 no hay columna: la clase se deduce del prefijo
      // -misma regla que usa la migracion- y la cuenta se muestra abierta,
      // que es su estado por defecto.
      clase: d?.clase ?? claseDeDocumento(c.documento),
      estado: d?.estado ?? ("abierta" as EstadoCuenta),
      baseImponible: d?.base ?? null,
      iva: d?.iva ?? null,
      ivaRetenido: retenido,
      revision: revisarDesglose(Number(c.monto), d?.base ?? null, d?.iva ?? null),
      neto: redondear(Number(c.monto) - (retenido ?? 0)),
      saldoNeto: redondear(Number(c.monto) - (retenido ?? 0) - Number(c.abonado)),
      vendedorExterno: d?.vendedor ?? null,
      vendedorFijo: d?.vendedorFijo ?? false,
      liquidadaEn: d?.liquidadaEn ?? null,
    };
  });
}

/**
 * Los abonos hechos DESPUÉS de `corte` (AAAA-MM-DD), para saber cuánto se
 * debía ese día: el saldo de entonces es el de hoy más lo abonado después.
 */
export async function abonosPosterioresA(empresa: string, tipo: TipoCuenta, corte: string): Promise<{ cuentaId: number; monto: number }[]> {
  const sb = await createClient();
  const filas = await todasLasFilas<{ id: number; cuenta_id: number; monto: number }>((desde, hasta, contar) => sb
    .from("abonos")
    .select("id, cuenta_id, monto, cuentas!inner(empresa_id, tipo)", contar ? { count: "exact" } : undefined)
    .eq("cuentas.empresa_id", empresa)
    .eq("cuentas.tipo", tipo)
    .gt("fecha", corte)
    .order("id")
    .range(desde, hasta));
  return filas.map((a) => ({ cuentaId: Number(a.cuenta_id), monto: Number(a.monto) }));
}

export async function crearCuenta(
  c: CuentaNueva,
  empresa: string,
): Promise<{ ok: boolean; error?: string; aviso?: string; id?: number }> {
  const usuario = await getUsuarioSesion();
  if (!usuario) return { ok: false, error: "Sin sesión." };
  if (!c.contraparte.trim()) {
    return { ok: false, error: c.tipo === "cobrar" ? "Falta el cliente." : "Falta el proveedor." };
  }
  if (!(c.monto > 0)) return { ok: false, error: "El monto debe ser mayor que cero." };
  if (!c.vence) return { ok: false, error: "Falta la fecha de vencimiento." };
  // Se comprueba aquí ademas de en la pantalla: la pantalla se puede saltar.
  const total = (c.baseImponible ?? 0) + (c.iva ?? 0);
  if (c.ivaRetenido != null && total > 0 && c.ivaRetenido > total) {
    return { ok: false, error: "La retención no puede ser mayor que el total de la operación." };
  }

  const sb = await createClient();

  const base = {
    empresa_id: empresa,
    tipo: c.tipo,
    contraparte: c.contraparte.trim(),
    documento: c.documento.trim() || "—",
    monto: c.monto,
    base_imponible: c.baseImponible ?? null,
    iva: c.iva ?? null,
    iva_retenido: c.ivaRetenido ?? null,
    vence: c.vence,
    ...(c.emitida ? { emitida: c.emitida } : {}),
    nota: c.nota?.trim() || null,
    usuario_id: usuario.id,
  };
  const nuevas = {
    clase: c.clase ?? "factura", aplica_retencion: c.aplicaRetencion ?? true,
    // Solo si se indicó: sin indicar, la base lo toma de la nota o del cliente.
    ...(c.tipo === "cobrar" && c.vendedorExterno !== undefined
      ? { vendedor_externo: c.vendedorExterno?.trim() || null, vendedor_fijo: true } : {}),
  };

  // Se pide el id de vuelta: la imagen se guarda en una ruta que lo incluye,
  // asi que no se puede subir antes de que la cuenta exista.
  let { data, error } = await sb
    .from("cuentas").insert({ ...base, ...nuevas }).select("id").single();

  let sinMigrar = false;
  if (faltaColumna(error)) {
    sinMigrar = true;
    ({ data, error } = await sb.from("cuentas").insert(base).select("id").single());
  }
  if (error) return { ok: false, error: error.message };
  // El id va de vuelta: el importador lo usa para liquidar los créditos de Valery.
  const id = (data as { id: number }).id;

  if (!c.imagen) {
    return sinMigrar
      ? { ok: true, id, aviso: `La cuenta se creó, pero no se guardó su clase. ${AVISO_MIGRACION}` }
      : { ok: true, id };
  }

  if (sinMigrar) {
    // La cuenta ya existe: decirlo, y decir que la imagen se quedo fuera.
    return { ok: true, id, aviso: `La cuenta se creó, pero no se pudo guardar su imagen ni su clase. ${AVISO_MIGRACION}` };
  }

  const ext = c.imagen.name.split(".").pop()?.toLowerCase() || "jpg";
  const ruta = `${empresa}/cuenta-${id}/${Date.now()}.${ext}`;
  const { error: errSubida } = await sb.storage
    .from(BUCKET_COMPROBANTES)
    .upload(ruta, c.imagen, { contentType: c.imagen.type, upsert: false });

  if (errSubida) {
    // La cuenta ya quedo creada; borrarla por una imagen seria peor. Se avisa.
    return { ok: true, id, aviso: `La cuenta se creó, pero la imagen no subió: ${errSubida.message}` };
  }

  const { error: errRuta } = await sb.from("cuentas").update({ imagen_ruta: ruta }).eq("id", id);
  if (errRuta) {
    await sb.storage.from(BUCKET_COMPROBANTES).remove([ruta]);
    return { ok: true, id, aviso: "La cuenta se creó, pero la imagen no quedó enlazada." };
  }
  return { ok: true, id };
}

/**
 * Registra un abono.
 *
 * No se permite abonar más de lo que se debe: un saldo negativo no significa
 * nada y esconde un error de carga en vez de mostrarlo.
 */
export async function abonar(
  cuentaId: number,
  monto: number,
  metodo?: string,
  referencia?: string,
): Promise<{ ok: boolean; error?: string }> {
  const usuario = await getUsuarioSesion();
  if (!usuario) return { ok: false, error: "Sin sesión." };
  if (!(monto > 0)) return { ok: false, error: "El abono debe ser mayor que cero." };

  const sb = await createClient();
  const saldo = await saldoNetoDe(sb, cuentaId);
  if (saldo === null) return { ok: false, error: "No se encontró la cuenta." };
  if (monto > saldo + CASI_CERO) {
    return { ok: false, error: `El abono supera el saldo pendiente (${fmtUsd(saldo)}).` };
  }

  const { error } = await sb.from("abonos").insert({
    cuenta_id: cuentaId,
    monto,
    metodo: metodo?.trim() || null,
    referencia: referencia?.trim() || null,
    usuario_id: usuario.id,
  });

  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// HISTORIAL DE UNA CUENTA
//
// Pedido por Greeg: cada cuenta tiene que poder abrirse y contar su propia
// historia. Cuanto se abono, cuando, con que comprobante, cuanto queda, y si
// esta cerrada, quien la cerro y por que.
// ---------------------------------------------------------------------------

export type AbonoHist = {
  id: number;
  fecha: string;
  monto: number;
  metodo: string | null;
  referencia: string | null;
  imagenRuta: string | null;
};

export type CuentaDetalle = {
  id: number;
  tipo: TipoCuenta;
  clase: ClaseCuenta;
  contraparte: string;
  documento: string;
  monto: number;
  baseImponible: number | null;
  iva: number | null;
  ivaRetenido: number | null;
  aplicaRetencion: boolean;
  emitida: string;
  vence: string;
  nota: string | null;
  estado: EstadoCuenta;
  liquidadaEn: string | null;
  liquidadaComo: "abono" | "total" | null;
  liquidadaNota: string | null;
  abonos: AbonoHist[];
  abonado: number;
  saldo: number;
  /**
   * El total menos lo retenido. Es la plata que de verdad cambia de manos:
   * lo que se le entrega al proveedor si la cuenta es por pagar, o lo que
   * entra del cliente si es por cobrar -en ese caso el que retiene es el
   * cliente, y ese IVA se lo entera el al SENIAT, no tu-.
   */
  neto: number;
};

export async function detalleCuenta(id: number): Promise<CuentaDetalle | null> {
  const sb = await createClient();

  const BASE = "id, tipo, contraparte, documento, monto, base_imponible, iva, iva_retenido, emitida, vence, nota";
  const NUEVAS = "clase, aplica_retencion, estado, liquidada_en, liquidada_como, liquidada_nota";

  // eslint-disable-next-line prefer-const
  let { data: c, error } = await sb
    .from("cuentas").select(`${BASE}, ${NUEVAS}`).eq("id", id).maybeSingle();

  // 42703 = la columna no existe. Pasa mientras no se corra la migracion 21:
  // la pantalla tiene que poder verse igual, con los valores por defecto.
  if (error?.code === "42703") {
    ({ data: c, error } = await sb.from("cuentas").select(BASE).eq("id", id).maybeSingle());
  }

  if (error) throw new Error(`No se pudo leer la cuenta: ${error.message}`);
  if (!c) return null;

  const sinMigrar = !("clase" in c);

  const { data: ab } = await sb
    .from("abonos")
    .select("id, fecha, monto, metodo, referencia, imagen_ruta")
    .eq("cuenta_id", id)
    .order("fecha", { ascending: true })
    .order("id", { ascending: true });

  const abonos: AbonoHist[] = (ab ?? []).map((a) => ({
    id: a.id as number,
    fecha: a.fecha as string,
    monto: Number(a.monto),
    metodo: (a.metodo as string) ?? null,
    referencia: (a.referencia as string) ?? null,
    imagenRuta: (a.imagen_ruta as string) ?? null,
  }));

  const monto = Number(c.monto);
  const abonado = abonos.reduce((t, a) => t + a.monto, 0);
  const iva = c.iva === null ? null : Number(c.iva);
  // Si la cuenta trae retencion guardada se respeta: una cuenta vieja tiene
  // que seguir diciendo lo que se retuvo entonces, aunque cambie el porcentaje.
  const aplica = sinMigrar ? true : Boolean(c.aplica_retencion);
  const ret = c.iva_retenido != null ? Number(c.iva_retenido) : retencionDe(iva, aplica);

  return {
    id: c.id as number,
    tipo: c.tipo as TipoCuenta,
    clase: (c.clase as ClaseCuenta) ?? claseDeDocumento(c.documento as string),
    contraparte: c.contraparte as string,
    documento: c.documento as string,
    monto,
    baseImponible: c.base_imponible === null ? null : Number(c.base_imponible),
    iva,
    ivaRetenido: c.iva_retenido == null ? null : Number(c.iva_retenido),
    aplicaRetencion: aplica,
    emitida: c.emitida as string,
    vence: c.vence as string,
    nota: (c.nota as string) ?? null,
    estado: (c.estado as EstadoCuenta) ?? "abierta",
    liquidadaEn: (c.liquidada_en as string) ?? null,
    liquidadaComo: (c.liquidada_como as "abono" | "total") ?? null,
    liquidadaNota: (c.liquidada_nota as string) ?? null,
    abonos,
    abonado: redondear(abonado),
    // Neto menos abonado: lo que queda por pagarle. Coincide con lo que
    // validan abonar() y liquidarCuenta(), para que la pantalla y la base no
    // digan cosas distintas sobre la misma cuenta.
    saldo: redondear(monto - ret - abonado),
    neto: redondear(monto - ret),
  };
}

/** Corrige una cuenta ya cargada. Existe porque la gente se equivoca al teclear. */
export async function editarCuenta(
  id: number,
  c: {
    contraparte: string;
    documento: string;
    clase: ClaseCuenta;
    monto: number;
    baseImponible: number | null;
    iva: number | null;
    ivaRetenido: number | null;
    aplicaRetencion: boolean;
    emitida: string;
    vence: string;
    nota?: string | null;
  },
): Promise<{ ok: boolean; error?: string; aviso?: string }> {
  const usuario = await getUsuarioSesion();
  if (!usuario) return { ok: false, error: "Sin sesión." };
  if (!c.contraparte.trim()) return { ok: false, error: "Falta el nombre." };
  if (!(c.monto > 0)) return { ok: false, error: "El monto debe ser mayor que cero." };
  if (c.vence < c.emitida) return { ok: false, error: "No puede vencer antes de emitirse." };

  const sb = await createClient();

  // Bajar el monto por debajo de lo ya abonado dejaria un saldo negativo, que
  // no significa nada y esconde el error en vez de mostrarlo.
  const { data: saldo } = await sb
    .from("cuentas_saldo").select("abonado").eq("id", id).maybeSingle();
  const abonado = saldo ? Number(saldo.abonado) : 0;
  if (c.monto < abonado) {
    return { ok: false, error: `Ya se abonaron ${fmtUsd(abonado)}: el monto no puede ser menor.` };
  }

  const base = {
    contraparte: c.contraparte.trim(),
    documento: c.documento.trim() || "—",
    monto: c.monto,
    base_imponible: c.baseImponible,
    iva: c.iva,
    iva_retenido: c.ivaRetenido,
    emitida: c.emitida,
    vence: c.vence,
    ...(c.emitida ? { emitida: c.emitida } : {}),
    nota: c.nota?.trim() || null,
  };

  const { error } = await sb
    .from("cuentas")
    .update({ ...base, clase: c.clase, aplica_retencion: c.aplicaRetencion })
    .eq("id", id);

  if (!error) return { ok: true };
  if (!faltaColumna(error)) return { ok: false, error: error.message };

  // Sin la migracion se guarda todo lo demas, que es casi todo, y se DICE que
  // la clase y la retencion no se guardaron. Callarlo dejaria a alguien
  // creyendo que cambio algo que sigue igual.
  const { error: err2 } = await sb.from("cuentas").update(base).eq("id", id);
  if (err2) return { ok: false, error: err2.message };
  return { ok: true, aviso: `Se guardó todo menos la clase y la retención. ${AVISO_MIGRACION}` };
}

/**
 * Cierra una cuenta.
 *
 * `como` dice si se pago completo o si se cierra con un abono parcial: se
 * negocio, se condono, se cruzo con otra deuda. El saldo por si solo no sabe
 * eso, y por eso cerrar es una decision de una persona y queda firmada.
 */
export async function liquidarCuenta(
  id: number,
  como: "abono" | "total",
  nota?: string,
): Promise<{ ok: boolean; error?: string }> {
  const usuario = await getUsuarioSesion();
  if (!usuario) return { ok: false, error: "Sin sesión." };

  const sb = await createClient();
  const saldo = (await saldoNetoDe(sb, id)) ?? 0;

  if (como === "total" && saldo > CASI_CERO) {
    return { ok: false, error: `Todavía quedan ${fmtUsd(saldo)}. Ciérrala como abono parcial o registra el resto.` };
  }
  if (como === "abono" && !nota?.trim()) {
    // Cerrar debiendo pide explicacion: dentro de seis meses nadie se acuerda.
    return { ok: false, error: "Explica por qué se cierra con saldo pendiente." };
  }

  const { error } = await sb.from("cuentas").update({
    estado: "liquidada",
    liquidada_en: new Date().toISOString(),
    liquidada_por: usuario.id,
    liquidada_como: como,
    liquidada_nota: nota?.trim() || null,
  }).eq("id", id);

  if (error) {
    if (faltaColumna(error)) {
      return { ok: false, error: `Todavía no se pueden liquidar cuentas. ${AVISO_MIGRACION}` };
    }
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/** Vuelve a abrir una cuenta cerrada por error. */
export async function reabrirCuenta(id: number): Promise<{ ok: boolean; error?: string }> {
  const sb = await createClient();
  const { error } = await sb.from("cuentas").update({
    estado: "abierta", liquidada_en: null, liquidada_por: null,
    liquidada_como: null, liquidada_nota: null,
  }).eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// ABONO CON COMPROBANTE
//
// La imagen va a un bucket PRIVADO cuya ruta arranca con el id de empresa, asi
// que el RLS de Storage la separa igual que el resto. Se lee con una URL
// firmada de corta vida, nunca con un enlace publico: es un comprobante de pago
// con montos y nombres.
// ---------------------------------------------------------------------------

const BUCKET_COMPROBANTES = "comprobantes";

export async function abonarConComprobante(
  cuentaId: number,
  empresa: string,
  monto: number,
  opciones: { fecha?: string; metodo?: string; referencia?: string; imagen?: File | null },
): Promise<{ ok: boolean; error?: string }> {
  const usuario = await getUsuarioSesion();
  if (!usuario) return { ok: false, error: "Sin sesión." };
  if (!(monto > 0)) return { ok: false, error: "El abono debe ser mayor que cero." };

  const sb = await createClient();
  const saldo = await saldoNetoDe(sb, cuentaId);
  if (saldo === null) return { ok: false, error: "No se encontró la cuenta." };
  if (monto > saldo + CASI_CERO) {
    return { ok: false, error: `El abono supera el saldo pendiente (${fmtUsd(saldo)}).` };
  }

  if (opciones.imagen) {
    const { error: sinCol } = await sb.from("abonos").select("imagen_ruta").limit(1);
    if (faltaColumna(sinCol)) {
      // Se comprueba ANTES de subir: si se sube y despues falla el insert, el
      // archivo queda en el bucket sin nada que lo relacione con una cuenta.
      return {
        ok: false,
        error: `Todavía no se pueden guardar comprobantes. ${AVISO_MIGRACION} Puedes registrar el abono sin imagen.`,
      };
    }
  }

  let ruta: string | null = null;
  if (opciones.imagen) {
    const ext = opciones.imagen.name.split(".").pop()?.toLowerCase() || "jpg";
    ruta = `${empresa}/${cuentaId}/${Date.now()}.${ext}`;
    const { error: errSubida } = await sb.storage
      .from(BUCKET_COMPROBANTES)
      .upload(ruta, opciones.imagen, { contentType: opciones.imagen.type, upsert: false });
    if (errSubida) return { ok: false, error: `No se pudo subir el comprobante: ${errSubida.message}` };
  }

  const { error } = await sb.from("abonos").insert({
    cuenta_id: cuentaId,
    monto,
    fecha: opciones.fecha || undefined,
    metodo: opciones.metodo?.trim() || null,
    referencia: opciones.referencia?.trim() || null,
    imagen_ruta: ruta,
    usuario_id: usuario.id,
  });

  if (error) {
    // Si el abono no entro, la imagen sobra: dejarla crea un comprobante
    // huerfano que nadie va a poder relacionar con nada.
    if (ruta) await sb.storage.from(BUCKET_COMPROBANTES).remove([ruta]);
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/** URL firmada de corta vida. El bucket es privado: no hay enlace permanente. */
export async function urlComprobante(ruta: string): Promise<string | null> {
  const sb = await createClient();
  const { data } = await sb.storage.from(BUCKET_COMPROBANTES).createSignedUrl(ruta, 60 * 5);
  return data?.signedUrl ?? null;
}

// ---------------------------------------------------------------- vendedores externos (migración 36)

export type AsignacionCliente = { cliente: string; clave: string; vendedor: string };

/** Los clientes con vendedor externo asignado. Sin la migración 36, ninguno. */
export async function asignacionesClientes(empresa: string): Promise<AsignacionCliente[]> {
  const sb = await createClient();
  const { data, error } = await sb.from("cliente_vendedor").select("cliente, cliente_clave, vendedor_externo").eq("empresa_id", empresa);
  if (error) return [];
  return (data ?? []).map((a) => ({ cliente: a.cliente as string, clave: a.cliente_clave as string, vendedor: a.vendedor_externo as string }));
}

const sinMigracion36 = (e: { code?: string } | null) => e?.code === "PGRST202" || e?.code === "42883";

/** Asigna (o quita, con null) el vendedor de un cliente. Devuelve cuántas cuentas abiertas se movieron. */
export async function asignarVendedorCliente(empresa: string, cliente: string, vendedor: string | null, moverAbiertas: boolean):
  Promise<{ ok: true; movidas: number } | { ok: false; error: string }> {
  const sb = await createClient();
  const { data, error } = await sb.rpc("asignar_vendedor_cliente", {
    p_empresa: empresa, p_cliente: cliente, p_vendedor: vendedor?.trim() || null, p_mover_abiertas: moverAbiertas,
  });
  if (error) return { ok: false, error: sinMigracion36(error) ? "Falta correr la migración 36 en Supabase." : error.message };
  return { ok: true, movidas: Number(data) || 0 };
}

/**
 * Asigna el vendedor de un cliente y pasa a esa cartera SOLO las notas abiertas
 * elegidas; las demás se quedan donde estaban (migración 37). Devuelve cuántas pasaron.
 */
export async function asignarVendedorClienteNotas(empresa: string, cliente: string, vendedor: string | null, ids: number[]):
  Promise<{ ok: true; movidas: number } | { ok: false; error: string }> {
  const sb = await createClient();
  const { data, error } = await sb.rpc("asignar_vendedor_cliente_notas", {
    p_empresa: empresa, p_cliente: cliente, p_vendedor: vendedor?.trim() || null, p_ids: ids,
  });
  if (error) {
    if (sinMigracion36(error)) return { ok: false, error: "Falta correr la migración 37 en Supabase." };
    return { ok: false, error: error.message };
  }
  return { ok: true, movidas: Number(data) || 0 };
}

/** Marca el vendedor de una cuenta (null = cartera propia), o la devuelve a seguir al cliente. */
export async function asignarVendedorCuenta(id: number, vendedor: string | null, seguirAlCliente: boolean):
  Promise<{ ok: true; vendedor: string | null } | { ok: false; error: string }> {
  const sb = await createClient();
  const { data, error } = await sb.rpc("asignar_vendedor_cuenta", { p_id: id, p_vendedor: vendedor?.trim() || null, p_heredar: seguirAlCliente });
  if (error) return { ok: false, error: sinMigracion36(error) ? "Falta correr la migración 36 en Supabase." : error.message };
  return { ok: true, vendedor: (data as string | null) ?? null };
}

/**
 * El vendedor externo de un cliente, para proponerlo en la nota de entrega.
 * Lo lee el servidor: el vendedor del mostrador no ve la cartera.
 */
export async function vendedorDelCliente(empresa: string, cliente: string): Promise<string | null> {
  const u = await getUsuarioSesion();
  if (!u || !cliente.trim() || !puedeEntrarAEmpresa(u, empresa) || !(sesionPuede(u, "delivery-notes") || sesionPuede(u, "receivables"))) return null;
  const clave = cliente.trim().replace(/\s+/g, " ").toUpperCase();
  const { data } = await createAdminClient().from("cliente_vendedor").select("vendedor_externo")
    .eq("empresa_id", empresa).eq("cliente_clave", clave).maybeSingle();
  return (data?.vendedor_externo as string | undefined) ?? null;
}

/**
 * El cliente de una nota de entrega de Valery en la cartera por cobrar, para
 * pasarla a Cuentas por Cobrar desde Ventas (lib/finanzas/cliente-parecido.ts):
 *   · si ya se eligió antes a qué cliente va ese nombre de Valery, ese;
 *   · si el nombre coincide (sin signos ni «C.A.»), el nombre tal como está en
 *     la cartera (el que más se repite);
 *   · si no, `contraparte` es null y van los parecidos para que la persona
 *     elija (nunca se adivina). `elegido` es lo que eligió: un cliente de la
 *     cartera, o el nombre de Valery para abrirlo nuevo.
 * Con lo que debe hoy y sus documentos (para no anexar dos veces el mismo número).
 */
export async function clienteEnCartera(empresa: string, cliente: string, elegido?: string): Promise<
  | {
      ok: true; nombreValery: string; contraparte: string | null; como: "recordado" | "mismo_nombre" | "elegido" | "elegir";
      deuda: number; documentos: string[]; vendedor: string | null;
      parecidos: { contraparte: string; deuda: number }[]; clientes: string[];
    }
  | { ok: false; error: string }
> {
  const u = await getUsuarioSesion();
  if (!u || !puedeEntrarAEmpresa(u, empresa) || !sesionPuede(u, "receivables")) return { ok: false, error: "Pasar notas a Cuentas por Cobrar lo hace quien maneja la cartera." };
  const nombre = cliente.replace(/&amp;/g, "&").trim();
  const cuentas = await listarCuentas(empresa, "cobrar");
  // Un cliente = sus cuentas con el mismo nombre (sin signos ni «C.A.»); se muestra con el nombre que más se repite.
  const grupos = new Map<string, { veces: Map<string, number>; cuentas: Cuenta[] }>();
  for (const c of cuentas) {
    const k = clienteNormal(c.contraparte);
    if (!k) continue;
    const g = grupos.get(k) ?? { veces: new Map<string, number>(), cuentas: [] as Cuenta[] };
    g.veces.set(c.contraparte.trim(), (g.veces.get(c.contraparte.trim()) ?? 0) + 1);
    g.cuentas.push(c);
    grupos.set(k, g);
  }
  const nombreDe = (k: string) => [...grupos.get(k)!.veces].sort((a, b) => b[1] - a[1])[0][0];
  const deudaDe = (k: string) => aMonto(grupos.get(k)!.cuentas.reduce((a, c) => a + c.saldo, 0));
  const clientes = [...grupos.keys()].map(nombreDe).sort((a, b) => a.localeCompare(b, "es"));

  const recordado = clienteRecordado(nombre, cuentas.map((c) => ({ contraparte: c.contraparte, nota: c.nota, creada: String(c.id).padStart(12, "0") })));
  let como: "recordado" | "mismo_nombre" | "elegido" | "elegir";
  let clave: string | null;
  if (elegido !== undefined) { como = "elegido"; clave = clienteNormal(elegido); }
  else if (recordado && grupos.has(clienteNormal(recordado))) { como = "recordado"; clave = clienteNormal(recordado); }
  else if (grupos.has(clienteNormal(nombre))) { como = "mismo_nombre"; clave = clienteNormal(nombre); }
  else { como = "elegir"; clave = null; }

  const parecidos = como === "elegir"
    ? clientesParecidos(nombre, clientes).slice(0, 5).map((p) => ({ contraparte: p.contraparte, deuda: deudaDe(clienteNormal(p.contraparte)) }))
    : [];
  const enCartera = clave !== null && grupos.has(clave);
  // Elegir «cliente nuevo» es el nombre de Valery, sin deuda.
  const contraparte = clave === null ? null : enCartera ? nombreDe(clave) : (elegido ?? nombre).trim();
  return {
    ok: true, nombreValery: nombre, contraparte, como,
    deuda: enCartera ? deudaDe(clave!) : 0,
    documentos: enCartera ? grupos.get(clave!)!.cuentas.map((c) => c.documento) : [],
    vendedor: contraparte ? await vendedorDelCliente(empresa, contraparte) : null,
    parecidos, clientes,
  };
}

// ---------------------------------------------------------------- eliminar (migración 38)

/**
 * Elimina cuentas y sus abonos, sin dejar registro. Lo hacen el Owner o un
 * Administrador, si el Owner lo tiene habilitado; la base lo comprueba todo y
 * no deja borrar lo que está en una liquidación vigente. Después se borran sus
 * fotos del bucket.
 */
export async function eliminarCuentas(empresa: string, ids: number[]):
  Promise<{ ok: true; cuentas: number } | { ok: false; error: string }> {
  if (!ids.length) return { ok: false, error: "Elige al menos una cuenta." };
  const sb = await createClient();
  const { data, error } = await sb.rpc("eliminar_cuentas", { p_empresa: empresa, p_ids: ids });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") return { ok: false, error: "Falta correr la migración 38 en Supabase." };
    return { ok: false, error: error.message };
  }
  const r = (Array.isArray(data) ? data[0] : data) as { cuentas: number; rutas: string[] | null };
  const rutas = (r?.rutas ?? []).filter(Boolean);
  // Las fotos no tienen dueño ya: se borran con la llave del servidor (la base ya validó todo).
  if (rutas.length) await createAdminClient().storage.from("comprobantes").remove(rutas);
  return { ok: true, cuentas: Number(r?.cuentas) || 0 };
}
