// scripts/seed-tarjeta.mjs
// 6.4 — CARGA INICIAL de la tarjeta OCA en `users/{uid}.tarjetas.oca`.
//
// Plan: PROPUESTA-ETAPA-6.md §15.9. Dry-run por defecto; `--apply` explícito.
// Reglas duras:
//  - La service account vive FUERA del repo y nunca se imprime.
//  - Aborta si detecta el emulador o si el proyecto no es el esperado.
//  - Backup obligatorio del doc (y de cada entry que se borre) ANTES de escribir.
//  - Idempotente: si ya hay tarjeta con datos, aborta salvo `--force`.
//  - No seedea reintegros, pagos, estados ni banco; no cierra ciclos.
//
// Uso:
//   node scripts/seed-tarjeta.mjs --preflight --sa "…/serviceAccountKey.json"
//   node scripts/seed-tarjeta.mjs --preflight --uid <uid> --sa "…/serviceAccountKey.json"
//   node scripts/seed-tarjeta.mjs --uid <uid> --sa "…/serviceAccountKey.json"          (dry-run)
//   node scripts/seed-tarjeta.mjs --uid <uid> --sa "…/serviceAccountKey.json" --apply
//   node scripts/seed-tarjeta.mjs --uid <uid> --sa "…" --apply --limpia-oca-2026-12
//
// Sin `--uid`, el modo preflight LISTA los `users/` (solo lectura) para elegir.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { cert, initializeApp } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

import { fechaLocal } from "../app/gastos/helpers/dateHelpers.js";
import {
  nuevoId,
  validarApertura,
  validarCompra,
  validarConfig,
} from "../app/tarjetas/helpers/persistencia.js";
import { resumenCiclo } from "../app/tarjetas/helpers/resumen.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const PROYECTO_ESPERADO = "finanzas-app-1c5f6";
const TARJETA_ID = "oca";
const CICLO_CORTE = "2026-12";

// ── datos confirmados (ronda 2, 10/12/2026) ────────────────────────────────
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
      monto: 1760,
      moneda: "UYU",
      cuotasTotal: 1,
      tipo: "personal",
    },
    {
      fecha: "2026-12-06",
      detalle: "MERPAGO*SEP",
      monto: 5179,
      moneda: "UYU",
      cuotasTotal: 3,
      tipo: "personal",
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
    backupDir: null,
    apply: false,
    force: false,
    preflight: false,
    limpiaOca: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--apply") opciones.apply = true;
    else if (arg === "--force") opciones.force = true;
    else if (arg === "--preflight") opciones.preflight = true;
    else if (arg === "--limpia-oca-2026-12") opciones.limpiaOca = true;
    else if (arg === "--sa") opciones.sa = argv[(i += 1)] ?? null;
    else if (arg === "--uid") opciones.uid = argv[(i += 1)] ?? null;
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

function igualRuta(a, b) {
  return a.toLowerCase() === b.toLowerCase();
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

if (opciones.limpiaOca && !opciones.apply) {
  log("modo limpieza: sin --apply es un DRY-RUN (no borra nada).");
}

if (opciones.uid && !/^[A-Za-z0-9_-]{6,128}$/.test(opciones.uid)) {
  abort(`uid con forma inesperada: ${opciones.uid}`);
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

// ── construcción y validación (helpers puros de 6.0/6.1) ──────────────────

function construirTarjeta() {
  const config = validarConfig(DATOS.config);

  const compras = DATOS.compras.map((compra) => {
    const validada = validarCompra({
      ...compra,
      fecha: fechaLocal(compra.fecha),
    });

    return { id: nuevoId(), ...validada, createdAt: new Date() };
  });

  const apertura = DATOS.apertura.map((plan) => ({
    id: nuevoId(),
    ...validarApertura(plan),
  }));

  return {
    ...config,
    compras,
    pagos: {},
    ciclos: {},
    banco: {},
    apertura,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
}

function tieneDatos(tarjeta) {
  if (!tarjeta) return false;

  return (
    (tarjeta.compras?.length ?? 0) > 0 ||
    (tarjeta.apertura?.length ?? 0) > 0 ||
    Object.keys(tarjeta.pagos ?? {}).length > 0 ||
    Object.keys(tarjeta.banco ?? {}).length > 0
  );
}

function imprimirResumen(tarjeta) {
  const resumen = resumenCiclo({
    compras: tarjeta.compras,
    apertura: tarjeta.apertura,
    cicloKey: CICLO_CORTE,
    diaCierre: tarjeta.diaCierre,
    diaVencimiento: tarjeta.diaVencimiento,
  });

  log(`compras: ${tarjeta.compras.length} · aperturas: ${tarjeta.apertura.length}`);
  for (const compra of tarjeta.compras) {
    log(
      `  · ${compra.fecha.toISOString().slice(0, 10)} ${compra.detalle} ` +
        `${compra.monto} ${compra.moneda} (${compra.cuotasTotal} cuota/s)`,
    );
  }
  for (const plan of tarjeta.apertura) {
    log(
      `  · apertura ${plan.descripcion}: ${plan.montoCuota} ${plan.moneda} ` +
        `× ${plan.cuotasTotal} desde ${plan.desdeCiclo}`,
    );
  }
  log(
    `resumen ${CICLO_CORTE} (sin banco): total ${resumen.total.UYU} UYU + ` +
      `US$ ${resumen.total.USD} · deuda total ${resumen.deudaTotal.UYU} UYU + ` +
      `US$ ${resumen.deudaTotal.USD} · ${resumen.cuotasTotales} cuota/s`,
  );
  log(
    "el cierre suma los cargos del banco (seguro ~35,21 + ajustes): " +
      "total abierto ~4.204,31 → cierre ~4.239,52",
  );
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
  const ref = db.collection("users").doc(uid);
  const snap = await ref.get();

  if (!snap.exists) {
    abort(`users/${uid} no existe (PERFIL_FALTANTE).`);
  }

  const data = snap.data();
  log(`users/${uid}:`);
  log(`  · ${describirUsuario(uid, data)}`);

  const oca = data?.tarjetas?.[TARJETA_ID] ?? null;

  if (!oca) {
    log("  · tarjetas.oca: NO existe");
  } else {
    log(
      `  · tarjetas.oca: ${oca.nombre ?? "—"} · cierre ${oca.diaCierre ?? "—"} · ` +
        `vence ${oca.diaVencimiento ?? "—"} · compras=${oca.compras?.length ?? 0} · ` +
        `apertura=${oca.apertura?.length ?? 0} · pagos=${Object.keys(oca.pagos ?? {}).length} · ` +
        `banco=${Object.keys(oca.banco ?? {}).length} · ciclos=${Object.keys(oca.ciclos ?? {}).length}`,
    );

    if ((oca.compras?.length ?? 0) > 0) {
      for (const compra of oca.compras) {
        log(
          `      - ${compra.detalle} · ${compra.monto} ${compra.moneda} · ` +
            `${compra.cuotasTotal} cuota/s · ${compra.tipo}`,
        );
      }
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
}

// ── seed ───────────────────────────────────────────────────────────────────

async function seed(uid) {
  const ref = db.collection("users").doc(uid);
  const tarjeta = construirTarjeta();

  log("plan de carga:");
  imprimirResumen(tarjeta);
  log();

  const previo = await ref.get();
  if (!previo.exists) abort(`users/${uid} no existe (PERFIL_FALTANTE).`);

  const actual = previo.data()?.tarjetas?.[TARJETA_ID] ?? null;

  if (tieneDatos(actual) && !opciones.force) {
    abort(`users/${uid}.tarjetas.oca ya tiene datos (idempotencia).`, [
      "Se aborta sin escribir. Usá --force SOLO con aprobación explícita.",
    ]);
  }

  if (!opciones.apply) {
    log("DRY-RUN: no se escribió nada. Para aplicar: --apply (con aprobación).");
    return;
  }

  const backup = guardarBackup(
    backupDir,
    `users-${uid}`,
    previo.data() ?? {},
  );
  log(`backup: ${backup}`);

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);

    if (!snap.exists) throw new Error(`users/${uid} desapareció`);

    const data = snap.data() ?? {};
    const oca = data?.tarjetas?.[TARJETA_ID] ?? null;

    if (tieneDatos(oca) && !opciones.force) {
      throw new Error("tarjetas.oca ya tiene datos (idempotencia)");
    }

    tx.set(
      ref,
      { tarjetas: { ...(data.tarjetas ?? {}), [TARJETA_ID]: tarjeta } },
      { merge: true },
    );
  });

  log(`APPLY OK: users/${uid}.tarjetas.oca sembrada.`);
  log("La carga NO cierra nada: consolidar, pagar y matchear se hacen en la UI.");
}

// ── limpieza de oca 2026-12 (separada del seed) ───────────────────────────

async function limpiarOcaDiciembre(uid) {
  const snap = await db
    .collection("fixed_expense_entries")
    .where("fixedExpenseId", "==", TARJETA_ID)
    .get();

  const candidatas = snap.docs.filter(
    (doc) =>
      doc.data().periodo === "2026-12" && doc.data().usuario === uid,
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
