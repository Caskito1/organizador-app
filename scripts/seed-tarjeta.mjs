// scripts/seed-tarjeta.mjs
// 6.4/6.5 — CARGA INICIAL de la tarjeta OCA en `users/{uid}.tarjetas.oca`.
//
// Plan: PROPUESTA-ETAPA-6.md §15.9 y §16. Dry-run por defecto; `--apply`
// explícito. Reglas duras:
//  - La service account vive FUERA del repo y nunca se imprime.
//  - Aborta si detecta el emulador o si el proyecto no es el esperado.
//  - Backup obligatorio del doc ANTES de escribir (carpeta privada).
//  - Idempotente SIN --force: aborta si `tarjetas.oca` ya tiene datos o si
//    alguno de los `rid` estables de las obligaciones ya existe.
//  - Las compras COMPARTIDAS generan una obligación cada una (6.5) por la
//    parte ajena, con `movimientoInicial: "ninguno"`, `tipo: "tarjeta"`,
//    participantes [uid, contraparte], groupId y `origenDetalle`.
//  - No seedea pagos, estados de ciclo, banco/matcheo, ingresos, gastos ni
//    balances; no cierra ciclos.
//
// Uso:
//   node scripts/seed-tarjeta.mjs --preflight --sa "…/serviceAccountKey.json"
//   node scripts/seed-tarjeta.mjs --preflight --uid <uid> --sa "…"
//   node scripts/seed-tarjeta.mjs --uid <uid> --contraparte-uid <uidRebeca> --sa "…"          (dry-run)
//   node scripts/seed-tarjeta.mjs --uid <uid> --contraparte-uid <uidRebeca> --sa "…" --apply
//
// `--group-id` es opcional: si el usuario y la contraparte comparten MÁS de un
// grupo, el script se detiene y pide el groupId explícito.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cert, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore, Timestamp } from "firebase-admin/firestore";

import { fechaLocal } from "../app/gastos/helpers/dateHelpers.js";
import {
  nuevoId,
  validarApertura,
  validarCompra,
  validarConfig,
} from "../app/tarjetas/helpers/persistencia.js";
import { cuotaEnCiclo, etiquetaCuota } from "../app/tarjetas/helpers/cuota.js";
import { obligacionDeCompra } from "../app/tarjetas/helpers/obligacion.js";
import { resumenCiclo } from "../app/tarjetas/helpers/resumen.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const PROYECTO_ESPERADO = "finanzas-app-1c5f6";
const TARJETA_ID = "oca";
const CICLO_CORTE = "2026-12";

// ── datos finales (11/12/2026) ─────────────────────────────────────────────
// Las compras compartidas llevan id/rid ESTABLES para que la idempotencia
// detecte una re-ejecución aunque la tarjeta se haya editado.
const DATOS = {
  config: { nombre: "OCA", diaCierre: 18, diaVencimiento: 30, activa: true },
  apertura: [
    {
      descripcion: "Peñarol 12/12",
      moneda: "UYU",
      montoCuota: 1070,
      cuotasTotal: 1,
      desdeCiclo: CICLO_CORTE,
    },
  ],
  compras: [
    {
      fecha: "2026-11-19",
      detalle: "URUIMPORTA WEB",
      monto: 1408, // 1.760 − 352 (descuento del banco aplicado a la compra)
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "compartido",
      porcentajePropio: 50,
      id: "seed-oca-uruimporta-2026-11-19",
      rid: "seed-oca-uruimporta-2026-11-19-reintegro",
    },
    {
      fecha: "2026-12-06",
      detalle: "MERPAGO*SEP",
      monto: 5179,
      moneda: "UYU",
      cuotasTotal: 3,
      tipo: "compartido",
      porcentajePropio: 50,
      id: "seed-oca-merpago-2026-12-06",
      rid: "seed-oca-merpago-2026-12-06-reintegro",
    },
    {
      fecha: "2026-11-20",
      detalle: "OPENCODE",
      monto: 6,
      moneda: "USD",
      cuotasTotal: 1,
      tipo: "personal",
    },
    {
      fecha: "2026-11-24",
      detalle: "OPENCODE",
      monto: 10,
      moneda: "USD",
      cuotasTotal: 1,
      tipo: "personal",
    },
  ],
};

// ── CLI ────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opciones = {
    sa: process.env.SEED_SA_FILE ?? null,
    uid: null,
    contraparteUid: null,
    groupId: null,
    backupDir: null,
    apply: false,
    preflight: false,
    limpiaOca: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--apply") opciones.apply = true;
    else if (arg === "--preflight") opciones.preflight = true;
    else if (arg === "--limpia-oca-2026-12") opciones.limpiaOca = true;
    else if (arg === "--sa") opciones.sa = argv[(i += 1)] ?? null;
    else if (arg === "--uid") opciones.uid = argv[(i += 1)] ?? null;
    else if (arg === "--contraparte-uid")
      opciones.contraparteUid = argv[(i += 1)] ?? null;
    else if (arg === "--group-id") opciones.groupId = argv[(i += 1)] ?? null;
    else if (arg === "--backup-dir") opciones.backupDir = argv[(i += 1)] ?? null;
    else if (arg === "--help" || arg === "-h") {
      console.log("Ver el encabezado de scripts/seed-tarjeta.mjs para el uso.");
      process.exit(0);
    } else {
      abort(`argumento desconocido: ${arg}`);
    }
  }

  return opciones;
}

function abort(motivo, extras = []) {
  console.error(`[seed] ABORTADO: ${motivo}`);
  for (const linea of extras) console.error(`[seed]   ${linea}`);
  process.exit(1);
}

function log(linea = "") {
  console.log(`[seed] ${linea}`);
}

function dentroDe(ruta, carpeta) {
  const base = carpeta.toLowerCase().replace(/[\\/]+$/, "");
  const objetivo = ruta.toLowerCase();

  return objetivo === base || objetivo.startsWith(`${base}${path.sep}`);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");

  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(
    d.getHours(),
  )}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function serializar(data) {
  return JSON.stringify(
    data,
    (clave, valor) => {
      if (valor && typeof valor.toDate === "function") {
        return { __timestamp: valor.toDate().toISOString() };
      }
      return valor;
    },
    2,
  );
}

function guardarBackup(dir, nombre, data) {
  fs.mkdirSync(dir, { recursive: true });
  const archivo = path.join(dir, `${nombre}-${stamp()}.json`);
  fs.writeFileSync(archivo, serializar(data), "utf8");

  return archivo;
}

// ── guardas ────────────────────────────────────────────────────────────────

const opciones = parseArgs(process.argv.slice(2));

if (!opciones.sa) {
  abort("falta --sa <ruta> (o SEED_SA_FILE).", [
    "La credencial vive fuera del repo, en keys/opencode-AppFinanciera/.",
  ]);
}

const saPath = path.resolve(opciones.sa);

if (!fs.existsSync(saPath)) {
  abort(`no existe la service account en ${saPath}`);
}

if (dentroDe(saPath, REPO_ROOT)) {
  abort("la service account está DENTRO del repo: movéla fuera antes de seguir.", [
    saPath,
  ]);
}

if (process.env.FIRESTORE_EMULATOR_HOST) {
  abort(
    "FIRESTORE_EMULATOR_HOST está seteado: este script es solo para el proyecto real.",
    ["Para el emulador ya existe scripts/seed-emulator.mjs."],
  );
}

let sa;
try {
  sa = JSON.parse(fs.readFileSync(saPath, "utf8"));
} catch (causa) {
  abort(`no se pudo leer la service account: ${causa.message}`);
}

if (sa.project_id !== PROYECTO_ESPERADO) {
  abort(
    `project_id inesperado: ${sa.project_id} (esperado ${PROYECTO_ESPERADO}).`,
  );
}

if (opciones.apply && opciones.preflight) {
  abort("--preflight y --apply son mutuamente excluyentes.");
}

if (opciones.apply && !opciones.uid) {
  abort("--apply exige --uid explícito (no hay uid por defecto).");
}

if (opciones.apply && !opciones.contraparteUid) {
  abort("--apply exige --contraparte-uid (obligaciones compartidas).");
}

if (opciones.limpiaOca && !opciones.apply) {
  log("modo limpieza: sin --apply es un DRY-RUN (no borra nada).");
}

for (const [nombre, valor] of [
  ["--uid", opciones.uid],
  ["--contraparte-uid", opciones.contraparteUid],
]) {
  if (valor && !/^[A-Za-z0-9_-]{6,128}$/.test(valor)) {
    abort(`${nombre} con forma inesperada: ${valor}`);
  }
}

if (opciones.uid && opciones.contraparteUid && opciones.uid === opciones.contraparteUid) {
  abort("--uid y --contraparte-uid no pueden ser el mismo.");
}

const app = initializeApp({
  credential: cert(sa),
  projectId: sa.project_id,
});
const db = getFirestore(app);

const backupDir =
  opciones.backupDir ??
  path.join(path.dirname(saPath), "backups", "seed-tarjeta");

log(`proyecto: ${sa.project_id} · credencial: ${sa.client_email}`);
log(`backups: ${backupDir}`);
log(`modo: ${opciones.apply ? "APPLY" : "DRY-RUN"}`);
log();

// ── datos de usuarios y grupos (read-only) ────────────────────────────────

async function leerUsuario(uid) {
  const snap = await db.collection("users").doc(uid).get();
  return snap.exists ? { id: snap.id, data: snap.data() } : null;
}

async function nombreDeUsuario(uid) {
  const usuario = await leerUsuario(uid);

  if (!usuario) abort(`users/${uid} no existe (PERFIL_FALTANTE).`);

  const nombre =
    usuario.data.displayName || usuario.data.email?.split("@")[0] || null;

  if (!nombre) abort(`users/${uid} no tiene displayName ni email usable.`);

  return nombre;
}

async function gruposConMiembro(uid, contraparteUid) {
  const snap = await db
    .collection("groups")
    .where("members", "array-contains", uid)
    .get();

  return snap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((grupo) => (grupo.members ?? []).includes(contraparteUid));
}

function elegirGrupo(candidatos, groupId) {
  if (groupId) {
    const elegido = candidatos.find((grupo) => grupo.id === groupId);
    if (!elegido) {
      abort(`el grupo ${groupId} no es un grupo compartido con la contraparte.`, [
        `Candidatos: ${candidatos.map((g) => g.id).join(", ") || "(ninguno)"}`,
      ]);
    }
    return elegido;
  }

  if (candidatos.length === 0) {
    abort("el usuario y la contraparte no comparten ningún grupo.");
  }
  if (candidatos.length > 1) {
    abort("más de un grupo candidato: pasá --group-id para elegir.", [
      ...candidatos.map((g) => `${g.id} · ${g.name ?? "—"}`),
    ]);
  }

  return candidatos[0];
}

async function imprimirGrupos(uid) {
  const snap = await db
    .collection("groups")
    .where("members", "array-contains", uid)
    .get();

  log(`grupos con users/${uid}: ${snap.size}`);

  for (const doc of snap.docs) {
    const grupo = doc.data();
    log(`  · ${doc.id} · ${grupo.name ?? "—"} · members: ${(grupo.members ?? []).join(", ")}`);

    for (const miembro of grupo.members ?? []) {
      const usuario = await leerUsuario(miembro);
      const datos = usuario?.data ?? null;
      log(
        `      - ${miembro} · ` +
          (datos
            ? `${datos.displayName ?? "sin nombre"} <${datos.email ?? "sin email"}> · uid=${datos.uid ?? "—"} · iud=${datos.iud ?? "—"}`
            : "SIN DOC users/" + miembro),
      );
    }
  }

  return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

// ── construcción y validación (helpers puros de 6.0/6.1/6.5) ──────────────

function construirPlan({ uid, uidNombre, contraparteUid, contraparteNombre, groupId }) {
  const config = validarConfig(DATOS.config);
  const obligaciones = [];

  const compras = DATOS.compras.map((item) => {
    const esCompartida = item.tipo === "compartido";
    const fecha = fechaLocal(item.fecha);
    const validada = validarCompra({
      ...item,
      fecha,
      ...(esCompartida ? { contraparteUid, contraparteNombre } : {}),
    });
    const id = item.id ?? nuevoId();
    const rid = esCompartida ? item.rid : null;
    const completa = {
      id,
      ...validada,
      fecha,
      ...(rid ? { gastoVinculadoId: rid } : {}),
      createdAt: new Date(),
    };

    if (esCompartida) {
      const payload = obligacionDeCompra({
        uid,
        uidNombre,
        compra: completa,
        contraparteNombre,
        groupId,
      });

      obligaciones.push({
        rid,
        data: {
          registradoPor: uid,
          ...payload,
          devuelto: 0,
          fecha: Timestamp.fromDate(payload.fecha),
          createdAt: FieldValue.serverTimestamp(),
        },
        evento: {
          registradoPor: uid,
          tipo: "creacion",
          entidad: "obligacion",
          monto: payload.monto,
          sentido: payload.sentido,
          createdAt: FieldValue.serverTimestamp(),
        },
      });
    }

    return completa;
  });

  const apertura = DATOS.apertura.map((plan) => ({
    id: nuevoId(),
    ...validarApertura(plan),
  }));

  const tarjeta = {
    ...config,
    compras,
    pagos: {},
    ciclos: {},
    banco: {},
    apertura,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  return { tarjeta, obligaciones };
}

function tieneDatos(tarjeta) {
  if (!tarjeta) return false;

  return (
    (tarjeta.compras?.length ?? 0) > 0 ||
    (tarjeta.apertura?.length ?? 0) > 0 ||
    Object.keys(tarjeta.pagos ?? {}).length > 0 ||
    Object.keys(tarjeta.banco ?? {}).length > 0 ||
    Object.keys(tarjeta.ciclos ?? {}).length > 0
  );
}

function resumenDelPlan(tarjeta) {
  return resumenCiclo({
    compras: tarjeta.compras,
    apertura: tarjeta.apertura,
    cicloKey: CICLO_CORTE,
    diaCierre: tarjeta.diaCierre,
    diaVencimiento: tarjeta.diaVencimiento,
  });
}

function imprimirPlan(plan, { uid, uidNombre, contraparteUid, contraparteNombre, groupId }) {
  const { tarjeta, obligaciones } = plan;
  const resumen = resumenDelPlan(tarjeta);
  const totalObligaciones = obligaciones.reduce(
    (acc, item) => acc + Number(item.data.monto),
    0,
  );

  log(`usuario: users/${uid} · ${uidNombre}`);
  log(
    `grupo: ${groupId} · miembro: ${contraparteNombre} (${contraparteUid})`,
  );
  log(
    `config: ${tarjeta.nombre} · cierre ${tarjeta.diaCierre} · vence ${tarjeta.diaVencimiento}`,
  );

  for (const apertura of tarjeta.apertura) {
    log(
      `apertura: ${apertura.descripcion} · ${apertura.montoCuota} ${apertura.moneda} × ` +
        `${apertura.cuotasTotal} desde ${apertura.desdeCiclo}`,
    );
  }

  log(`compras: ${tarjeta.compras.length}`);
  for (const compra of tarjeta.compras) {
    const cuota = cuotaEnCiclo(
      compra,
      CICLO_CORTE,
      tarjeta.diaCierre,
      tarjeta.diaVencimiento,
    );
    const etiquetaCuotaTexto = cuota
      ? ` · cuota ${etiquetaCuota(cuota.n, cuota.total)} ${cuota.monto}`
      : "";
    const compartida =
      compra.tipo === "compartido"
        ? ` · ${compra.porcentajePropio}% con ${compra.contraparteNombre}`
        : "";
    log(
      `  · ${compra.fecha.toISOString().slice(0, 10)} ${compra.detalle} ` +
        `${compra.monto} ${compra.moneda} (${compra.cuotasTotal} cuota/s) ` +
        `${compra.tipo}${compartida}${etiquetaCuotaTexto}`,
    );
  }

  log(`obligaciones: ${obligaciones.length} · total ${totalObligaciones}`);
  for (const obligacion of obligaciones) {
    log(
      `  · ${obligacion.rid} · ${obligacion.data.monto} · ` +
        `participantes [${obligacion.data.participantes.join(", ")}] · ` +
        `groupId=${obligacion.data.groupId} · origenDetalle=${obligacion.data.origenDetalle}`,
    );
  }

  log(
    `resumen ${CICLO_CORTE} (sin banco): total ${resumen.total.UYU} UYU + ` +
      `US$ ${resumen.total.USD} · deuda total ${resumen.deudaTotal.UYU} UYU + ` +
      `US$ ${resumen.deudaTotal.USD} · cuotas del ciclo ${resumen.cuotasDelCiclo} ` +
      `· cuotas totales ${resumen.cuotasTotales} (${resumen.cuotasPorVencer} por vencer) ` +
      `· compartidas ${resumen.compartidas.UYU} UYU`,
  );
  log(
    "el cierre suma los cargos del banco (seguro ~35,21 + ajustes): " +
      "total abierto ~4.204,31 → cierre ~4.239,52",
  );
}

function planParaBackup(plan, meta) {
  const { tarjeta, obligaciones } = plan;
  const resumen = resumenDelPlan(tarjeta);

  return {
    fecha: new Date().toISOString(),
    ...meta,
    config: {
      nombre: tarjeta.nombre,
      diaCierre: tarjeta.diaCierre,
      diaVencimiento: tarjeta.diaVencimiento,
    },
    apertura: tarjeta.apertura,
    compras: tarjeta.compras.map((compra) => ({
      id: compra.id,
      fecha: compra.fecha.toISOString(),
      detalle: compra.detalle,
      monto: compra.monto,
      moneda: compra.moneda,
      cuotasTotal: compra.cuotasTotal,
      tipo: compra.tipo,
      porcentajePropio: compra.porcentajePropio ?? null,
      contraparteUid: compra.contraparteUid ?? null,
      contraparteNombre: compra.contraparteNombre ?? null,
      gastoVinculadoId: compra.gastoVinculadoId ?? null,
    })),
    obligaciones: obligaciones.map((item) => ({
      rid: item.rid,
      monto: item.data.monto,
      participantes: item.data.participantes,
      groupId: item.data.groupId,
      origenDetalle: item.data.origenDetalle,
      gastoVinculadoId: item.data.gastoVinculadoId,
    })),
    resumen: {
      total: resumen.total,
      deudaTotal: resumen.deudaTotal,
      cuotasTotales: resumen.cuotasTotales,
      compartidas: resumen.compartidas,
    },
  };
}

async function verificarIdempotencia(uid, plan) {
  const usuario = await leerUsuario(uid);

  if (!usuario) abort(`users/${uid} no existe (PERFIL_FALTANTE).`);

  const oca = usuario.data?.tarjetas?.[TARJETA_ID] ?? null;
  const conDatos = tieneDatos(oca);

  log(
    `idempotencia · tarjetas.oca: ${
      conDatos
        ? "CON DATOS → ABORTA"
        : oca
          ? "solo config (ok)"
          : "no existe (ok)"
    }`,
  );

  let ridExistente = false;
  for (const obligacion of plan.obligaciones) {
    const snap = await db.collection("reintegros").doc(obligacion.rid).get();
    log(
      `idempotencia · reintegros/${obligacion.rid}: ${
        snap.exists ? "EXISTE → ABORTA" : "libre"
      }`,
    );
    if (snap.exists) ridExistente = true;
  }

  return { conDatos, ridExistente };
}

// ── preflight / listado de usuarios ───────────────────────────────────────

function describirUsuario(id, data) {
  const meses = Object.keys(data?.balances?.meses ?? {}).length;
  const tarjetas = Object.keys(data?.tarjetas ?? {});

  return (
    `${id} · uid=${data?.uid ?? "—"} · iud=${data?.iud ?? "—"} · ` +
    `${data?.displayName ?? "sin nombre"} <${data?.email ?? "sin email"}> · ` +
    `balances=${meses} mes(es) · tarjetas=[${tarjetas.join(", ")}]`
  );
}

async function listarUsuarios() {
  const snap = await db.collection("users").limit(50).get();

  if (snap.empty) {
    log("users/: sin documentos.");
    return;
  }

  log(`users/: ${snap.size} documento(s) — elegí el uid con --uid:`);
  for (const doc of snap.docs) log(`  · ${describirUsuario(doc.id, doc.data())}`);
}

async function preflightUsuario(uid) {
  const usuario = await leerUsuario(uid);

  if (!usuario) abort(`users/${uid} no existe (PERFIL_FALTANTE).`);

  log(`users/${uid}:`);
  log(`  · ${describirUsuario(uid, usuario.data)}`);

  const oca = usuario.data?.tarjetas?.[TARJETA_ID] ?? null;

  if (!oca) {
    log("  · tarjetas.oca: NO existe");
  } else {
    log(
      `  · tarjetas.oca: ${oca.nombre ?? "—"} · cierre ${oca.diaCierre ?? "—"} · ` +
        `vence ${oca.diaVencimiento ?? "—"} · compras=${oca.compras?.length ?? 0} · ` +
        `apertura=${oca.apertura?.length ?? 0} · pagos=${Object.keys(oca.pagos ?? {}).length} · ` +
        `banco=${Object.keys(oca.banco ?? {}).length} · ciclos=${Object.keys(oca.ciclos ?? {}).length}`,
    );

    for (const compra of oca.compras ?? []) {
      log(
        `      - ${compra.detalle} · ${compra.monto} ${compra.moneda} · ` +
          `${compra.cuotasTotal} cuota/s · ${compra.tipo}`,
      );
    }
  }

  const entriesSnap = await db
    .collection("fixed_expense_entries")
    .where("fixedExpenseId", "==", TARJETA_ID)
    .get();

  const entries = entriesSnap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((entry) => ["2026-11", "2026-12"].includes(entry.periodo));

  log(`  · fixed_expense_entries oca (2026-11/2026-12): ${entries.length}`);
  for (const entry of entries) {
    log(
      `      - ${entry.periodo} · montoTotal=${entry.montoTotal ?? "—"} · ` +
        `estado=${entry.estado ?? "—"} · paidByUid=${entry.paidByUid ?? "null"} · ` +
        `usuario=${entry.usuario ?? "—"} · groupId=${entry.groupId ?? "null"} · id=${entry.id}`,
    );
  }
  if (entries.length === 0) {
    log("      (no hay entries de oca para 2026-11 ni 2026-12)");
  }

  const configsSnap = await db
    .collection("fixed_expenses")
    .where("expenseId", "==", TARJETA_ID)
    .get();

  const configs = configsSnap.docs
    .map((doc) => ({ id: doc.id, ...doc.data() }))
    .filter((cfg) => cfg.usuario === uid);

  log(`  · fixed_expenses oca: ${configs.length}`);
  for (const cfg of configs) {
    log(
      `      - activo=${cfg.activo} · montoDefault=${cfg.montoDefault ?? "null"} · id=${cfg.id}`,
    );
  }

  const grupos = await imprimirGrupos(uid);

  if (!opciones.contraparteUid) {
    log();
    log(
      "pasá --contraparte-uid <uid> (y --group-id si hay varios grupos) para ver el plan.",
    );
    return;
  }

  const candidatos = grupos.filter((grupo) =>
    (grupo.members ?? []).includes(opciones.contraparteUid),
  );
  const grupo = elegirGrupo(candidatos, opciones.groupId);
  const uidNombre = await nombreDeUsuario(uid);
  const contraparteNombre = await nombreDeUsuario(opciones.contraparteUid);
  const plan = construirPlan({
    uid,
    uidNombre,
    contraparteUid: opciones.contraparteUid,
    contraparteNombre,
    groupId: grupo.id,
  });

  log();
  imprimirPlan(plan, {
    uid,
    uidNombre,
    contraparteUid: opciones.contraparteUid,
    contraparteNombre,
    groupId: grupo.id,
  });
  log();
  await verificarIdempotencia(uid, plan);
  log("PREFLIGHT: no se escribió nada.");
}

// ── seed ───────────────────────────────────────────────────────────────────

async function seed(uid) {
  if (!opciones.contraparteUid) {
    abort("el seed exige --contraparte-uid (obligaciones compartidas).");
  }

  const uidNombre = await nombreDeUsuario(uid);
  const contraparteNombre = await nombreDeUsuario(opciones.contraparteUid);
  const candidatos = await gruposConMiembro(uid, opciones.contraparteUid);
  const grupo = elegirGrupo(candidatos, opciones.groupId);

  const plan = construirPlan({
    uid,
    uidNombre,
    contraparteUid: opciones.contraparteUid,
    contraparteNombre,
    groupId: grupo.id,
  });

  log("plan de carga:");
  imprimirPlan(plan, {
    uid,
    uidNombre,
    contraparteUid: opciones.contraparteUid,
    contraparteNombre,
    groupId: grupo.id,
  });
  log();

  const { conDatos, ridExistente } = await verificarIdempotencia(uid, plan);

  if (conDatos) {
    abort(`users/${uid}.tarjetas.oca ya tiene datos (idempotencia).`, [
      "Se aborta sin escribir. --force NO está disponible.",
    ]);
  }
  if (ridExistente) {
    abort("alguna obligación del plan ya existe (idempotencia).", [
      "Se aborta sin escribir. Revisá los rid del plan.",
    ]);
  }

  if (!opciones.apply) {
    log("DRY-RUN: no se escribió nada. Para aplicar: --apply (con aprobación).");
    return;
  }

  const ref = db.collection("users").doc(uid);
  const previo = await ref.get();
  if (!previo.exists) abort(`users/${uid} no existe (PERFIL_FALTANTE).`);

  const backup = guardarBackup(
    backupDir,
    `users-${uid}`,
    previo.data() ?? {},
  );
  const backupPlan = guardarBackup(
    backupDir,
    `seed-plan-${uid}`,
    planParaBackup(plan, {
      uid,
      uidNombre,
      contraparteUid: opciones.contraparteUid,
      contraparteNombre,
      groupId: grupo.id,
    }),
  );
  log(`backup: ${backup}`);
  log(`backup del plan: ${backupPlan}`);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);

    if (!snap.exists) throw new Error(`users/${uid} desapareció`);

    const data = snap.data() ?? {};
    const oca = data?.tarjetas?.[TARJETA_ID] ?? null;

    if (tieneDatos(oca)) {
      throw new Error("tarjetas.oca ya tiene datos (idempotencia)");
    }

    for (const obligacion of plan.obligaciones) {
      const oblRef = db.collection("reintegros").doc(obligacion.rid);
      const oblSnap = await tx.get(oblRef);
      if (oblSnap.exists) {
        throw new Error(`reintegros/${obligacion.rid} ya existe (idempotencia)`);
      }
    }

    tx.set(
      ref,
      { tarjetas: { ...(data.tarjetas ?? {}), [TARJETA_ID]: plan.tarjeta } },
      { merge: true },
    );

    for (const obligacion of plan.obligaciones) {
      const oblRef = db.collection("reintegros").doc(obligacion.rid);
      tx.set(oblRef, obligacion.data);
      tx.set(oblRef.collection("eventos").doc(nuevoId()), obligacion.evento);
    }
  });

  log(`APPLY OK: users/${uid}.tarjetas.oca sembrada.`);
  for (const obligacion of plan.obligaciones) {
    log(`  · obligación ${obligacion.rid}: ${obligacion.data.monto}`);
  }
  log("La carga NO cierra nada: consolidar, pagar y matchear se hacen en la UI.");
}

// ── limpieza de oca 2026-12 (separada del seed) ───────────────────────────

async function limpiarOcaDiciembre(uid) {
  const snap = await db
    .collection("fixed_expense_entries")
    .where("fixedExpenseId", "==", TARJETA_ID)
    .get();

  const candidatas = snap.docs.filter(
    (doc) => doc.data().periodo === "2026-12" && doc.data().usuario === uid,
  );

  log(`entry(s) oca 2026-12 de users/${uid}: ${candidatas.length}`);
  for (const doc of candidatas) {
    const data = doc.data();
    log(
      `  · ${doc.id} · montoTotal=${data.montoTotal ?? "—"} · ` +
        `estado=${data.estado ?? "—"} · paidByUid=${data.paidByUid ?? "null"}`,
    );
  }

  if (candidatas.length === 0) {
    log("nada para limpiar.");
    return;
  }

  if (!opciones.apply) {
    log("DRY-RUN: no se borró nada. Para borrar: --apply (aprobación aparte).");
    return;
  }

  for (const doc of candidatas) {
    const backup = guardarBackup(
      backupDir,
      `fixed_expense_entries-${doc.id}`,
      doc.data(),
    );
    log(`backup: ${backup}`);
  }

  const batch = db.batch();
  for (const doc of candidatas) batch.delete(doc.ref);
  await batch.commit();

  log(`APPLY OK: ${candidatas.length} entry(s) oca 2026-12 eliminada(s).`);
  log("No se tocó ningún otro período ni la config de fixed_expenses.");
}

// ── main ───────────────────────────────────────────────────────────────────

try {
  if (opciones.limpiaOca) {
    if (!opciones.uid) abort("--limpia-oca-2026-12 exige --uid.");
    await limpiarOcaDiciembre(opciones.uid);
  } else if (opciones.preflight || !opciones.uid) {
    if (opciones.uid) await preflightUsuario(opciones.uid);
    else await listarUsuarios();
  } else {
    await seed(opciones.uid);
  }
} catch (causa) {
  abort(causa?.message ?? String(causa));
} finally {
  await app.delete().catch(() => {});
}
