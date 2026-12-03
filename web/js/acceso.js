// Vista «Acceso a paraderos»: cada calle coloreada por la distancia caminando al paradero más cercano.
// Las calles vienen de un PMTiles por día (solo se bajan las teselas que se ven); los paraderos y las cifras, de un
// JSON por día. Privacidad: tocar una calle o un paradero no pide nada al servidor ni se escribe en la dirección.
import { MERIDA, ACCESS_BASE, ACCESS_CLASSES, ACCESS_CREDITS, DAYS } from './config.js';
import { mapStyle, closeAttribution } from './basemap.js';
import { fillRouteRows } from './route-rows.js';
import { createDays } from './days.js';
import { bindToggle } from './panel.js';

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('es-MX');
const pct = n => n.toLocaleString('es-MX', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const say = (el, msg) => { el.textContent = msg; el.hidden = !msg; };
const HIT_STREET_PX = 10, HIT_STOP_PX = 14;  // al tocar, se busca en un cuadro de este radio
const STOPS_MINZOOM = 13;

async function main() {
  const hint = $('hint'), statusEl = $('status'), panel = $('access-panel'), card = $('access-card');
  if (typeof maplibregl === 'undefined') {
    say(hint, 'Falta MapLibre. En la raíz del repo: PYTHONPATH=pipeline uv run python -m va_y_ven.web_vendor');
    return;
  }
  const dayKeys = DAYS.map(d => d[0]);
  const cache = new Map();
  const loadDay = async day => {
    if (!dayKeys.includes(day)) throw new Error('día desconocido');
    if (!cache.has(day)) {
      const r = await fetch(`${ACCESS_BASE}/${day}.json`);
      if (!r.ok) throw new Error(`${day}: HTTP ${r.status}`);
      cache.set(day, await r.json());
    }
    return cache.get(day);
  };
  const tilesUrl = day => `pmtiles://${new URL(`${ACCESS_BASE}/${day}.pmtiles`, location.href).href}`;
  const stopsGeoJson = info => ({
    type: 'FeatureCollection',
    features: info.stops.map(([id, lat, lon, name, r]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { id, name, r } })),
  });

  let info, style;
  try { info = await loadDay(dayKeys[0]); } catch {
    say(hint, 'No se pudieron cargar los datos del acceso a paraderos. Revisa tu conexión e intenta de nuevo.');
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
      container: 'map', style, center: MERIDA.center, minZoom: 10, maxZoom: 18,  // las teselas empiezan en el zoom 10
      zoom: innerWidth < 600 ? MERIDA.zoomNarrow : MERIDA.zoom, dragRotate: false, pitchWithRotate: false,
      attributionControl: { compact: true, customAttribution: ACCESS_CREDITS },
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

  // --- escala (las cinco clases del visor local)
  const bar = $('classbar'), ticks = $('classticks');
  ACCESS_CLASSES.forEach(c => {
    const seg = document.createElement('span'); seg.style.background = c.color; bar.append(seg);
    const t = document.createElement('span'); t.textContent = c.tick; ticks.append(t);
  });

  // --- ficha: de una calle (su clase) o de un paradero (nombre y rutas)
  const narrow = matchMedia('(max-width: 699px)');
  const empty = { type: 'FeatureCollection', features: [] };
  let cardKind = null;
  function closeCard() {
    card.hidden = true; cardKind = null;
    panel.hidden = false;
    map.getSource('pick')?.setData(empty);
  }
  function showCard(kind, at) {
    cardKind = kind; card.hidden = false;
    panel.hidden = narrow.matches;  // en el celular la ficha ocupa el lugar del panel
    map.getSource('pick').setData({ type: 'Feature', geometry: { type: 'Point', coordinates: at } });
    hint.hidden = true;
  }
  function openStreet(c, lngLat) {
    $('card-title').textContent = ACCESS_CLASSES[c].phrase;
    $('card-sub').textContent = c === 4 ? 'Distancia por las calles de OpenStreetMap hasta el paradero más cercano con servicio ese día.' : 'Hasta el paradero más cercano con servicio ese día, por las calles de OpenStreetMap.';
    $('card-routes-h').hidden = $('card-routes').hidden = true;
    showCard('street', [lngLat.lng, lngLat.lat]);
  }
  function openStop(p, coords) {
    $('card-title').textContent = p.name || 'Paradero sin nombre';
    $('card-sub').textContent = `Paradero ${p.id}`;
    const routes = p.r.split(',');
    fillRouteRows($('card-routes'), routes, r => info.routes[r]);
    $('card-routes-h').hidden = $('card-routes').hidden = false;
    showCard('stop', coords);
  }
  $('card-close').addEventListener('click', closeCard);

  // --- panel de cifras del día
  const showMore = bindToggle($('access-toggle'), $('access-more'));
  function renderPanel() {
    const g = info.gold, dayLabel = DAYS.find(d => d[0] === days.day())[1];
    const km = info.km, kmTotal = km.reduce((a, b) => a + b, 0);
    $('access-brief').textContent = `${pct(g.le400)} % de las personas, a 400 m o menos caminando`;
    $('access-rows').replaceChildren(...ACCESS_CLASSES.map((c, i) => {
      const tr = document.createElement('tr'), name = document.createElement('td'), sw = document.createElement('span'), label = document.createElement('span');
      sw.className = 'sw'; sw.style.background = c.color; label.textContent = c.label; name.append(sw, label);
      const people = document.createElement('td'), street = document.createElement('td');
      people.textContent = `${pct(g.pct[i])} %`; street.textContent = `${pct(km[i] / kmTotal * 100)} %`;
      tr.append(name, people, street);
      return tr;
    }));
    $('access-range').textContent = `Entre ${g.le400_range[0]} y ${g.le400_range[1]} % de las personas vive a 400 m o menos, según la calle del borde por la que salga la gente de cada manzana.`;
    $('access-stats').textContent = `${dayLabel}: ${fmt(g.total)} personas en la zona analizada, ${fmt(info.stops.length)} paraderos con servicio y unos ${fmt(Math.round(kmTotal))} km de calle. ${fmt(g.no_street)} personas viven en manzanas sin calle cercana en OpenStreetMap y no entran en los porcentajes.`;
  }
  const days = createDays({
    group: $('day-group'), days: DAYS, load: loadDay,
    onChange(loadedDay, key) {
      say(statusEl, '');
      info = loadedDay;
      renderPanel();
      map.getSource('acceso').setUrl(tilesUrl(key));
      map.getSource('paraderos').setData(stopsGeoJson(info));
      closeCard();
    },
    onError() { say(statusEl, 'No se pudieron cargar los datos de ese día. Intenta de nuevo.'); },
  });
  map.resize();  // los botones de día agrandan la barra de arriba: el lienzo se ajusta a lo que quedó

  await loaded;
  map.addSource('acceso', { type: 'vector', url: tilesUrl(days.day()) });
  map.addSource('paraderos', { type: 'geojson', data: stopsGeoJson(info) });
  map.addSource('pick', { type: 'geojson', data: empty });
  map.addLayer({
    id: 'acceso-line', type: 'line', source: 'acceso', 'source-layer': 'acceso',
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['-', 4, ['get', 'c']] },  // las más cercanas, encima
    paint: {
      'line-color': ['match', ['get', 'c'], ...ACCESS_CLASSES.slice(0, -1).flatMap((c, i) => [i, c.color]), ACCESS_CLASSES.at(-1).color],
      'line-width': ['interpolate', ['linear'], ['zoom'], 10, 0.4, 12, 0.8, 14, 1.6, 16, 3.5, 18, 7],
    },
  });
  map.addLayer({
    id: 'paraderos', type: 'circle', source: 'paraderos', minzoom: STOPS_MINZOOM,
    paint: {
      'circle-color': '#ffffff', 'circle-stroke-color': '#111111', 'circle-stroke-width': 1.5,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 2.5, 16, 5, 18, 8],
    },
  });
  map.addLayer({ id: 'pick-ring', type: 'circle', source: 'pick', paint: { 'circle-radius': 13, 'circle-opacity': 0, 'circle-stroke-color': '#111111', 'circle-stroke-width': 3 } });

  const around = (point, px, layer) => map.queryRenderedFeatures([[point.x - px, point.y - px], [point.x + px, point.y + px]], { layers: [layer] });
  map.on('click', e => {
    const stop = around(e.point, HIT_STOP_PX, 'paraderos')[0];  // un paradero gana a la calle que pasa debajo
    if (stop) { openStop(stop.properties, stop.geometry.coordinates); return; }
    const street = around(e.point, HIT_STREET_PX, 'acceso-line')[0];
    if (street) openStreet(Number(street.properties.c), e.lngLat); else closeCard();
  });
  map.on('mousemove', e => { map.getCanvas().style.cursor = around(e.point, HIT_STREET_PX, 'paraderos').length || around(e.point, HIT_STREET_PX, 'acceso-line').length ? 'pointer' : ''; });

  say(hint, 'Toca una calle para ver su distancia a un paradero. Acércate para ver los paraderos.');
  renderPanel();
  panel.hidden = false;
  showMore();
  window.vanyven = {  // para la prueba de humo (pipeline/tests/web_smoke.mjs)
    map,
    access: { day: days.day, setDay: days.set, info: () => info, cardKind: () => cardKind, cardOpen: () => !card.hidden },
  };
}

main();
