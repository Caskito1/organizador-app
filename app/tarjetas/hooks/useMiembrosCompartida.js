// tarjetas/hooks/useMiembrosCompartida.js
// 6.5 — miembros del grupo para la compra compartida (v1: 2 personas).
//
// Reusa el patrón de `useReintegroModal` (§16.5): unión de miembros de TODOS
// los grupos del usuario, sin el propio uid, y resolución de nombres por doc
// `users/{uid}` (displayName o email; sin fallback persistido). El grupo de la
// obligación se resuelve con `resolverGrupoCompartido`.

"use client";

import { useEffect, useMemo, useState } from "react";
import { doc, getDoc } from "firebase/firestore";

import { db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { useGroups } from "@/lib/GroupContext";

import { resolverGrupoCompartido } from "../helpers/compartido";

export default function useMiembrosCompartida() {
  const { user } = useAuth();
  const { groups, loadingGroups } = useGroups();
  const uid = user?.uid ?? null;

  const miembrosUid = useMemo(() => {
    const base = groups.flatMap((grupo) => grupo.members ?? []);
    return [...new Set(base)].filter((miembro) => miembro && miembro !== uid);
  }, [groups, uid]);

  const [nombres, setNombres] = useState({});

  useEffect(() => {
    if (miembrosUid.length === 0) return;

    let cancelled = false;

    async function resolverNombres() {
      const pares = await Promise.all(
        miembrosUid.map(async (otroUid) => {
          try {
            const snap = await getDoc(doc(db, "users", otroUid));
            if (!snap.exists()) return [otroUid, null];
            const data = snap.data();
            return [
              otroUid,
              data.displayName || data.email?.split("@")[0] || null,
            ];
          } catch {
            return [otroUid, null];
          }
        }),
      );

      if (!cancelled) setNombres(Object.fromEntries(pares));
    }

    resolverNombres();

    return () => {
      cancelled = true;
    };
  }, [miembrosUid]);

  const miembros = miembrosUid.map((otroUid) => ({
    uid: otroUid,
    nombre: nombres[otroUid] ?? null,
  }));

  // Grupo compartido con el miembro (el primero si hay varios; v1: 2 personas).
  function grupoDe(contraparteUid) {
    return resolverGrupoCompartido(groups, uid, contraparteUid);
  }

  return { miembros, loadingGroups, grupoDe };
}
