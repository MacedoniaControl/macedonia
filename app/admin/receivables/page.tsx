"use client";

import { useEffect, useState } from "react";
import { PildoraPanel } from "@/components/ui/PildoraPanel";
import { CampoMonto } from "@/components/ui/CampoMonto";
import { parseMonto } from "@/lib/ux/monto";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EstadoDatos } from "@/components/ui/EstadoDatos";
import { FormularioCuenta } from "@/components/finanzas/FormularioCuenta";
import { ImportarCartera } from "@/components/finanzas/ImportarCartera";
import { useEmpresaActiva } from "@/lib/ux/use-empresa";
import { listarCuentas, abonar, asignacionesClientes, type Cuenta as CuentaDb, type CuentaDetalle } from "@/lib/finanzas/cuentas-db";
import { claveCliente, enCartera, porCartera, vendedoresEnCartera, type FiltroCartera } from "@/lib/finanzas/cartera-vendedores";
import { VendedorCliente, VendedorCuenta } from "@/components/finanzas/VendedorCartera";
import { BotonEliminar, BotonEliminarNota, EliminarCuentasDe, InterruptorEliminar, eliminarHabilitado } from "@/components/finanzas/EliminarCuentas";
import { leerConfig } from "@/lib/config/config-db";
import { FiltroClase } from "@/components/finanzas/FiltroClase";
import { CLASES, grupoDeClase } from "@/lib/finanzas/retencion";
import { DetalleCuenta } from "@/components/finanzas/DetalleCuenta";
import { EditarCuenta } from "@/components/finanzas/EditarCuenta";
import { Modal } from "@/components/ui/Modal";
import { useCarga } from "@/lib/ux/use-carga";
import { PageHeader } from "@/components/layout/PageHeader";
import { SectionCard } from "@/components/ui/SectionCard";
import { StatCard } from "@/components/ui/StatCard";
import { StatusBadge, type Tone } from "@/components/ui/StatusBadge";
import { AlertCard } from "@/components/ui/AlertCard";
import { Button } from "@/components/ui/Button";
import { fmtUsd, fmtUsdCentavos } from "@/lib/ux/format";
import { BotonDescargar } from "@/components/ui/BotonDescargar";
import { ReporteCobrarPdf } from "@/components/finanzas/ReporteCobrarPdf";
import { ProveedorExportar, useExportable } from "@/lib/ux/exportar";
import { fechaVista, textoCelda } from "@/lib/ux/tabla-export";
import { buscarEnCartera, agruparPorCliente, type ClienteCartera } from "@/lib/finanzas/cartera";
import { ariaOrden, gravedad, ordenar, siguienteOrden, type ClaveOrden, type Orden } from "@/lib/finanzas/orden-cartera";
import { SortableTh } from "@/components/ui/SortableTh";
import { Icon } from "@/components/ui/Icon";
import { LiquidarNotas } from "@/components/finanzas/LiquidarNotas";
import { DetalleLiquidacion, LiquidacionesDelCliente } from "@/components/finanzas/Liquidaciones";
import { descargarEstadoCuenta } from "@/lib/finanzas/estado-cuenta-pdf";
import { clientePorNombre } from "@/lib/directorio/directorio-db";
import type { EmpresaId } from "@/lib/ux/empresas";
import { listarLiquidaciones } from "@/lib/finanzas/liquidaciones-db";
import { Switch } from "@/components/ui/Switch";
import { useRol, puedeVerFinanzas } from "@/lib/ux/session";
import { CASI_CERO } from "@/lib/ux/decimales";
import { CarteraValery } from "@/components/valery/CarteraValery";

type Cuenta = { id: number; cliente: string; doc: string; monto: number; abonado: number; venc: string };



function estadoDe(saldo: number, dias: number): { label: string; tone: Tone } {
  if (saldo <= 0) return { label: "Pagado", tone: "ok" };
  if (dias < 0) return { label: `Vencido (${-dias}d)`, tone: "danger" };
  if (dias <= 8) return { label: `Por vencer (${dias}d)`, tone: "warn" };
  return { label: "Pendiente", tone: "info" };
}

/** El orden de los documentos de un cliente si no se elige otro: Estado ↓. */
const ORDEN_DOCUMENTOS: Orden = { clave: "estado", dir: "desc" };

const inputClass = "sumi-campo";
/** El mismo cliente escrito con espacios o mayúsculas distintas (la misma regla que agrupa la cartera). */
const mismoCliente = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toUpperCase() === b.trim().replace(/\s+/g, " ").toUpperCase();

// «Descargar» baja la cartera tal como se ve, con su filtro de clase.
export default function ReceivablesPage() {
  return <ProveedorExportar><CuentasPorCobrar /></ProveedorExportar>;
}

function CuentasPorCobrar() {
  const empresaKey = useEmpresaActiva();
  // Las cuentas viven en la base y el saldo lo calcula la vista sumando abonos.
  const [recarga, setRecarga] = useState(0);
  const carga = useCarga(`${empresaKey}:${recarga}`, () => listarCuentas(empresaKey, "cobrar"));
  const cuentas: CuentaDb[] = carga.datos ?? [];
  const [docSel, setDocSel] = useState("");
  // Texto, no numero: parseMonto decide que significa.
  const [abono, setAbono] = useState("");
  // El exito NO puede vivir dentro del panel: el panel se cierra encima.
  const [exito, setExito] = useState("");
  const [abierta, setAbierta] = useState<number | null>(null);
  const [editando, setEditando] = useState<CuentaDetalle | null>(null);
  const [filtroClase, setFiltroClase] = useState<string>("todas");
  const [msg, setMsg] = useState("");
  // Liquidar varias notas de un cliente con un solo pago: solo Owner y Administrador.
  const { rol } = useRol();
  const gerencia = puedeVerFinanzas(rol);
  const [liquidar, setLiquidar] = useState<string | null>(null);
  // Al liquidar UNA nota desde su detalle: esa nota y lo que ya se escribió del pago.
  const [liquidarDesde, setLiquidarDesde] = useState<{ ids: number[]; pago: { fecha: string; metodo: string; referencia: string; monto?: number } } | null>(null);
  // Anexar: una nota nueva que amplía la deuda del cliente, desde su fila.
  const [anexar, setAnexar] = useState<{ cliente: string; deuda: number } | null>(null);
  // Las dos carteras: la propia y la de vendedores externos (migración 36).
  const [cartera, setCartera] = useState<FiltroCartera>("todas");
  const [vendedorSel, setVendedorSel] = useState("");
  const asig = useCarga(`asig:${empresaKey}:${recarga}`, () => asignacionesClientes(empresaKey));
  const vendedorDe = new Map((asig.datos ?? []).map((a) => [a.clave, a.vendedor]));
  const vendedores = vendedoresEnCartera(cuentas, asig.datos ?? []);
  const [vendCliente, setVendCliente] = useState<string | null>(null);
  const [vendCuenta, setVendCuenta] = useState<CuentaDb | null>(null);
  const empresaNombre = empresaKey === "sudematin" ? "Sudematin" : "Sumigases";
  // «Eliminar»: Owner y Administrador, mientras el Owner lo tenga habilitado (migración 38).
  const cfg = useCarga(`cfg:${empresaKey}:${recarga}`, () => leerConfig(empresaKey));
  const habilitadoEliminar = eliminarHabilitado(cfg.datos);
  const puedeEliminar = gerencia && habilitadoEliminar && !!cfg.datos;
  const [eliminar, setEliminar] = useState<string | null>(null);
  // Eliminar UNA nota desde su fila en la cartera.
  const [eliminarNota, setEliminarNota] = useState<CuentaDb | null>(null);
  // Cada cliente desplegado muestra sus pendientes; con el interruptor, también las pagadas.
  const [conPagadas, setConPagadas] = useState<Set<string>>(new Set());
  const [vista, setVista] = useState<"macedonia" | "valery">("macedonia");
  // El orden de los documentos dentro de cada cliente. Por defecto, Estado ↓:
  // vencidas arriba (la más vieja primero), luego por vencer y pendientes por
  // fecha, y las pagadas al final. La cabecera ordena los clientes.
  const [ordenDe, setOrdenDe] = useState<Map<string, Orden>>(new Map());
  // La cabecera de las notas dentro de una cuenta: ordena SUS notas (lo mismo que «Ordenar»).
  const COLUMNAS_NOTAS: { label: string; clave: ClaveOrden; align: "left" | "right"; cls?: string }[] = [
    { label: "Documento", clave: "nombre", align: "left", cls: "pl-8" }, { label: "Clase", clave: "documentos", align: "left" },
    { label: "Saldo", clave: "saldo", align: "right" }, { label: "Emisión", clave: "emision", align: "left" },
    { label: "Vence", clave: "vence", align: "left" }, { label: "Estado", clave: "estado", align: "left" },
  ];
  const cabeceraNotas = (contraparte: string, od: Orden) => (
    <tr className="bg-surface-2/60 text-[11px] uppercase tracking-wide text-muted">
      {COLUMNAS_NOTAS.map((col) => (
        <SortableTh key={col.clave} label={col.label} sortKey={col.clave} align={col.align} className={col.cls} compacto
          ariaSort={(k) => ariaOrden(od, k)} onSort={() => setOrdenDe((m) => new Map(m).set(contraparte, siguienteOrden(od, col.clave)))} />
      ))}
    </tr>
  );

  const verPagadas = (cli: string, v: boolean) => setConPagadas((s) => { const n = new Set(s); if (v) n.add(cli); else n.delete(cli); return n; });
  // Las liquidaciones, por cliente: el historial de pagos de cada uno.
  const liq = useCarga(`liq:cobrar:${empresaKey}:${recarga}`, () => listarLiquidaciones(empresaKey, "cobrar", 1000));
  const liquidacionesDe = (cli: string) => (liq.datos ?? []).filter((l) => claveCliente(l.contraparte) === claveCliente(cli));
  // Las notas pagadas con una liquidación vigente se ven DENTRO de ella, no
  // repetidas como «Pagada» en la lista del cliente.
  // En qué liquidación se pagó cada nota (para el estado de cuenta en PDF).
  const lqDeCuenta = new Map((liq.datos ?? []).filter((l) => !l.anuladaEn).flatMap((l) => l.documentos.filter((d) => d.saldada).map((d) => [d.cuentaId, l.numero] as const)));
  // Las cuentas que están en una liquidación activa (saldadas o con el restante): no se eliminan.
  const lqActivaDe = new Map((liq.datos ?? []).filter((l) => !l.anuladaEn).flatMap((l) => l.documentos.map((d) => [d.cuentaId, l.numero] as const)));
  // La liquidación abierta para anularla (desde el aviso de «Eliminar»).
  const [anularLq, setAnularLq] = useState<string | null>(null);
  const lqParaAnular = anularLq ? (liq.datos ?? []).find((l) => l.numero === anularLq) ?? null : null;
  const [descargando, setDescargando] = useState<string | null>(null);
  async function pdfCliente(g: ClienteCartera<CuentaDb>, conPag: boolean) {
    setDescargando(g.cliente);
    try {
      const filas = g.cuentas
        .filter((c) => conPag || !(c.estado === "liquidada" || c.saldo <= CASI_CERO))
        .map((c) => {
          const pagada = c.estado === "liquidada" || c.saldo <= CASI_CERO;
          const lq = lqDeCuenta.get(c.id);
          return {
            documento: c.documento, clase: nombreClase(c.clase), emitida: c.emitida, vence: c.vence,
            monto: c.monto, saldo: pagada ? 0 : c.saldo, estado: pagada ? (lq ? `Pagada · ${lq}` : "Pagada") : estadoDe(c.saldo, c.dias).label,
          };
        });
      const ficha = await clientePorNombre(g.cliente).catch(() => null);
      await descargarEstadoCuenta({
        empresa: empresaKey as EmpresaId,
        emitido: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Caracas" }).format(new Date()),
        cliente: { nombre: g.cliente, rif: ficha?.rif, telefonos: ficha?.telefonos, direccion: [ficha?.direccion, ficha?.ciudad].filter(Boolean).join(", ") || null },
        filas, conPagadas: conPag,
      });
    } catch (e) {
      setMsg(`ERR:No se pudo generar el PDF: ${e instanceof Error ? e.message : "error"}`);
    } finally { setDescargando(null); }
  }
  const enLiquidacion = new Set((liq.datos ?? []).filter((l) => !l.anuladaEn).flatMap((l) => l.documentos.filter((d) => d.saldada).map((d) => d.cuentaId)));

  async function registrarAbono(): Promise<boolean> {
    setMsg("");
    const a = parseMonto(abono);
    const c = cuentas.find((x) => x.documento === docSel);
    if (!c) { setMsg("ERR:Selecciona un documento."); return false; }
    if (a === null) { setMsg("ERR:No se entiende ese monto. Ejemplo: 1.500,50"); return false; }
    if (a <= 0) { setMsg("ERR:Ingresa un abono mayor a 0."); return false; }

    // El pago que completa una nota de entrega es una liquidación (migración 40):
    // se abre «Liquidar Notas» con esa nota marcada.
    if (c.clase === "nota_entrega" && a >= c.saldoNeto - CASI_CERO) {
      setAbono(""); setDocSel(""); setExito("");
      setLiquidarDesde({ ids: [c.id], pago: { fecha: new Date().toISOString().slice(0, 10), metodo: "", referencia: "", monto: a } });
      setLiquidar(c.contraparte);
      return true;
    }
    // La base vuelve a comprobar que el abono no supere el saldo: dos personas
    // abonando a la vez podrian pasarse si solo se validara aqui.
    const r = await abonar(c.id, a);
    if (!r.ok) { setMsg(`ERR:${r.error}`); return false; }

    setRecarga((n) => n + 1);
    setExito(`Abono de ${fmtUsd(a)} aplicado a ${docSel}.`);
    setAbono("");
    setDocSel("");
    return true;
  }

  // Vive dentro de la pildora, no en una columna fija: se abona de a ratos y
  // la cartera es lo que se mira todo el dia.
  //
  // Es una FUNCION que devuelve JSX, no un componente. Definir un componente
  // dentro de otro lo convierte en un tipo nuevo en cada render: React lo
  // remonta y el input pierde el foco a cada tecla.
  const panelAbono = (cerrar: () => void) => (
    <div className="space-y-3">
      <p className="text-sm font-semibold text-text">Registrar abono</p>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted">Documento</span>
        <select className={inputClass} value={docSel} onChange={(e) => setDocSel(e.target.value)}>
          <option value="">Elige un documento…</option>
          {conSaldo.filter((c) => c.saldo > 0).map((c) => (
            <option key={c.documento} value={c.documento}>
              {c.documento} · {c.contraparte} · saldo {fmtUsd(c.saldo)}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted">Abono (USD)</span>
        {/* Vacío en vez de 0: con el 0 puesto, teclear 2500 daba "02500". */}
        <CampoMonto etiqueta="Abono" valor={abono} onChange={setAbono} />
      </label>
      {msg && (
        <p role="alert" className={`rounded-xl px-3 py-2 text-sm ${msg.startsWith("ERR:") ? "bg-danger/10 text-danger" : "bg-ok/10 text-ok"}`}>
          {msg.replace("ERR:", "")}
        </p>
      )}
      <div className="flex gap-2">
        {/* Se confirma porque mueve dinero y no se deshace, y porque el panel
            se cierra con un toque afuera: es facil pulsar de mas. El resumen
            repite el documento y el monto, que es lo unico que hay que
            verificar antes de que quede asentado. */}
        <ConfirmDialog
          title="¿Registrar el abono?"
          message={`${fmtUsd(parseMonto(abono) ?? 0)} a ${docSel || "(sin documento)"}. Queda asentado y no se puede deshacer.`}
          confirmLabel="Sí, registrar"
          onConfirm={async () => { if (await registrarAbono()) cerrar(); }}
          trigger={(abrir) => (
            <Button icon="cash" className="flex-1"
              onClick={() => {
                // Se valida antes de abrir: confirmar y recien ahi enterarse de
                // que falta el documento es peor que no confirmar.
                setMsg("");
                if (!docSel) return setMsg("ERR:Selecciona un documento.");
                const a = parseMonto(abono);
                if (a === null) return setMsg("ERR:No se entiende ese monto. Ejemplo: 1.500,50");
                if (a <= 0) return setMsg("ERR:Ingresa un abono mayor a 0.");
                abrir();
              }}>Registrar abono</Button>
          )}
        />
        <Button variant="secondary" onClick={cerrar}>Cancelar</Button>
      </div>
    </div>
  );

    // saldo y dias los calcula la BASE. La version anterior usaba una fecha de
  // "hoy" escrita a mano (23/06/2026) que quedo congelada: una cuenta vencida
  // hace dos meses se mostraba al dia.
  const deClase = cuentas.filter((c) => filtroClase === "todas" || grupoDeClase(c.clase) === filtroClase);
  const conSaldo = deClase.filter((c) => enCartera(c, cartera, vendedorSel));
  // Cada cartera por separado, en su propio recuadro del Resumen: la propia y cada vendedor externo.
  const carteras = porCartera(deClase, empresaNombre);
  const elegida = (id: string, externa: boolean) =>
    externa ? cartera === "externos" && vendedorSel === id : cartera === "propia";
  const enFoco = cartera === "todas" ? "Consolidado: todas las carteras" : cartera === "propia" ? `Cartera propia de ${empresaNombre}`
    : vendedorSel ? `Cartera de ${vendedorSel}` : "Vendedores externos";

  // Cuantas hay de cada clase: no se ofrece un filtro que deja la tabla vacia,
  // porque parece que el sistema perdio datos.
  // Se cuenta por GRUPO, no por clase: la pestaña «Nota de entrega» tiene que
  // decir cuantas cuentas va a mostrar, y muestra tambien las de debito.
  const porClase = cuentas.reduce<Record<string, number>>(
    (a, c) => { const g = grupoDeClase(c.clase); return { ...a, [g]: (a[g] ?? 0) + 1 }; }, {});
  const totalSaldo = conSaldo.reduce((a, c) => a + c.saldo, 0);
  const vencido = conSaldo.filter((c) => c.saldo > 0 && c.dias < 0).reduce((a, c) => a + c.saldo, 0);
  const porVencer = conSaldo.filter((c) => c.saldo > 0 && c.dias >= 0 && c.dias <= 8).reduce((a, c) => a + c.saldo, 0);
  const nVencidas = conSaldo.filter((c) => c.saldo > 0 && c.dias < 0).length;

  // La cartera por cliente: una fila con lo que debe, y sus documentos adentro.
  const [buscaCliente, setBuscaCliente] = useState("");
  // «?buscar=» y «?abrir=» llegan desde el Directorio: se busca ese nombre y,
  // si viene, se abre esa cuenta.
  useEffect(() => {
    const u = new URLSearchParams(window.location.search);
    const b = u.get("buscar"), id = Number(u.get("abrir"));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- se lee la URL una sola vez al entrar
    if (b) setBuscaCliente(b);
    if (Number.isInteger(id) && id > 0) setAbierta(id);
  }, []);
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const clientes = agruparPorCliente(conSaldo);
  const tc = buscaCliente.trim().toLowerCase();
  // Se ordena tocando la cabecera; sin tocar, primero quien más debe.
  const [orden, setOrden] = useState<Orden>(null);
  // La emisión del cliente: la de su nota abierta más vieja (la deuda viene desde ahí).
  const emisionCliente = (g: ClienteCartera<CuentaDb>) =>
    g.cuentas.filter((c) => c.estado === "abierta" && c.saldo > CASI_CERO).map((c) => c.emitida).sort()[0] ?? null;
  const valorCliente = (g: ClienteCartera<CuentaDb>, k: ClaveOrden) =>
    k === "nombre" ? g.cliente : k === "documentos" ? g.documentos : k === "monto" ? g.monto : k === "saldo" ? g.saldo
    : k === "emision" ? emisionCliente(g)
    : k === "vence" ? g.masVieja?.vence ?? null : g.masVieja ? gravedad(g.saldo, g.masVieja.dias) : null;
  const valorCuenta = (c: CuentaDb, k: ClaveOrden) =>
    k === "nombre" ? c.documento : k === "documentos" ? CLASES.find((x) => x.id === c.clase)?.label ?? c.clase
    : k === "monto" ? c.monto : k === "saldo" ? c.saldo : k === "emision" ? c.emitida : k === "vence" ? c.vence
    : k === "estado" ? gravedad(c.saldo, c.dias, c.estado === "liquidada") : null;
  // Por nombre o por el código de una nota: el cliente que la tiene se abre solo con esa nota.
  const busqueda = new Map(clientes.map((g) => [g.cliente, buscarEnCartera(g, buscaCliente)] as const));
  const porCodigo = (cliente: string) => { const b = busqueda.get(cliente); return !!b && b.docs.size > 0; };
  const clientesVisibles = ordenar(clientes.filter((g) => busqueda.get(g.cliente)?.visible), orden, valorCliente)
    .map((g) => ({ ...g, cuentas: ordenar(g.cuentas, ordenDe.get(g.cliente) ?? ORDEN_DOCUMENTOS, valorCuenta) }));
  const thOrden = (label: string, clave: ClaveOrden, align: "left" | "right" = "left") => (
    <SortableTh label={label} sortKey={clave} align={align} ariaSort={(k) => ariaOrden(orden, k)} onSort={() => setOrden((o) => siguienteOrden(o, clave))} />
  );
  const alternar = (k: string) => setAbiertos((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const todosAbiertos = clientesVisibles.length > 0 && clientesVisibles.every((g) => abiertos.has(g.cliente));
  const nombreClase = (id: string) => CLASES.find((x) => x.id === id)?.label ?? id;
  const resumenClases = (pc: Record<string, number>) =>
    Object.entries(pc).map(([k, v]) => `${v} ${k === "nota_entrega" ? "NE" : nombreClase(k).toLowerCase()}`).join(" · ");

  useExportable(() => ({
    modulo: "",
    seccion: "Cuentas por Cobrar",
    titulo: "Cuentas por Cobrar",
    detalle: [
      filtroClase === "todas" ? "Todas las clases" : `Clase: ${CLASES.find((x) => x.id === filtroClase)?.label ?? filtroClase}`,
      cartera === "todas" ? "Cartera: consolidado" : cartera === "propia" ? `Cartera propia de ${empresaNombre}` : `Vendedores externos${vendedorSel ? `: ${vendedorSel}` : ""}`,
      `Por cobrar ${textoCelda(totalSaldo, "usd")} · Vencido ${textoCelda(vencido, "usd")} · Por vencer ${textoCelda(porVencer, "usd")}`,
      `${clientesVisibles.length} cliente(s)${tc ? ` · búsqueda «${buscaCliente.trim()}»` : ""}`,
    ],
    columnas: [
      { titulo: "Cliente" }, { titulo: "Documento", tipo: "codigo" }, { titulo: "Clase" }, { titulo: "Monto", tipo: "usd" },
      { titulo: "Abonado", tipo: "usd" }, { titulo: "Saldo", tipo: "usd" }, { titulo: "Vence", tipo: "fecha" }, { titulo: "Estado" },
      { titulo: "Vendedor" },
    ],
    // Por cliente: sus documentos y, al final de cada uno, lo que debe en total.
    filas: clientesVisibles.flatMap((g) => [
      ...g.cuentas.map((c) => [
        c.contraparte, c.documento, CLASES.find((x) => x.id === c.clase)?.label ?? null, c.monto, c.abonado, c.saldo, c.vence,
        c.estado === "liquidada" ? "Liquidada" : estadoDe(c.saldo, c.dias).label,
        c.vendedorExterno ?? `Propia (${empresaNombre})`,
      ]),
      [`Total ${g.cliente}`, `${g.documentos} documento(s)`, null, g.monto, g.abonado, g.saldo, null,
       g.masVieja && g.masVieja.dias < 0 ? `Vencido ${textoCelda(g.vencido, "usd")}` : null, vendedorDe.get(claveCliente(g.cliente)) ?? null],
    ]),
    totales: [
      `Total · ${clientesVisibles.length} cliente(s)`, `${clientesVisibles.reduce((a, g) => a + g.documentos, 0)} documento(s)`, "",
      clientesVisibles.reduce((a, g) => a + g.monto, 0), clientesVisibles.reduce((a, g) => a + g.abonado, 0),
      clientesVisibles.reduce((a, g) => a + g.saldo, 0), "", "", "",
    ],
    nota: "Montos en USD. El saldo es el monto menos lo abonado.",
  }));

  // La cartera de Valery, leída por el Puente: solo para mirar (CarteraValery).
  // Owner y Administrador, los mismos a quienes la base les da esa lectura.
  const pestanas = gerencia && (
    <div className="sumi-tabs mb-4 rounded-xl border border-border bg-surface p-1" role="tablist" aria-label="Cartera">
      {([["macedonia", "Macedonia"], ["valery", "En Valery"]] as const).map(([k, l]) => (
        <button key={k} type="button" role="tab" aria-selected={vista === k} onClick={() => setVista(k)}
          className={`min-h-11 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${vista === k ? "bg-brand-strong text-white" : "text-muted hover:bg-surface-2 hover:text-text"}`}>{l}</button>
      ))}
    </div>
  );
  if (gerencia && vista === "valery") {
    return (
      <>
        <PageHeader title="Cuentas por Cobrar" breadcrumbs={[{ label: "Finanzas" }, { label: "Cuentas por Cobrar" }]} />
        {pestanas}
        <CarteraValery empresa={empresaKey} tipo="cxc" />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Cuentas por Cobrar"
        breadcrumbs={[{ label: "Finanzas" }, { label: "Cuentas por Cobrar" }]}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <PildoraPanel etiqueta="Nueva cuenta" icono="plus">
              {(cerrar) => (
                <FormularioCuenta tipo="cobrar" empresa={empresaKey} vendedores={vendedores}
                  onCreada={() => setRecarga((n) => n + 1)} onCerrar={cerrar} />
              )}
            </PildoraPanel>
            <ImportarCartera tipo="cobrar" empresa={empresaKey} vendedores={vendedores} onImportada={() => setRecarga((n) => n + 1)} />
            <PildoraPanel etiqueta="Registrar abono" icono="cash">
              {(cerrar) => panelAbono(cerrar)}
            </PildoraPanel>
            {gerencia && (
              <Button variant="secondary" icon="check" onClick={() => { setExito(""); setLiquidar(""); }}>Liquidar notas</Button>
            )}
            {rol === "owner" && cfg.datos && (
              <InterruptorEliminar empresa={empresaKey} habilitado={habilitadoEliminar}
                onCambio={(t) => { setExito(t); setRecarga((n) => n + 1); }} />
            )}
            <ReporteCobrarPdf empresa={empresaKey} cuentas={conSaldo} detalle={[
              filtroClase === "todas" ? "Todas las clases" : `Clase: ${CLASES.find((x) => x.id === filtroClase)?.label ?? filtroClase}`,
              cartera === "todas" ? "Cartera: consolidado" : cartera === "propia" ? `Cartera propia de ${empresaNombre}` : `Vendedores externos${vendedorSel ? `: ${vendedorSel}` : ""}`,
            ]} />
            <BotonDescargar empresa={empresaKey} />
          </div>
        }
      />
      {pestanas}

      {exito && (
        <p role="status" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-ok/30 bg-ok/10 px-3 py-2 text-sm text-ok">
          {exito}
          <button type="button" className="text-xs underline-offset-2 hover:underline" onClick={() => setExito("")}>Cerrar</button>
        </p>
      )}

      <FiltroClase conteo={porClase} total={cuentas.length}
        valor={filtroClase} onCambio={setFiltroClase} />

      <SectionCard title="Resumen de Cartera" description={enFoco}>
        {/* Las dos carteras. Con «Vendedores Externos», cada vendedor por separado. */}
        <div className="mb-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Cartera">
          {([["todas", "Consolidado"], ["propia", empresaNombre], ["externos", "Vendedores Externos"]] as const).map(([id, label]) => {
            const n = deClase.filter((c) => enCartera(c, id)).length;
            return (
              <button key={id} type="button" aria-pressed={cartera === id} onClick={() => { setCartera(id); setVendedorSel(""); }}
                className={`min-h-9 rounded-full border px-3 text-xs font-medium transition-colors ${cartera === id ? "border-brand-strong bg-brand-soft text-brand" : "border-border bg-surface text-muted hover:bg-surface-2 hover:text-text"}`}>
                {label} ({n})
              </button>
            );
          })}
          {cartera === "externos" && vendedores.length > 1 && (
            <select aria-label="Vendedor externo" className="sumi-campo sumi-campo--auto ml-1 h-9 text-xs" value={vendedorSel} onChange={(e) => setVendedorSel(e.target.value)}>
              <option value="">Todos los vendedores</option>
              {vendedores.map((v) => <option key={v} value={v}>{v}</option>)}
            </select>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Total por Cobrar" value={fmtUsd(totalSaldo)} accent />
          <StatCard label="Vencido" value={fmtUsd(vencido)} />
          <StatCard label="Por Vencer (≤8d)" value={fmtUsd(porVencer)} />
          <StatCard label="Cuentas Vencidas" value={String(nVencidas)} />
        </div>

        {/* Cada cartera en su recuadro, con sus números completos. Tocar uno filtra la cartera. */}
        {carteras.length > 1 && (
          <div className="mt-4 border-t border-border pt-4">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Por cartera</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {carteras.map((k) => {
                const activa = elegida(k.id, k.externa);
                return (
                  <button key={k.id} type="button" aria-pressed={activa}
                    onClick={() => {
                      if (activa) { setCartera("todas"); setVendedorSel(""); }
                      else if (k.externa) { setCartera("externos"); setVendedorSel(k.id); }
                      else { setCartera("propia"); setVendedorSel(""); }
                    }}
                    className={`rounded-xl border p-4 text-left transition ${activa ? "border-brand-strong bg-brand-soft" : "border-border bg-surface-2 hover:border-border-strong"}`}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-text">{k.nombre}</span>
                        <span className="block text-[11px] text-muted">{k.externa ? "Vendedor externo" : "Cartera propia"} · {k.clientes} cliente(s) · {k.cuentas} cuenta(s)</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted">{k.parte.toLocaleString("es-VE")} %</span>
                    </span>
                    <span className="mt-2 block text-xl font-semibold tabular-nums text-text">{fmtUsd(k.resumen.total)}</span>
                    <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-border" aria-hidden>
                      <span className={`block h-full rounded-full ${k.externa ? "bg-info" : "bg-brand"}`} style={{ width: `${Math.min(100, Math.max(0, k.parte))}%` }} />
                    </span>
                    <span className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <span><span className="block text-muted">Vencido</span><b className="tabular-nums text-danger">{fmtUsd(k.resumen.vencido)}</b></span>
                      <span><span className="block text-muted">Por vencer</span><b className="tabular-nums text-text">{fmtUsd(k.resumen.porVencer)}</b></span>
                      <span><span className="block text-muted">Vencidas</span><b className="tabular-nums text-text">{k.resumen.vencidas}</b></span>
                    </span>
                  </button>
                );
              })}
              {/* La suma de todas las carteras: tocarlo vuelve al consolidado. */}
              {(() => {
                const activa = cartera === "todas";
                const t = carteras.reduce((a, k) => ({
                  total: a.total + k.resumen.total, vencido: a.vencido + k.resumen.vencido, porVencer: a.porVencer + k.resumen.porVencer,
                  vencidas: a.vencidas + k.resumen.vencidas, clientes: a.clientes + k.clientes, cuentas: a.cuentas + k.cuentas,
                }), { total: 0, vencido: 0, porVencer: 0, vencidas: 0, clientes: 0, cuentas: 0 });
                return (
                  <button type="button" aria-pressed={activa} onClick={() => { setCartera("todas"); setVendedorSel(""); }}
                    className={`rounded-xl border p-4 text-left transition ${activa ? "border-brand-strong bg-brand-soft" : "border-border bg-surface-2 hover:border-border-strong"}`}>
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-semibold text-text">Consolidado</span>
                        <span className="block text-[11px] text-muted">{carteras.length} carteras · {t.clientes} cliente(s) · {t.cuentas} cuenta(s)</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted">100 %</span>
                    </span>
                    <span className="mt-2 block text-xl font-semibold tabular-nums text-text">{fmtUsd(t.total)}</span>
                    <span className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-border" aria-hidden>
                      {carteras.map((k) => (
                        <span key={k.id} className={`block h-full ${k.externa ? "bg-info" : "bg-brand"} border-r border-surface last:border-r-0`} style={{ width: `${Math.max(0, k.parte)}%` }} />
                      ))}
                    </span>
                    <span className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <span><span className="block text-muted">Vencido</span><b className="tabular-nums text-danger">{fmtUsd(t.vencido)}</b></span>
                      <span><span className="block text-muted">Por vencer</span><b className="tabular-nums text-text">{fmtUsd(t.porVencer)}</b></span>
                      <span><span className="block text-muted">Vencidas</span><b className="tabular-nums text-text">{t.vencidas}</b></span>
                    </span>
                  </button>
                );
              })()}
            </div>
          </div>
        )}
      </SectionCard>

      {nVencidas > 0 && (
        <div className="mt-4">
          <AlertCard tone="danger" titulo="Cartera Vencida"
            mensaje={`${nVencidas} cuenta(s) vencida(s) por ${fmtUsd(vencido)}. La venta a un cliente moroso requiere aprobación.`} />
        </div>
      )}

      <div className="mt-6">
      <SectionCard title="Cartera" description="Lo que debe cada cliente. Toca un cliente para ver sus documentos.">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <input type="search" className="sumi-campo sumi-campo--auto min-w-[12rem] flex-1 sm:max-w-sm" placeholder="Buscar cliente o nota (NE-8734)"
              aria-label="Buscar cliente o nota por su código" value={buscaCliente} onChange={(e) => setBuscaCliente(e.target.value)} />
            <Button variant="ghost" onClick={() => setAbiertos(todosAbiertos ? new Set() : new Set(clientesVisibles.map((g) => g.cliente)))}>
              {todosAbiertos ? "Contraer todos" : "Desplegar todos"}
            </Button>
            <span className="text-xs text-muted">{clientesVisibles.length} cliente(s)</span>
          </div>
          <EstadoDatos
            cargando={carga.cargando}
            error={carga.error}
            vacio={clientesVisibles.length === 0}
            tituloVacio={tc ? "Nada coincide" : "Sin Cuentas por Cobrar"}
            mensajeVacio={
              tc ? `No hay clientes ni notas con «${buscaCliente.trim()}».`
                : filtroClase === "todas"
                ? "Nadie debe nada todavía. Carga una con «Nueva cuenta» o importa la cartera."
                : `No hay ninguna cuenta de esa clase. Hay ${cuentas.length} en total: toca «Todas».`
            }
          >
            <div className="sumi-scroll max-w-full overflow-x-auto">
            <table className="w-full min-w-[680px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted">
                <tr className="border-b border-border">
                  {thOrden("Cliente", "nombre")}
                  {thOrden("Documentos", "documentos")}
                  {thOrden("Saldo", "saldo", "right")}
                  {thOrden("Emisión", "emision")}
                  {thOrden("Vence", "vence")}
                  {thOrden("Estado", "estado")}
                </tr>
              </thead>
              {clientesVisibles.map((g) => {
                const abierto = abiertos.has(g.cliente) || porCodigo(g.cliente);
                const eg = g.masVieja ? estadoDe(g.saldo, g.masVieja.dias) : { label: "Pagado", tone: "ok" as Tone };
                return (
                  <tbody key={g.cliente} className="border-b border-border">
                    <tr onClick={() => alternar(g.cliente)} tabIndex={0} aria-expanded={abierto}
                      onKeyDown={(ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); alternar(g.cliente); } }}
                      className="cursor-pointer bg-surface hover:bg-surface-2">
                      <td className="py-3 pr-3">
                        <span className="flex items-center gap-2">
                          <span className={`text-muted transition ${abierto ? "rotate-90" : ""}`} aria-hidden><Icon name="chevronRight" size={14} /></span>
                          <b className="font-semibold text-text">{g.cliente}</b>
                          {(() => {
                            const v = vendedorDe.get(claveCliente(g.cliente));
                            const cls = "rounded-full px-2 py-0.5 text-[11px] font-medium";
                            if (!v && !gerencia) return null;
                            return gerencia ? (
                              <button type="button" title="Cambiar el vendedor del cliente"
                                className={`${cls} ${v ? "bg-info/10 text-info hover:bg-info/20" : "border border-dashed border-border-strong text-muted hover:text-text"}`}
                                onClick={(ev) => { ev.stopPropagation(); setExito(""); setVendCliente(g.cliente); }}>
                                {v ?? "+ Vendedor"}
                              </button>
                            ) : <span className={`${cls} bg-info/10 text-info`}>{v}</span>;
                          })()}
                        </span>
                      </td>
                      <td className="py-3 pr-3 text-xs text-muted">{g.documentos} · {resumenClases(g.porClase)}</td>
                      <td className="py-3 pr-3 text-right font-semibold tabular-nums text-text">
                        {fmtUsd(g.saldo)}
                        {g.vencido > 0 && g.vencido < g.saldo && <span className="block text-[11px] font-normal text-danger">vencido {fmtUsd(g.vencido)}</span>}
                      </td>
                      <td className="whitespace-nowrap py-3 pr-3 text-xs text-muted">{(() => { const e = emisionCliente(g); return e ? `desde ${fechaVista(e)}` : "—"; })()}</td>
                      <td className="whitespace-nowrap py-3 pr-3 text-xs text-muted">{g.masVieja ? `desde ${fechaVista(g.masVieja.vence)}` : "—"}</td>
                      <td className="py-3">
                        <span className="flex items-center gap-2">
                          {(() => {
                            const nv = g.cuentas.filter((c) => c.estado === "abierta" && c.saldo > CASI_CERO && c.dias < 0).length;
                            return (
                              <StatusBadge tone={eg.tone}>
                                {eg.label}
                                {nv > 0 && (
                                  <span className="ml-0.5 inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-danger px-1.5 text-[10px] font-bold leading-4 text-white"
                                    title={`${nv} documento(s) vencido(s)`} aria-label={`${nv} documento(s) vencido(s)`}>{nv}</span>
                                )}
                              </StatusBadge>
                            );
                          })()}
                          {gerencia && g.cuentas.some((c) => c.estado === "abierta" && c.saldo > CASI_CERO) && (
                            <button type="button" className="sumi-pulsable rounded-full border border-border-strong px-2.5 py-0.5 text-xs font-medium text-text hover:bg-surface-2"
                              onClick={(ev) => { ev.stopPropagation(); setExito(""); setLiquidar(g.cliente); }}>Liquidar</button>
                          )}
                          <button type="button" className="sumi-pulsable rounded-full border border-border-strong px-2.5 py-0.5 text-xs font-medium text-text hover:bg-surface-2"
                            title={`Anexar una nota a la deuda de ${g.cliente}`}
                            onClick={(ev) => { ev.stopPropagation(); setExito(""); setAnexar({ cliente: g.cliente, deuda: g.saldo }); }}>Anexar</button>
                          {puedeEliminar && (
                            <BotonEliminar titulo={`Eliminar cuentas de ${g.cliente}`}
                              onClick={(ev) => { ev.stopPropagation(); setExito(""); setEliminar(g.cliente); }} />
                          )}
                        </span>
                      </td>
                    </tr>
                    {abierto && (() => {
                      const todo = conPagadas.has(g.cliente);
                      const od = ordenDe.get(g.cliente) ?? ORDEN_DOCUMENTOS;
                      // Una sola píldora: Estado ↑ / Estado ↓ / Vence / Saldo.
                      const OPCIONES: { id: string; label: string; orden: NonNullable<Orden> }[] = [
                        { id: "estado-asc", label: "Estado ↑", orden: { clave: "estado", dir: "asc" } },
                        { id: "estado-desc", label: "Estado ↓", orden: { clave: "estado", dir: "desc" } },
                        { id: "emision", label: "Emisión", orden: { clave: "emision", dir: "desc" } },
                        { id: "vence", label: "Vence", orden: { clave: "vence", dir: "asc" } },
                        { id: "saldo", label: "Saldo", orden: { clave: "saldo", dir: "desc" } },
                      ];
                      const actual = OPCIONES.find((o) => o.orden.clave === od?.clave && o.orden.dir === od?.dir)?.id ?? "";
                      return (
                        <>
                        <tr className="bg-surface-2/60">
                          <td colSpan={6} className="px-3 py-2 pl-8">
                            <span className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
                              <span className="flex flex-wrap items-center gap-2">
                                <Switch checked={todo} onChange={(v) => verPagadas(g.cliente, v)} label={`Ver también las pagadas y las liquidaciones de ${g.cliente}`} />
                                Pagadas
                              </span>
                              <label className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 ${actual ? "border-brand/40 bg-brand/10 text-brand" : "border-border text-muted"}`}>
                                <span>Ordenar</span>
                                <select value={actual} aria-label={`Ordenar los documentos de ${g.cliente}`}
                                  className="cursor-pointer bg-transparent font-medium text-text outline-none"
                                  onChange={(ev) => { const o = OPCIONES.find((x) => x.id === ev.target.value); if (o) setOrdenDe((m) => new Map(m).set(g.cliente, o.orden)); }}>
                                  {!actual && <option value="" disabled>—</option>}
                                  {OPCIONES.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                                </select>
                              </label>
                              <button type="button" disabled={descargando === g.cliente}
                                title={todo ? `Estado de cuenta de ${g.cliente}, con las pagadas` : `Estado de cuenta de ${g.cliente}: lo pendiente`}
                                className="sumi-pulsable inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 font-medium text-text hover:bg-surface disabled:opacity-60"
                                onClick={() => pdfCliente(g, todo)}>
                                <Icon name="report" size={13} /> {descargando === g.cliente ? "Generando…" : "Descargar PDF"}
                              </button>
                            </span>
                          </td>
                        </tr>
                        {cabeceraNotas(g.cliente, od)}
                        </>
                      );
                    })()}
                    {abierto && g.cuentas.filter((c) => {
                      // Buscando por código se ven las notas que coinciden, pagadas o no.
                      if (porCodigo(g.cliente)) return busqueda.get(g.cliente)!.docs.has(c.id);
                      const pagada = c.estado === "liquidada" || c.saldo <= CASI_CERO;
                      return !pagada || (conPagadas.has(g.cliente) && !enLiquidacion.has(c.id));
                    }).map((c) => {
                      const e = estadoDe(c.saldo, c.dias);
                      return (
                        <tr key={c.id} onClick={() => setAbierta(c.id)} tabIndex={0}
                          onKeyDown={(ev) => { if (ev.key === "Enter") setAbierta(c.id); }}
                          className="cursor-pointer bg-surface-2/60 text-xs hover:bg-surface-2">
                          <td className="py-2 pl-8 pr-3 font-mono text-muted">
                            {c.documento}
                            {(() => {
                              // Se marca cuando la cuenta no va con su cliente (otro vendedor o propia a mano).
                              const delCli = vendedorDe.get(claveCliente(c.contraparte)) ?? null;
                              if ((c.vendedorExterno ?? null) === delCli && !gerencia) return null;
                              const distinta = (c.vendedorExterno ?? null) !== delCli;
                              const txt = c.vendedorExterno ?? "propia";
                              const cls = `ml-2 rounded px-1.5 py-0.5 font-sans text-[10px] ${distinta ? "bg-warn/15 text-warn" : "text-muted"}`;
                              return gerencia
                                ? <button type="button" className={`${cls} hover:underline`} title={distinta ? "Esta nota no va con el vendedor de su cliente" : "Cambiar el vendedor de esta nota"}
                                    onClick={(ev) => { ev.stopPropagation(); setExito(""); setVendCuenta(c); }}>{distinta ? "≠ " : ""}{txt}</button>
                                : <span className={cls}>≠ {txt}</span>;
                            })()}
                          </td>
                          <td className="py-2 pr-3 text-muted">{nombreClase(c.clase)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums text-text">
                            {fmtUsd(c.saldo)}
                            {Math.abs(c.monto - c.saldo) > CASI_CERO && <span className="block text-[10px] text-muted">de {fmtUsd(c.monto)}</span>}
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 text-muted">{fechaVista(c.emitida)}</td>
                          <td className="whitespace-nowrap py-2 pr-3 text-muted">{fechaVista(c.vence)}</td>
                          <td className="py-2">
                            {/* Liquidada gana sobre vencida: una cuenta cerrada ya
                                no le debe nada a nadie, aunque su fecha pasara. */}
                            <span className="flex items-center gap-2">
                              {c.estado === "liquidada" || c.saldo <= CASI_CERO
                                ? <StatusBadge tone="ok">Pagada</StatusBadge>
                                : <StatusBadge tone={e.tone}>{e.label}</StatusBadge>}
                              {puedeEliminar && (
                                <BotonEliminarNota titulo={`Eliminar ${c.documento}`}
                                  onClick={(ev) => { ev.stopPropagation(); setExito(""); setEliminarNota(c); }} />
                              )}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                    {abierto && conPagadas.has(g.cliente) && liquidacionesDe(g.cliente).length > 0 && (
                      <tr className="bg-surface-2/60">
                        <td colSpan={6} className="px-3 pb-3 pl-8 pt-1">
                          <LiquidacionesDelCliente lista={liquidacionesDe(g.cliente)} gerencia={gerencia} onCambio={() => setRecarga((n) => n + 1)} onAbrirCuenta={setAbierta} />
                        </td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
            </table>
          </div>
          </EstadoDatos>
        </SectionCard>
      </div>


      {liquidar !== null && (
        <Modal titulo="Liquidar Notas" onCerrar={() => { setLiquidar(null); setLiquidarDesde(null); }}>
          <LiquidarNotas empresa={empresaKey} cuentas={cuentas} clienteInicial={liquidar || undefined}
            idsIniciales={liquidarDesde?.ids} pagoInicial={liquidarDesde?.pago}
            onHecho={(t) => { setExito(t); setRecarga((n) => n + 1); }} onCerrar={() => { setLiquidar(null); setLiquidarDesde(null); }} />
        </Modal>
      )}

      {lqParaAnular && (
        <Modal titulo="Anular Liquidación" onCerrar={() => setAnularLq(null)}>
          <DetalleLiquidacion l={lqParaAnular} gerencia={gerencia}
            onCambio={() => { setAnularLq(null); setRecarga((n) => n + 1); }} />
        </Modal>
      )}
      {eliminarNota && (
        <Modal titulo="Eliminar Nota" onCerrar={() => setEliminarNota(null)}>
          <EliminarCuentasDe empresa={empresaKey} enLiquidacion={lqActivaDe}
            onAnularLiquidacion={(n) => { setEliminar(null); setEliminarNota(null); setAnularLq(n); }} contraparte={eliminarNota.contraparte} cuentas={[eliminarNota]}
            onHecho={(t) => { setExito(t); setRecarga((n) => n + 1); }} onCerrar={() => setEliminarNota(null)} />
        </Modal>
      )}
      {eliminar && (
        <Modal titulo="Eliminar Cuentas" onCerrar={() => setEliminar(null)}>
          <EliminarCuentasDe empresa={empresaKey} enLiquidacion={lqActivaDe}
            onAnularLiquidacion={(n) => { setEliminar(null); setEliminarNota(null); setAnularLq(n); }} contraparte={eliminar}
            cuentas={cuentas.filter((c) => claveCliente(c.contraparte) === claveCliente(eliminar))
              .sort((x, y) => x.emitida.localeCompare(y.emitida) || x.documento.localeCompare(y.documento))}
            onHecho={(t) => { setExito(t); setRecarga((n) => n + 1); }} onCerrar={() => setEliminar(null)} />
        </Modal>
      )}

      {vendCliente && (
        <Modal titulo="Vendedor del Cliente" onCerrar={() => setVendCliente(null)}>
          <VendedorCliente empresa={empresaKey} cliente={vendCliente} vendedores={vendedores}
            actual={vendedorDe.get(claveCliente(vendCliente)) ?? null}
            notas={cuentas.filter((c) => claveCliente(c.contraparte) === claveCliente(vendCliente) && c.estado === "abierta")
              .sort((x, y) => x.emitida.localeCompare(y.emitida) || x.documento.localeCompare(y.documento))}
            onHecho={(t) => { setExito(t); setRecarga((n) => n + 1); }} onCerrar={() => setVendCliente(null)} />
        </Modal>
      )}
      {vendCuenta && (
        <Modal titulo="Vendedor de la Cuenta" onCerrar={() => setVendCuenta(null)}>
          <VendedorCuenta cuentaId={vendCuenta.id} documento={vendCuenta.documento} actual={vendCuenta.vendedorExterno} fija={vendCuenta.vendedorFijo}
            delCliente={vendedorDe.get(claveCliente(vendCuenta.contraparte)) ?? null} vendedores={vendedores}
            onHecho={(t) => { setExito(t); setRecarga((n) => n + 1); }} onCerrar={() => setVendCuenta(null)} />
        </Modal>
      )}

      {anexar && (
        <Modal titulo="Anexar a la Deuda" onCerrar={() => setAnexar(null)}>
          <FormularioCuenta tipo="cobrar" empresa={empresaKey} vendedores={vendedores}
            anexo={{
              contraparte: anexar.cliente, deuda: anexar.deuda, vendedor: vendedorDe.get(claveCliente(anexar.cliente)) ?? null,
              // Todos sus documentos, no solo los del filtro de clase: un número repetido es repetido igual.
              documentos: cuentas.filter((c) => mismoCliente(c.contraparte, anexar.cliente)).map((c) => c.documento),
            }}
            onCreada={(c) => {
              if (c) setExito(`${c.documento} anexada a ${anexar.cliente} por ${fmtUsdCentavos(c.monto)}. Su deuda queda en ${fmtUsdCentavos(anexar.deuda + c.monto)}.`);
              setRecarga((n) => n + 1);
            }}
            onCerrar={() => setAnexar(null)} />
        </Modal>
      )}

      {abierta !== null && (
        <Modal titulo="Cuenta por Cobrar" onCerrar={() => { setAbierta(null); setEditando(null); }}>
          {editando ? (
            <EditarCuenta
              cuenta={editando}
              onGuardada={() => { setEditando(null); setRecarga((n) => n + 1); }}
              onCancelar={() => setEditando(null)}
            />
          ) : (
            <DetalleCuenta
              cuentaId={abierta}
              empresa={empresaKey}
              onCambio={() => setRecarga((n) => n + 1)}
              onEditar={(d) => setEditando(d)}
              onLiquidar={(d, pago) => { setAbierta(null); setExito(""); setLiquidarDesde({ ids: [d.id], pago }); setLiquidar(d.contraparte); }}
            />
          )}
        </Modal>
      )}
    </>
  );
}
