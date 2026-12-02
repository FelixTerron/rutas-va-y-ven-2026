// Vista de análisis: se eligen AGEB en el mapa y se suman sus cifras (población, paraderos, rutas y
// acceso a pie). Privacidad: todo pasa en el navegador y lo elegido no se escribe en la dirección ni se envía.
import { MERIDA, ANALYSIS_CREDITS, ANALYSIS_BASE, ANALYSIS_DAYS, ZONE_COLOR } from './config.js';
import { mapStyle, closeAttribution } from './basemap.js';
import { summarize, access } from './zone.js';
import { safeColor, textOn } from './util.js';

const $ = id => document.getElementById(id);
const fmt = n => n.toLocaleString('es-MX');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const say = (el, msg) => { el.textContent = msg; el.hidden = !msg; };
const empty = () => ({ type: 'FeatureCollection', features: [] });

async function fetchJson(path) {
  const r = await fetch(`${ANALYSIS_BASE}/${path}`);
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

/** Recuadro [[oeste, sur], [este, norte]] de unos polígonos GeoJSON. */
function boundsOf(features) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = c => (typeof c[0] === 'number'
    ? (b[0] = Math.min(b[0], c[0]), b[1] = Math.min(b[1], c[1]), b[2] = Math.max(b[2], c[0]), b[3] = Math.max(b[3], c[1]))
    : c.forEach(walk));
  features.forEach(f => walk(f.geometry.coordinates));
  return [[b[0], b[1]], [b[2], b[3]]];
}

async function main() {
  const hint = $('hint'), statusEl = $('status'), panel = $('zone-panel');
  if (typeof maplibregl === 'undefined') {
    say(hint, 'Falta MapLibre. En la raíz del repo: PYTHONPATH=pipeline uv run python -m va_y_ven.web_vendor');
    return;
  }
  const dayKeys = ANALYSIS_DAYS.map(d => d[0]);
  const dayCache = new Map();
  const loadDay = async day => {
    if (!dayKeys.includes(day)) throw new Error('día desconocido');
    if (!dayCache.has(day)) dayCache.set(day, await fetchJson(`${day}.json`));
    return dayCache.get(day);
  };
  let geo, data;
  let day = dayKeys[0];
  try { [geo, data] = await Promise.all([fetchJson('agebs.geojson'), loadDay(day)]); } catch {
    say(hint, 'No se pudieron cargar los datos de la zona. Revisa tu conexión e intenta de nuevo.');
    return;
  }
  const props = new Map(geo.features.map(f => [f.properties.id, f.properties]));
  const byMun = new Map();
  geo.features.forEach(f => byMun.set(f.properties.mun, [...(byMun.get(f.properties.mun) ?? []), f]));

  let style;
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
      attributionControl: { compact: true, customAttribution: ANALYSIS_CREDITS },
    });
  } catch {
    say(hint, 'Tu navegador no puede mostrar el mapa (necesita WebGL).');
    return;
  }
  closeAttribution(map);
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('error', e => { if (!map.isStyleLoaded()) say(statusEl, 'No se pudo cargar el mapa base. Revisa tu conexión.'); console.error(e.error?.message); });

  // --- controles
  const group = $('day-group'), munSelect = $('mun-select'), clearBtn = $('zone-clear');
  for (const [key, label] of ANALYSIS_DAYS) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.day = key; b.textContent = label;
    b.setAttribute('aria-pressed', String(key === day));
    b.addEventListener('click', () => setDay(key));
    group.append(b);
  }
  const first = document.createElement('option');
  first.value = ''; first.textContent = 'Sumar un municipio completo…';
  munSelect.append(first);
  [...Object.entries(geo.municipios)].sort((a, b) => a[1].localeCompare(b[1], 'es')).forEach(([code, name]) => {
    const o = document.createElement('option');
    o.value = code; o.textContent = `${name} (${byMun.get(code)?.length ?? 0} AGEB)`;
    munSelect.append(o);
  });

  const selected = new Set();
  // El panel empieza cerrado en el celular (solo título y resumen) para no tapar el mapa
  let expanded = !matchMedia('(max-width: 699px)').matches;
  function showMore() {
    $('zone-more').hidden = !expanded;
    $('zone-toggle').setAttribute('aria-expanded', String(expanded));
    $('zone-toggle').textContent = expanded ? 'Ocultar' : 'Ver más';
    $('zone-brief').hidden = expanded || !selected.size;
  }
  $('zone-toggle').addEventListener('click', () => { expanded = !expanded; showMore(); });
  const loaded = new Promise(r => map.once('load', r));

  function render() {
    const has = selected.size > 0;
    clearBtn.disabled = !has;
    $('zone-empty').hidden = has;
    $('zone-body').hidden = !has;
    hint.hidden = true;  // el aviso de carga ya no hace falta: el panel explica qué hacer
    panel.hidden = false;
    $('zone-title').textContent = has ? '' : 'Toca un AGEB o elige un municipio';
    showMore();
    if (!has) return;
    const s = summarize(selected, props, data.agebs);
    const dayLabel = ANALYSIS_DAYS.find(d => d[0] === day)[1].toLowerCase();
    $('zone-title').textContent = `Tu zona: ${fmt(s.n)} AGEB`;
    $('zone-pop').textContent = `${fmt(s.pob)} personas (Censo 2020), en ${fmt(s.n)} AGEB y ${fmt(s.mz)} manzanas.`;
    say($('zone-cut'), s.cut ? `${fmt(s.cut)} de estos AGEB quedan en parte fuera de la zona de servicio de la red peatonal: ${fmt(s.pob - s.pz)} personas no entran en el acceso a pie.` : '');
    $('zone-stops').textContent = `${fmt(s.stops)} paraderos dentro de la zona (${dayLabel}).`;
    routeRows('zone-stop-routes', `Con paradero en la zona (${s.withStop.length})`, s.withStop);
    routeRows('zone-pass-routes', `Solo pasan por la zona, sin parar en ella (${s.passOnly.length})`, s.passOnly);
    const a = access(s);
    $('zone-brief').textContent = `${fmt(s.pob)} personas${a ? ` · ${a.pct.toLocaleString('es-MX')} % a 400 m o menos de un paradero` : ''}`;
    $('zone-access').textContent = a
      ? `${a.pct.toLocaleString('es-MX')} % de las personas está a 400 m o menos caminando de un paradero (${fmt(a.near)} de ${fmt(a.valid)} con calle cercana). Entre ${a.range[0]} y ${a.range[1]} % según la calle del borde por la que salga la gente de cada manzana.`
      : 'No hay personas con calle cercana en esta zona para calcular el acceso a pie.';
    say($('zone-nostreet'), s.noStreet ? `${fmt(s.noStreet)} personas viven en manzanas sin calle cercana en OpenStreetMap y no entran en este porcentaje.` : '');
  }

  function routeRows(listId, heading, routes) {
    $(`${listId}-h`).textContent = heading;
    const ul = $(listId);
    ul.replaceChildren(...routes.map(r => {
      const [name, color] = data.routes[r] ?? ['', ''];
      const li = document.createElement('li');
      const num = document.createElement('span');
      num.className = 'num'; num.textContent = r;
      num.style.background = safeColor(color); num.style.color = textOn(safeColor(color));
      const label = document.createElement('span');
      label.textContent = name;
      li.append(num, label);
      return li;
    }));
    if (!routes.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = 'Ninguna.'; ul.append(li); }
  }

  function setOne(id, on) {
    if (on) selected.add(id); else selected.delete(id);
    map.setFeatureState({ source: 'agebs', id }, { selected: on });
  }
  const toggle = id => { setOne(id, !selected.has(id)); render(); };
  function selectMany(ids) { ids.filter(id => props.has(id)).forEach(id => setOne(id, true)); render(); }
  function clearAll() { [...selected].forEach(id => setOne(id, false)); render(); }

  let dayRequest = 0;
  async function setDay(key) {
    if (key === day) return;
    const mine = ++dayRequest;  // si se pulsan dos días seguidos, solo vale el último
    let loadedDay;
    try { loadedDay = await loadDay(key); } catch {
      if (mine === dayRequest) say(statusEl, 'No se pudieron cargar los datos de ese día. Intenta de nuevo.');
      return;
    }
    if (mine !== dayRequest) return;
    say(statusEl, '');
    data = loadedDay;
    day = key;
    for (const b of group.children) b.setAttribute('aria-pressed', String(b.dataset.day === key));
    render();
  }

  munSelect.addEventListener('change', () => {
    const features = byMun.get(munSelect.value);
    munSelect.value = '';
    if (!features) return;
    loaded.then(() => {
      selectMany(features.map(f => f.properties.id));
      map.fitBounds(boundsOf(features), { padding: 40, maxZoom: 14, duration: reduceMotion ? 0 : 700 });
    });
  });
  clearBtn.addEventListener('click', clearAll);

  await loaded;
  map.addSource('agebs', { type: 'geojson', data: { type: 'FeatureCollection', features: geo.features }, promoteId: 'id' });
  const on = ['boolean', ['feature-state', 'selected'], false];
  map.addLayer({ id: 'agebs-fill', type: 'fill', source: 'agebs', paint: { 'fill-color': ZONE_COLOR, 'fill-opacity': ['case', on, 0.4, 0.06] } });
  map.addLayer({ id: 'agebs-line', type: 'line', source: 'agebs', paint: { 'line-color': ZONE_COLOR, 'line-opacity': 0.8, 'line-width': ['case', on, 2.5, 0.8] } });
  map.on('click', e => {
    const f = map.queryRenderedFeatures(e.point, { layers: ['agebs-fill'] })[0];
    if (f) toggle(f.properties.id);
  });
  map.on('mousemove', e => { map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: ['agebs-fill'] }).length ? 'pointer' : ''; });

  window.vanyven = {  // para la prueba de humo (pipeline/tests/web_smoke.mjs)
    map,
    zone: {
      selected: () => [...selected], select: selectMany, clear: clearAll, setDay,
      day: () => day, summary: () => summarize(selected, props, data.agebs), gold: () => data.gold,
      props: id => props.get(id),
    },
  };
  render();
}

main();
