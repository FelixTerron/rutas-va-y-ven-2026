// Vista «Rutas por calle»: cada calle con servicio, coloreada por cuántas rutas distintas pasan por ella.
// Privacidad: tocar una calle no pide nada al servidor (solo se carga el archivo del día) ni se escribe en la dirección.
import { MERIDA, STREETS_BASE, STREETS_CREDITS, STREETS_RAMP, DAYS } from './config.js';
import { mapStyle, closeAttribution } from './basemap.js';
import { fillRouteRows } from './route-rows.js';
import { createDays } from './days.js';
import { bindToggle } from './panel.js';

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('es-MX');
const say = (el, msg) => { el.textContent = msg; el.hidden = !msg; };
const HIT_PX = 10;  // al tocar, se busca la calle en un cuadro de este radio

async function main() {
  const hint = $('hint'), statusEl = $('status'), panel = $('street-panel'), card = $('street-card');
  if (typeof maplibregl === 'undefined') {
    say(hint, 'Falta MapLibre. En la raíz del repo: PYTHONPATH=pipeline uv run python -m va_y_ven.web_vendor');
    return;
  }
  const dayKeys = DAYS.map(d => d[0]);
  const cache = new Map();
  const loadDay = async day => {
    if (!dayKeys.includes(day)) throw new Error('día desconocido');
    if (!cache.has(day)) {
      const r = await fetch(`${STREETS_BASE}/${day}.json`);
      if (!r.ok) throw new Error(`${day}: HTTP ${r.status}`);
      cache.set(day, await r.json());
    }
    return cache.get(day);
  };
  let data, style;
  try { data = await loadDay(dayKeys[0]); } catch {
    say(hint, 'No se pudieron cargar los datos de las calles. Revisa tu conexión e intenta de nuevo.');
    return;
  }
  try { style = await mapStyle(); } catch (e) {
    console.error(e.message ?? e);
    say(hint, 'No se pudo cargar el mapa base. Revisa tu conexión e intenta de nuevo.');
    return;
  }
  let map;
  try {
    map = new maplibregl.Map({
      container: 'map', style, center: MERIDA.center, minZoom: 8, maxZoom: 18,
      zoom: innerWidth < 600 ? MERIDA.zoomNarrow : MERIDA.zoom, dragRotate: false, pitchWithRotate: false,
      attributionControl: { compact: true, customAttribution: STREETS_CREDITS },
    });
  } catch {
    say(hint, 'Tu navegador no puede mostrar el mapa (necesita WebGL).');
    return;
  }
  closeAttribution(map);
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('error', e => { if (!map.isStyleLoaded()) say(statusEl, 'No se pudo cargar el mapa base. Revisa tu conexión.'); console.error(e.error?.message); });
  const loaded = new Promise(r => map.once('load', r));

  // --- escala (la misma del visor local) y deslizador
  $('ramp').style.background = `linear-gradient(90deg, ${STREETS_RAMP.map(([, c]) => c).join(', ')})`;
  const ticks = document.querySelector('.ticks');
  STREETS_RAMP.forEach(([n], i) => { const t = document.createElement('span'); t.textContent = i === STREETS_RAMP.length - 1 ? `${n}+` : n; ticks.append(t); });
  const slider = $('min');
  const minFilter = () => ['>=', ['get', 'n'], Number(slider.value)];

  // --- ficha de la calle tocada
  const narrow = matchMedia('(max-width: 699px)');
  const empty = { type: 'FeatureCollection', features: [] };
  function closeCard() {
    card.hidden = true;
    panel.hidden = false;
    map.getSource('pick')?.setData(empty);
  }
  function openCard(p, lngLat) {
    const routes = p.r.split(',');
    $('card-title').textContent = `${routes.length} ${routes.length === 1 ? 'ruta pasa' : 'rutas pasan'} por esta calle`;
    fillRouteRows($('card-routes'), routes, r => data.routes[r]);
    card.hidden = false;
    panel.hidden = narrow.matches;  // en el celular la ficha ocupa el lugar del panel
    map.getSource('pick').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: [lngLat.lng, lngLat.lat] } });
    hint.hidden = true;
  }
  $('card-close').addEventListener('click', closeCard);

  // --- día de servicio
  const showMore = bindToggle($('street-toggle'), $('street-more'));
  function renderStats() {
    const s = data.stats, dayLabel = DAYS.find(d => d[0] === days.day())[1];
    $('street-stats').textContent = `${dayLabel}: unos ${fmt(s.km)} km de calle con servicio. En ${s.single_pct.toLocaleString('es-MX')} % de esa calle pasa una sola ruta; la mediana es de ${s.median} rutas y el máximo, ${s.max}.`;
    slider.max = Math.max(s.max, 2);
    if (Number(slider.value) > Number(slider.max)) slider.value = slider.max;
    $('minv').textContent = slider.value;
  }
  const days = createDays({
    group: $('day-group'), days: DAYS, load: loadDay,
    onChange(loadedDay) {
      say(statusEl, '');
      data = loadedDay;
      renderStats();
      map.getSource('calles').setData(data);
      map.setFilter('calles-line', minFilter());
      closeCard();
    },
    onError() { say(statusEl, 'No se pudieron cargar los datos de ese día. Intenta de nuevo.'); },
  });
  map.resize();  // los botones de día agrandan la barra de arriba: el lienzo se ajusta a lo que quedó

  await loaded;
  map.addSource('calles', { type: 'geojson', data });
  map.addSource('pick', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'calles-line', type: 'line', source: 'calles', filter: minFilter(),
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'n'] },  // las de más rutas, encima
    paint: {
      'line-color': ['interpolate', ['linear'], ['get', 'n'], ...STREETS_RAMP.flat()],
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 13, 2.5, 16, 5, 18, 8],
    },
  });
  map.addLayer({ id: 'pick-ring', type: 'circle', source: 'pick', paint: { 'circle-radius': 13, 'circle-opacity': 0, 'circle-stroke-color': '#111111', 'circle-stroke-width': 3 } });

  const hits = point => map.queryRenderedFeatures([[point.x - HIT_PX, point.y - HIT_PX], [point.x + HIT_PX, point.y + HIT_PX]], { layers: ['calles-line'] });
  const best = point => hits(point).sort((a, b) => b.properties.n - a.properties.n)[0];  // con varias calles cerca, la de más rutas
  map.on('click', e => { const f = best(e.point); if (f) openCard(f.properties, e.lngLat); else closeCard(); });
  map.on('mousemove', e => { map.getCanvas().style.cursor = hits(e.point).length ? 'pointer' : ''; });
  slider.addEventListener('input', () => { $('minv').textContent = slider.value; map.setFilter('calles-line', minFilter()); closeCard(); });

  say(hint, 'Toca una calle para ver cuántas rutas pasan por ella.');
  renderStats();
  panel.hidden = false;
  showMore();
  window.vanyven = {  // para la prueba de humo (pipeline/tests/web_smoke.mjs)
    map,
    streets: {
      day: days.day, setDay: days.set, data: () => data, min: () => Number(slider.value),
      setMin(v) { slider.value = v; slider.dispatchEvent(new Event('input')); },
      cardOpen: () => !card.hidden,
    },
  };
}

main();
