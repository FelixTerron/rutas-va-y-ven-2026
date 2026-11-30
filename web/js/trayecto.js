// Página «Tu trayecto»: eliges hasta 3 rutas y se arma una tarjeta para compartir.
// Privacidad: elegir una ruta NO pide nada al servidor. Se cargan siempre los mismos tres archivos
// (rutas, siluetas y colonias de todas) y todo lo demás pasa en el navegador; tampoco se escribe la
// elección en la dirección de la página.
import { DATA_BASE, TRIP_MAX_ROUTES, TRIP_CARD_COLONIAS, SITE_URL, TRIP_THEME, TRIP_TEST_PHRASE } from './config.js';
import { isRouteNumber, safeColor, textOn } from './util.js';
import { createSelector } from './selector.js';
import { pickColonias } from './trip.js';
import { drawCard } from './trip-card.js';

const $ = id => document.getElementById(id);
const say = msg => { $('trip-status').textContent = msg; };

async function fetchJson(name) {
  const r = await fetch(`${DATA_BASE}/${name}`);
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}

async function main() {
  let index, shapes, colonias;
  try {
    [index, shapes, colonias] = await Promise.all([fetchJson('index.json'), fetchJson('shapes.json'), fetchJson('colonias.json')]);
  } catch {
    say('No se pudieron cargar los datos. Revisa tu conexión e intenta de nuevo.');
    return;
  }
  const info = new Map(index.map(r => [r[0], r]));
  const chosen = [];
  let blobReady = Promise.resolve(null);

  const selector = createSelector(index, { onSelect: add, onClear() {} });

  function add(num) {
    selector.setSelected(null);  // el campo queda libre para elegir la siguiente
    if (!isRouteNumber(num) || !info.has(num)) return;
    if (chosen.includes(num)) { say(`La ruta ${num} ya está en tu trayecto.`); return; }
    if (chosen.length >= TRIP_MAX_ROUTES) {
      say(`Puedes elegir hasta ${TRIP_MAX_ROUTES} rutas. Quita una para elegir otra.`);
      return;
    }
    chosen.push(num);
    say('');
    render();
  }

  function remove(num) {
    chosen.splice(chosen.indexOf(num), 1);
    say('');
    render();
    $('route-input').focus();
  }

  function render() {
    const list = $('trip-routes');
    list.replaceChildren(...chosen.map(num => {
      const [, name, color] = info.get(num);
      const li = document.createElement('li');
      const badge = document.createElement('span');
      badge.className = 'num';
      badge.textContent = num;
      badge.style.background = safeColor(color);
      badge.style.color = textOn(safeColor(color));
      const label = document.createElement('span');
      label.className = 'name';
      label.textContent = name;
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.setAttribute('aria-label', `Quitar la ruta ${num}`);
      x.addEventListener('click', () => remove(num));
      li.append(badge, label, x);
      return li;
    }));
    const any = chosen.length > 0;
    $('trip-empty').hidden = any;
    $('trip-card').hidden = !any;
    $('trip-save').disabled = !any;
    const names = pickColonias(chosen.map(n => colonias.routes[n] ?? []), TRIP_CARD_COLONIAS);
    $('trip-colonias-box').hidden = !names.length;
    $('trip-colonias').textContent = names.join(' · ');
    if (!any) return;
    const canvas = $('trip-canvas');
    drawCard(canvas, {
      routes: chosen.map(n => ({ num: n, color: info.get(n)[2] })),
      lines: chosen.map(n => shapes[n] ?? []),  // cada ruta: lista de trazos (uno por sentido)
      colonias: names,
      phrase: TRIP_TEST_PHRASE,
    }, TRIP_THEME, SITE_URL);
    canvas.setAttribute('aria-label', `Tarjeta de tu trayecto: rutas ${chosen.join(', ')}${names.length ? `; algunas colonias: ${names.join(', ')}` : ''}.`);
    blobReady = new Promise(ok => canvas.toBlob(ok, 'image/png'));  // lista antes del toque: el celular exige que compartir sea inmediato
  }

  function download(blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tu-trayecto.png';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  $('trip-save').addEventListener('click', async () => {
    const blob = await blobReady;
    if (!blob) { say('No se pudo crear la imagen.'); return; }
    const file = new File([blob], 'tu-trayecto.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Tu trayecto' }); } catch (e) { if (e.name !== 'AbortError') download(blob); }
    } else download(blob);
  });

  window.vanyven = { trip: { chosen: () => [...chosen], blob: () => blobReady } };  // para la prueba de humo
  render();
}

main();
