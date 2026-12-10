export const GASTOS_FIJOS_COMPARTIDOS_MAP = {
  alquiler:       { id: "alquiler",       nombre: "Alquiler",          icon: "🏠", frecuencia: "mensual" },
  luz:            { id: "luz",            nombre: "Luz",               icon: "💡", frecuencia: "mensual" },
  gastos_comunes: { id: "gastos_comunes", nombre: "Gastos Comunes",    icon: "🏢", frecuencia: "mensual" },
  internet:       { id: "internet",       nombre: "Internet",          icon: "📡", frecuencia: "mensual" },
  tributos:       { id: "tributos",       nombre: "Tributos",          icon: "📋", frecuencia: "mensual" },
  otros_compartido: { id: "otros_compartido", nombre: "Otros",         icon: "📦", frecuencia: "mensual" },
};
 
// Catálogo de personales disponibles para activar
// `retiradoDesde` (6.4): el ítem deja de ofrecerse y de listarse desde ese
// período, pero NO se borra del catálogo (los históricos se leen desde acá).
export const GASTOS_FIJOS_PERSONALES_CATALOGO = [
  { id: "oca",               nombre: "OCA",               icon: "💳", frecuencia: "mensual", retiradoDesde: "2026-12" },
  { id: "celular",           nombre: "Celular",           icon: "📱", frecuencia: "mensual" },
  { id: "drive",             nombre: "Drive",             icon: "☁️", frecuencia: "anual"   },
  { id: "fondo_solidaridad", nombre: "Fondo Solidaridad", icon: "🤝", frecuencia: "mensual" },
  { id: "disney",            nombre: "Disney+",           icon: "🎬", frecuencia: "mensual" },
  { id: "spotify",           nombre: "Spotify",           icon: "🎵", frecuencia: "anual"   },
  { id: "candombe",          nombre: "Candombe",          icon: "🥁", frecuencia: "mensual" },
  { id: "otros",             nombre: "Otros",             icon: "📦", frecuencia: "mensual" },
  
];
 
export const GASTOS_FIJOS_COMPARTIDOS = Object.values(GASTOS_FIJOS_COMPARTIDOS_MAP);