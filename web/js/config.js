// Ajustes que cambian al publicar. Todo lo demás del sitio los importa de aquí.

// Archivos ligeros generados por `va_y_ven.public_data`. En local, el servidor se abre en la raíz
// del repo (ver CLAUDE.md) y la ruta es relativa a la página.
export const DATA_BASE = '../data/processed/public';

// Mapa base propio (Protomaps, recorte de Mérida), generado por `va_y_ven.basemap`; ruta relativa a la página.
export const BASEMAP_DIR = 'vendor/basemap';

// Votos por paradero. PROVISIONAL (2026-11-27): las tres primeras las nombró el usuario; las otras dos son de
// relleno. Hechos observables, sin juicios («seguro» queda fuera). Cambiar la lista es editar solo esto.
export const VOTE_CATEGORIES = [
  { key: 'sombra', label: 'Sombra' },
  { key: 'sentado', label: 'Lugar para esperar sentado' },
  { key: 'luz', label: 'Iluminado' },
  { key: 'techo', label: 'Techo contra la lluvia' },
  { key: 'numero', label: 'Número del paradero visible' },
];
export const VOTE_TOP = 3;                 // categorías que se muestran en la ficha
export const VOTE_MAX_STOPS_PER_ROUTE = 10;  // paraderos en los que una persona puede votar con una misma ruta

// Vista inicial: Mérida y su zona conurbada. En pantallas angostas se aleja un poco más.
export const MERIDA = { center: [-89.62, 20.97], zoom: 11.3, zoomNarrow: 10.2 };
