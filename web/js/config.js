// Ajustes que cambian al publicar. Todo lo demás del sitio los importa de aquí.

// Archivos ligeros generados por `va_y_ven.public_data`. En local, el servidor se abre en la raíz
// del repo (ver CLAUDE.md) y la ruta es relativa a la página.
export const DATA_BASE = '../data/processed/public';

// Mapa base propio (Protomaps, recorte de Mérida), generado por `va_y_ven.basemap`; ruta relativa a la página.
export const BASEMAP_DIR = 'vendor/basemap';

// Votos por paradero. PROVISIONAL (2026-11-27): las tres primeras las nombró el usuario; «Techo contra la lluvia»
// es de relleno (se quitó «Número del paradero visible» el 2026-11-30: al usuario no le parece útil). Hechos observables, sin juicios («seguro» queda fuera). Cambiar la lista es editar solo esto.
export const VOTE_CATEGORIES = [
  { key: 'sombra', label: 'Sombra' },
  { key: 'sentado', label: 'Lugar para esperar sentado' },
  { key: 'luz', label: 'Iluminado' },
  { key: 'techo', label: 'Techo contra la lluvia' },
];
export const VOTE_TOP = 3;                 // categorías que se muestran en la ficha
export const VOTE_MAX_STOPS_PER_ROUTE = 10;  // paraderos en los que una persona puede votar con una misma ruta

// «Tu trayecto». La tarjeta no lleva enlace hasta tener dominio (SITE_URL vacío = sin enlace). El aspecto de la
// tarjeta (colores y tipografía) vive solo en TRIP_THEME: hoy es genérico, el diseño visual aún no está definido.
export const TRIP_MAX_ROUTES = 3;
export const TRIP_CARD_COLONIAS = 8;
export const SITE_URL = '';
export const TRIP_THEME = {
  bg: '#f6f5f2', ink: '#1b1f23', muted: '#596168', frame: '#d6d3cb', accent: '#0a6c5b',
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
};

// Vista inicial: Mérida y su zona conurbada. En pantallas angostas se aleja un poco más.
export const MERIDA = { center: [-89.62, 20.97], zoom: 11.3, zoomNarrow: 10.2 };

// Frase de PRUEBA para ver cómo queda la tarjeta; las definitivas las escribe el usuario (y pueden variar por trayecto).
export const TRIP_TEST_PHRASE = 'Tu ciudad no se ve igual desde la ventana de un camión.';

// Vista de análisis (zona por AGEB). Los días y sus archivos salen de pipeline/va_y_ven/analysis_data.py.
export const ANALYSIS_BASE = `${DATA_BASE}/analysis`;
export const DAYS = [['weekday', 'Día hábil'], ['saturday', 'Sábado'], ['sunday', 'Domingo']];
// Independencia y fuentes de las páginas de mapa: van dentro del ícono (i) del mapa, junto al crédito de OpenStreetMap
const INDEPENDENT = 'Vanyven no pertenece ni está afiliado a la ATY, a ningún gobierno ni a ningún partido político.';
export const MAP_CREDITS = [INDEPENDENT, 'Rutas y paraderos: ATY (GTFS), solo servicio de día hábil.', 'Mapa: Protomaps.'];
export const ANALYSIS_CREDITS = [INDEPENDENT, 'Rutas y paraderos: ATY (GTFS).', 'Población y AGEB: INEGI, Censo de Población y Vivienda 2020 y Marco Geoestadístico.', 'Calles y mapa: Protomaps.'];
export const STREETS_BASE = `${DATA_BASE}/calles`;
// Escala de color del visor local: cuántas rutas distintas pasan por la calle (1 ... 20 o más)
export const STREETS_RAMP = [[1, '#5b8def'], [2, '#2ec4b6'], [4, '#9be15d'], [8, '#ffd23f'], [14, '#ff8c42'], [20, '#ff2e63']];
export const STREETS_CREDITS = [INDEPENDENT, 'Trazos de las rutas: ATY (GTFS), servicio programado.', 'Mapa: Protomaps.'];
export const ZONE_COLOR = '#0a6c5b';  // relleno y contorno de la zona elegida (el verde de la web)

// Acceso a paraderos (generado por pipeline/va_y_ven/access_tiles.py): clases de distancia caminando al paradero
// más cercano, las mismas colores y cortes del visor local. ``tick``: etiqueta corta de la escala.
export const ACCESS_BASE = `${DATA_BASE}/acceso`;
export const ACCESS_CLASSES = [
  { label: '200 m o menos', tick: '≤200 m', color: '#2ec4b6', phrase: 'A 200 m o menos caminando' },
  { label: '201 a 400 m', tick: '≤400', color: '#9be15d', phrase: 'De 201 a 400 m caminando' },
  { label: '401 a 800 m', tick: '≤800', color: '#ffd23f', phrase: 'De 401 a 800 m caminando' },
  { label: '801 a 2000 m', tick: '≤2000', color: '#ff8c42', phrase: 'De 801 a 2000 m caminando' },
  { label: 'Más de 2 km o sin conexión', tick: '+2 km', color: '#ff2e63', phrase: 'A más de 2 km caminando, o sin conexión con la red' },
];
export const ACCESS_CREDITS = [INDEPENDENT, 'Paraderos y rutas: ATY (GTFS), servicio programado.', 'Población: INEGI, Censo de Población y Vivienda 2020 (análisis propio).', 'Calles y mapa: Protomaps.'];
