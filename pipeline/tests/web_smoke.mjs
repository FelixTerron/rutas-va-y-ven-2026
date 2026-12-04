// Prueba de humo de la web pública (Vanyven), sin dependencias: sirve web/ y los datos ligeros con un
// servidor propio de Node (solo esas dos carpetas, nunca el GTFS crudo), abre Chrome sin ventana en
// tamaño de celular y de escritorio y comprueba lo que importa: que la búsqueda y la ficha funcionan,
// que hay una sola ficha abierta, que nada se sale de la pantalla, que no hay errores y que la
// página de inicio sigue siendo ligera. No necesita internet (el mapa base es propio).
//
// Antes: PYTHONPATH=pipeline uv run python -m va_y_ven.public_data, ... -m va_y_ven.web_vendor y ... -m va_y_ven.basemap
// Uso (desde la raíz del repo; ver CLAUDE.md para activar Node):
//   node pipeline/tests/web_smoke.mjs
// Sale con código 1 si algo falla.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openChrome, sleep } from './cdp.mjs';
import { filterRoutes, normalize } from '../../web/js/search.js';
import { isRouteNumber, safeColor, textOn } from '../../web/js/util.js';
import { createVotes, sampleCounts, topCategories } from '../../web/js/votes.js';
import { VOTE_CATEGORIES, VOTE_MAX_STOPS_PER_ROUTE, VOTE_TOP, TRIP_MAX_ROUTES, TRIP_CARD_COLONIAS, SITE_URL } from '../../web/js/config.js';
import { fitLines, pickColonias, wrapText } from '../../web/js/trip.js';
import { access, nearShare, summarize } from '../../web/js/zone.js';

const root = resolve(import.meta.dirname, '../..');
const HOME_BUDGET_KB = 150;  // la página de inicio (sin mapa), comprimida; propuesta de diseño, ver DECISIONS.md
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.pbf': 'application/x-protobuf' };

const failures = [];
const check = (ok, what, detail = '') => {
  console.log(`${ok ? 'ok   ' : 'FALLA'} ${what}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures.push(what);
};

// --- Servidor: solo /web/ y /data/processed/public/; anota cuánto pesó (comprimido) cada archivo
const served = new Map();
const wire = new Map();  // bytes enviados por rangos (PMTiles), por archivo: el peso real de lo que baja el mapa
const allowed = [join(root, 'web') + sep, join(root, 'data/processed/public') + sep];
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = resolve(root, '.' + path);
  res.setHeader('Cache-Control', 'no-store');  // que cada carga se mida completa
  if (path === '/favicon.ico') return res.writeHead(204).end();
  if (!allowed.some(a => file.startsWith(a))) return res.writeHead(404).end('no');
  try {
    const body = await readFile(file);
    served.set(path, gzipSync(body).length);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');  // PMTiles pide el mapa por rangos
    if (!m) return res.writeHead(200, { 'Content-Type': type }).end(body);
    const a = +m[1], b = m[2] === '' ? body.length - 1 : Math.min(+m[2], body.length - 1);
    wire.set(path, (wire.get(path) ?? 0) + (b - a + 1));
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${a}-${b}/${body.length}` }).end(body.subarray(a, b + 1));
  } catch { res.writeHead(404).end('no'); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let chrome;
const dog = setTimeout(async () => { console.error('FALLA: tiempo agotado (300 s)'); await chrome?.close(); process.exit(1); }, 300_000);

try {
  // --- Funciones puras (sin navegador)
  check(normalize('Periférico ÑANDÚ') === 'periferico nandu', 'normalize quita acentos y mayúsculas');
  const idx = [['1', 'Centro - Norte', 'FF0000'], ['10', 'Xmatkuil', 'DB3A2F'], ['100', 'Periférico', '000000'], ['2', 'Calle 10', '00FF00']];
  const nums = q => filterRoutes(idx, q).map(r => r[0]).join(',');
  check(nums('10') === '10,100', 'buscar «10»: primero el número exacto y luego los que empiezan igual; solo por número', nums('10'));
  check(nums('periferico') === '100' && nums('ruta 10') === '10,100' && nums('xm zzz') === '' && nums('xm tku') === '10', 'buscar por nombre sin acentos y con «ruta 10»');
  check(nums('') === '1,10,100,2' && nums('zzz') === '', 'sin texto salen todas; sin coincidencias, ninguna');
  check(safeColor('DB3A2F') === '#DB3A2F' && safeColor('red;x') === '#555555', 'safeColor rechaza lo que no es un color hexadecimal');
  check(isRouteNumber('10') && !isRouteNumber('../x') && !isRouteNumber('1a') && !isRouteNumber(10), 'isRouteNumber solo acepta dígitos');
  check(textOn('#ffffff') === '#111111' && textOn('#000000') === '#ffffff', 'textOn elige el texto con más contraste');

  // --- Votos: reglas puras (sin navegador)
  const cats = ['a', 'b', 'c', 'd', 'e'].map(key => ({ key, label: key.toUpperCase() }));
  check(topCategories({ a: 5, b: 5, c: 1, d: 9, e: 0 }, cats, 3).map(c => c.key).join() === 'd,a,b', 'votos: salen las 3 más votadas (empate: manda el orden de la lista)');
  check(topCategories({ a: 0, b: 0 }, cats, 3).length === 0 && topCategories({}, cats, 3).length === 0, 'votos: nunca sale una categoría con 0 votos (ni hay sección sin votos)');
  check(topCategories({ a: 2, b: 1 }, cats, 3).length === 2, 'votos: con menos de 3 categorías con votos salen solo esas');
  const samples = Array.from({ length: 300 }, (_, i) => sampleCounts(String(i), VOTE_CATEGORIES));
  const nonzero = s => Object.values(s).filter(n => n > 0).length;
  check(samples.some(s => nonzero(s) === 0) && samples.some(s => nonzero(s) > VOTE_TOP) && samples.some(s => nonzero(s) > 0 && nonzero(s) <= VOTE_TOP) && samples.every(s => Object.values(s).every(n => Number.isInteger(n) && n >= 0)),
    'votos de ejemplo: hay paraderos sin votos, con pocas y con más de 3 categorías; sin negativos');
  check(JSON.stringify(sampleCounts('179', VOTE_CATEGORIES)) === JSON.stringify(sampleCounts('179', VOTE_CATEGORIES)), 'votos de ejemplo: no cambian entre cargas');
  const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };
  const mk = (storage, max = 2) => createVotes({ categories: cats, maxPerRoute: max, storage });
  const st = memory(), v = mk(st);
  const before = (await v.counts('1')).a ?? 0;
  v.toggle('1', 'a', '10');
  const afterOn = (await v.counts('1')).a;
  v.toggle('1', 'a', '10');
  const afterOff = (await v.counts('1')).a ?? 0;
  v.toggle('1', 'a', '10');
  check(afterOn === before + 1 && afterOff === before && (await v.counts('1')).a === before + 1, 'votos: tocar alterna (suma, resta, suma)');
  check(mk(st).has('1', 'a') && !mk(st).has('1', 'b'), 'votos: lo que votaste se recuerda al recargar (almacenamiento)');
  v.toggle('2', 'a', '10');
  check(v.toggle('3', 'a', '10').reason === 'limit', 'votos: el tope por ruta bloquea un paradero nuevo (con tope 2)');
  check(v.toggle('2', 'b', '10').ok && v.has('2', 'b'), 'votos: en un paradero ya votado se pueden votar más categorías aunque se llegó al tope');
  check(v.toggle('3', 'a', '11').ok, 'votos: el cupo es por ruta (otra ruta aún tiene cupo)');
  v.toggle('2', 'a', '10'); v.toggle('2', 'b', '10');  // retira todos los votos del paradero 2: libera su cupo
  check(v.toggle('4', 'a', '10').ok, 'votos: retirar todos los votos de un paradero libera su cupo de la ruta');
  check(v.toggle('9', 'a', null).reason === 'noroute' && v.toggle('9', 'zzz', '10').reason === 'unknown', 'votos: sin ruta o con categoría inventada no se vota');
  const dirty = memory();
  dirty.setItem('vanyven.votos.v1', JSON.stringify({ 5: { route: '../x', cats: ['a'] }, 6: { route: '10', cats: ['zzz'] }, 7: 'x', 8: { route: '10', cats: ['a', 'a', 'q'] } }));
  const vd = mk(dirty);
  check(!vd.has('5', 'a') && !vd.has('6', 'zzz') && vd.has('8', 'a'), 'votos: lo guardado se valida (ruta inválida y categorías desconocidas se descartan)');
  const broken = memory(); broken.setItem('vanyven.votos.v1', '{no es json');
  check(!mk(broken).has('1', 'a') && mk({ getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } }).toggle('1', 'a', '10').ok && mk(undefined).toggle('1', 'a', '10').ok,
    'votos: con almacenamiento dañado, bloqueado o ausente no falla (vale en esta visita)');

  // --- «Tu trayecto»: lógica pura
  check(pickColonias([['Centro', 'Itzimná', 'Montejo'], ['centro', 'Caucel'], ['Xmatkuil']], 5).join() === 'Centro,Xmatkuil,Itzimná,Caucel,Montejo',
    'trayecto: las colonias se toman por turnos entre rutas, sin repetir el mismo nombre (aunque cambien acentos o mayúsculas)');
  check(pickColonias([['A', 'B', 'C', 'D']], 2).join() === 'A,B' && pickColonias([[], []], 3).length === 0, 'trayecto: pickColonias respeta el tope y las rutas sin colonias');
  const fit = fitLines([[[-89.7, 20.9], [-89.5, 21.1]]], { x: 100, y: 100, w: 400, h: 200 })[0];
  const inBox = fit.every(([x, y]) => x >= 99.9 && x <= 500.1 && y >= 99.9 && y <= 300.1);
  check(inBox && fit[1][1] < fit[0][1], 'trayecto: las líneas caben en el recuadro y el norte queda arriba');
  const wide = fitLines([[[0, 0], [1, 0]], [[0, 0], [0, 1]]], { x: 0, y: 0, w: 100, h: 100 });
  check(Math.abs((wide[0][1][0] - wide[0][0][0]) - (wide[1][0][1] - wide[1][1][1])) < 0.01, 'trayecto: no se deforman (1° de longitud y de latitud miden lo mismo en el recuadro cerca del ecuador)');
  const measure = s => s.length * 10;
  check(wrapText('uno dos tres cuatro', 100, measure).join('|') === 'uno dos|tres|cuatro', 'trayecto: wrapText parte en líneas del ancho dado');
  const cut = wrapText('uno dos tres cuatro cinco seis', 100, measure, 2);
  check(cut.length === 2 && cut[1].endsWith('…') && measure(cut[1]) <= 100, 'trayecto: wrapText corta con «…» al pasar el máximo de líneas');

  // --- Análisis: lógica pura de la zona
  const zp = new Map([['A', { pob: 100, pz: 100, mz: 3 }], ['B', { pob: 50, pz: 40, mz: 2 }]]);
  const zh = (...n) => [...n, ...Array(21 - n.length).fill(0)];
  const zr = {
    A: [2, ['3', '26'], ['40'], zh(10, 20, 30, 40, 100), zh(15, 25, 30, 40, 90), zh(5, 15, 30, 40, 110), 7],
    B: [1, ['40'], ['9', '3'], zh(0, 0, 0, 0, 0, 50), zh(0, 0, 0, 0, 0, 50), zh(0, 0, 0, 0, 0, 50), 0],
  };
  const zs = summarize(['A', 'B', 'X'], zp, zr);
  check(zs.n === 2 && zs.pob === 150 && zs.pz === 140 && zs.mz === 5 && zs.stops === 3 && zs.noStreet === 7 && zs.cut === 1,
    'análisis: summarize suma población, manzanas, paraderos y personas sin calle, cuenta los AGEB cortados e ignora los desconocidos');
  check(zs.withStop.join() === '3,26,40' && zs.passOnly.join() === '9',
    'análisis: las rutas salen en orden numérico y una ruta con paradero en otro AGEB de la zona no se repite como «solo pasa»');
  const za = access(zs);
  check(za.pct === 40 && za.range.join() === '36,44' && za.near === 100 && za.valid === 250 && nearShare(zh(1, 1, 1, 1, 6), 4) === 40,
    'análisis: el acceso a ≤ 400 m sale del histograma (central, y rango peor-mejor calle del borde)', JSON.stringify(za));
  check(access(summarize([], zp, zr)) === null && access(summarize(['B'], zp, { B: [0, [], [], zh(), zh(), zh(), 5] })) === null,
    'análisis: sin personas con calle cercana no hay porcentaje (no se inventa uno)');

  chrome = await openChrome({ captureLog: true });
  const { send, ev, jsErrors } = chrome;
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });  // sin ventana, la página no tendría foco
  const waitFor = async (expr, what, ms = 60_000) => {
    for (let t = 0; t < ms; t += 250) { if (await ev(expr)) return true; await sleep(250); }
    check(false, `tiempo agotado esperando: ${what}`); return false;
  };
  const go = async url => { served.clear(); wire.clear(); await send('Page.navigate', { url: base + url }); await waitFor('document.readyState==="complete"', 'carga de ' + url); };
  const visible = sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return !!e && !e.hidden && e.getBoundingClientRect().height>0})()`);
  const apart = (a, b) => ev(`(()=>{const x=document.querySelector(${JSON.stringify(a)}).getBoundingClientRect(),y=document.querySelector(${JSON.stringify(b)}).getBoundingClientRect();
    return x.right<=y.left||y.right<=x.left||x.bottom<=y.top||y.bottom<=x.top})()`);
  const noOverflow = () => ev('document.documentElement.scrollWidth<=innerWidth');
  const key = async (k, vk, text) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: vk, ...(type === 'keyDown' && text ? { text } : {}) }); };
  const type = async text => { await ev('document.getElementById("route-input").focus(); document.getElementById("route-input").select()'); await send('Input.insertText', { text }); };
  const options = () => ev('[...document.querySelectorAll("#route-list li[data-route]")].map(l=>l.dataset.route)');

  for (const vp of [{ name: 'celular 390×844', w: 390, h: 844, mobile: true }, { name: 'escritorio 1280×700', w: 1280, h: 700, mobile: false }]) {
    console.log(`\n== ${vp.name}`);
    await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: vp.mobile ? 2 : 1, mobile: vp.mobile });
    await send('Emulation.setTouchEmulationEnabled', { enabled: vp.mobile });
    const tap = async (x, y) => {
      if (vp.mobile) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    };

    // El lienzo del mapa debe medir lo mismo que su contenedor (si no, el centro del mapa queda corrido)
    const canvasFits = () => ev('(()=>{const m=vanyven.map,c=m.getCanvas(),k=m.getContainer();return c.clientHeight===k.clientHeight&&c.clientWidth===k.clientWidth})()');

    // Créditos: dentro del ícono (i) del mapa (compacto: cerrado hasta tocarlo), sin pie aparte
    const creditsOk = async words => {
      const t = await ev('(()=>{const a=document.querySelector(".maplibregl-ctrl-attrib");return a&&{compact:a.classList.contains("maplibregl-compact")&&!a.classList.contains("maplibregl-compact-show"),text:a.textContent,footer:!!document.querySelector("footer, details.credits")}})()');
      if (!t || !t.compact || t.footer || !/no pertenece ni está afiliado a la ATY, a ningún gobierno ni a ningún partido político/.test(t.text) || !words.every(w => t.text.includes(w))) return false;
      await ev('document.querySelector(".maplibregl-ctrl-attrib-button").click()');
      // abierto, cabe en la pantalla y nada (panel, ficha) lo tapa: el elemento en su centro es él mismo
      const r = await ev('(()=>{const el=document.querySelector(".maplibregl-ctrl-attrib"),a=el.getBoundingClientRect(),t=document.elementFromPoint((a.left+a.right)/2,(a.top+a.bottom)/2);return a.left>=0&&a.right<=innerWidth&&a.height>0&&!!t&&el.contains(t)})()');
      await ev('document.querySelector(".maplibregl-ctrl-attrib-button").click()');
      return r;
    };

    // Inicio
    await go('/web/index.html');
    const home = await ev('document.body.innerText');
    check(/Abrir el mapa/.test(home), 'inicio: botón «Abrir el mapa»');
    check(JSON.stringify(await ev('[...document.querySelectorAll("a.big-link")].map(a=>a.getAttribute("href"))')) === '["trayecto.html","mapa.html","calles.html","acceso.html","analisis.html"]'
      && /Tu trayecto/.test(home) && /Rutas por calle/.test(home) && /Acceso a paraderos/.test(home) && /Análisis por zona/.test(home),
      'inicio: «Tu trayecto», «Abrir el mapa», «Rutas por calle», «Acceso a paraderos» y «Análisis por zona» llevan a su página');
    check(/no recopila datos sobre cómo usas el transporte público: ni qué rutas tomas, ni de dónde a dónde, ni a qué hora/.test(home), 'inicio: aviso de privacidad aprobado');
    check(/no pertenece ni está afiliado a la ATY, a ningún gobierno ni a ningún partido político/.test(home), 'inicio: aviso de independencia');
    check(/ATY \(GTFS\)/.test(home) && /OpenStreetMap/.test(home) && /Protomaps/.test(home), 'inicio: fuentes citadas (ATY, OpenStreetMap, Protomaps)');
    check(!/sin fines de lucro/i.test(home), 'inicio: no se declara «sin fines de lucro»');
    check(await noOverflow(), 'inicio: nada se sale del ancho de la pantalla');
    const homeKb = [...served.values()].reduce((a, b) => a + b, 0) / 1024;
    check(homeKb <= HOME_BUDGET_KB && ![...served.keys()].some(p => p.includes('vendor')), `inicio: pesa ≤ ${HOME_BUDGET_KB} KB comprimidos y no carga el mapa`, `${homeKb.toFixed(1)} KB`);


    // Tu trayecto
    const coloniasFile = JSON.parse(await readFile(join(root, 'data/processed/public/colonias.json'), 'utf8'));
    await go('/web/trayecto.html');
    if (await waitFor('!!window.vanyven && !!vanyven.trip', 'la página «Tu trayecto»')) {
      const tripKb = [...served.values()].reduce((a, b) => a + b, 0) / 1024;
      const loaded = new Set(served.keys());
      check(!(await visible('#trip-card')) && await ev('document.getElementById("trip-save").disabled') && await visible('#trip-empty'), 'trayecto: empieza sin rutas, sin tarjeta y con el botón de guardar desactivado');
      check(/no recopila datos sobre cómo usas el transporte público: ni qué rutas tomas, ni de dónde a dónde, ni a qué hora\. Las rutas de "Tu trayecto" se quedan en tu navegador\./.test(await ev('document.body.innerText')), 'trayecto: aviso de privacidad aprobado, con la frase de «Tu trayecto»');
      check(await noOverflow() && await ev('document.getElementById("route-input").getBoundingClientRect().height>=44'), 'trayecto: nada se sale del ancho y el campo mide al menos 44 px');
      const pick = async num => { await ev('document.getElementById("route-input").focus()'); await sleep(150); await ev(`document.querySelector('#route-list li[data-route="${num}"]').click()`); await sleep(250); };
      for (const num of ['10', '95', '1']) await pick(num);
      check(JSON.stringify(await ev('vanyven.trip.chosen()')) === '["10","95","1"]' && await ev('document.querySelectorAll("#trip-routes li").length') === 3, 'trayecto: se pueden elegir hasta 3 rutas y quedan en la lista');
      await pick('2');
      check(await ev('document.querySelectorAll("#trip-routes li").length') === TRIP_MAX_ROUTES && new RegExp(`hasta ${TRIP_MAX_ROUTES} rutas`).test(await ev('document.getElementById("trip-status").innerText')), 'trayecto: una cuarta ruta no entra y se explica por qué');
      await pick('10');
      check(await ev('document.querySelectorAll("#trip-routes li").length') === 3 && /ya está en tu trayecto/.test(await ev('document.getElementById("trip-status").innerText')), 'trayecto: elegir otra vez la misma ruta no la repite y se avisa');
      await ev('document.querySelector("#trip-routes li button").click()'); await sleep(200);
      check(JSON.stringify(await ev('vanyven.trip.chosen()')) === '["95","1"]' && (await ev('document.getElementById("trip-status").innerText')) === '', 'trayecto: «×» quita la ruta y limpia el aviso');
      await pick('10');
      const chosen = ['95', '1', '10'];
      const want = pickColonias(chosen.map(n => coloniasFile.routes[n] ?? []), TRIP_CARD_COLONIAS);
      check(want.length > 0 && (await ev('document.getElementById("trip-colonias").innerText')) === want.join(' · ') && /Algunas de las colonias que recorren tus rutas/.test(await ev('document.getElementById("trip-colonias-box").innerText')), 'trayecto: se muestran algunas colonias de las rutas, no todas', want.join(', '));
      check(/aproximadas.*OpenStreetMap/.test(await ev('document.getElementById("trip-colonias-box").innerText')) && !/todas las colonias/i.test(await ev('document.body.innerText')), 'trayecto: se dice que son aproximadas y de OpenStreetMap, y nunca «todas»');
      // La tarjeta: hay pixeles del color de cada ruta y la imagen sale como PNG de tamaño razonable
      const colors = await ev('[...document.querySelectorAll("#trip-routes .num")].map(e=>getComputedStyle(e).backgroundColor.match(/\\d+/g).slice(0,3).join(","))');
      const hits = await ev(`(()=>{const c=document.getElementById("trip-canvas"),d=c.getContext("2d").getImageData(0,360,c.width,560).data,want=${JSON.stringify(colors)},n=want.map(()=>0);
        for(let i=0;i<d.length;i+=4*3){const k=want.indexOf(d[i]+","+d[i+1]+","+d[i+2]);if(k>=0)n[k]++}return n})()`);
      check(hits.every(n => n > 100), 'trayecto: la tarjeta dibuja cada ruta con su color', hits.join('/'));
      // La frase va junto al mapa; el renglón verde del pie solo existe si hay SITE_URL (hoy vacío)
      const footInk = await ev(`(()=>{const c=document.getElementById("trip-canvas"),d=c.getContext("2d").getImageData(0,1300,c.width,50).data;let n=0;
        for(let i=0;i<d.length;i+=4)if(d[i]===10&&d[i+1]===108&&d[i+2]===91)n++;return n})()`);
      check(SITE_URL !== '' || footInk === 0, 'trayecto: sin SITE_URL la tarjeta no dibuja ningún enlace al pie', String(footInk));
      // Con enlace, el pie (independencia, fuentes y enlace) cabe: nada toca la última fila y el enlace sí se dibuja
      const foot = await ev(`(async()=>{const {drawCard}=await import('./js/trip-card.js'),{TRIP_THEME}=await import('./js/config.js'),
        c=document.createElement('canvas');drawCard(c,{routes:[{num:'1',color:'FFA545'}],lines:[[]],colonias:['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z','AA','BB','CC','DD'],phrase:'Una frase de prueba que ocupa dos renglones completos para ver el peor caso del diseño.'},TRIP_THEME,'vanyven.example');
        const row=y=>{const d=c.getContext('2d').getImageData(0,y,c.width,1).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]!==246||d[i+1]!==245||d[i+2]!==242)n++;return n};
        let link=0;for(let y=1290;y<1350;y++)link+=row(y);return [link,row(1349)]})()`);
      check(foot[0] > 100 && foot[1] === 0, 'trayecto: con enlace y el peor caso de texto, el pie cabe en la tarjeta (el enlace no se corta)', foot.join(' / '));
      // Circuitos: cada sentido es una mitad del anillo; la tarjeta debe dibujar las dos y cerrar el circuito
      const pub = f => readFile(join(root, 'data/processed/public', f), 'utf8').then(JSON.parse);
      const [shapesFile, indexFile] = await Promise.all([pub('shapes.json'), pub('index.json')]);
      const rings = indexFile.filter(r => /^Circuito/.test(r[1])).map(r => r[0]);
      const gap = n => { const [a, b] = shapesFile[n]; return Math.hypot((a.at(-1)[0] - b[0][0]) * 105000, (a.at(-1)[1] - b[0][1]) * 111000); };
      check(rings.length > 0 && rings.every(n => shapesFile[n].length === 2 && gap(n) < 100), 'trayecto: los circuitos traen sus dos mitades y la segunda arranca donde acaba la primera', rings.join(','));
      // un trazo horizontal abajo y otro vertical a la derecha: solo el segundo llega a la parte alta del recuadro
      const ink = await ev(`(async()=>{const {drawCard}=await import('./js/trip-card.js'),{TRIP_THEME}=await import('./js/config.js'),
        low=[[-89.7,20.9],[-89.5,20.9]],tall=[[-89.5,20.9],[-89.5,21.1]],count=lines=>{
        const c=document.createElement('canvas');drawCard(c,{routes:[{num:'1',color:'FFA545'}],lines:[lines],colonias:[]},TRIP_THEME);
        const d=c.getContext('2d').getImageData(0,360,c.width,200).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]===255&&d[i+1]===165&&d[i+2]===69)n++;return n};
        return [count([low,tall]),count([low])]})()`);
      check(ink[0] > 100 && ink[1] === 0, 'trayecto: la tarjeta dibuja todos los trazos de la ruta, no solo el primero', ink.join(' vs '));
      const png = await ev('vanyven.trip.blob().then(b=>b?[b.size,b.type]:null)');
      check(!!png && png[1] === 'image/png' && png[0] > 20_000 && png[0] < 2_000_000, 'trayecto: la imagen para compartir sale como PNG', png?.join(' '));
      check(!(await ev('document.getElementById("trip-save").disabled')) && await ev('document.getElementById("trip-save").getBoundingClientRect().height>=44'), 'trayecto: el botón de compartir se activa y mide al menos 44 px');
      check(await ev('document.getElementById("trip-canvas").getAttribute("aria-label")').then(s => /95, 1, 10/.test(s)), 'trayecto: la tarjeta tiene una descripción para lectores de pantalla');
      // Privacidad: elegir, quitar y cambiar rutas no pidió nada al servidor ni tocó la dirección
      const after = new Set(served.keys());
      check([...after].every(p => loaded.has(p)) && await ev('location.search') === '' && await ev('location.hash') === '', 'trayecto: elegir rutas no hace ninguna petición nueva ni escribe la elección en la dirección');
      check(![...loaded].some(p => /routes\//.test(p)) && ['index.json', 'shapes.json', 'colonias.json'].every(f => [...loaded].some(p => p.endsWith(f))), 'trayecto: la página carga siempre los mismos tres archivos y no pide el de ninguna ruta', [...loaded].filter(p => p.includes('public')).map(p => p.split('/').pop()).join(', '));
      check(await noOverflow(), 'trayecto: con la tarjeta y las colonias nada se sale del ancho');
      check(tripKb < 150, 'trayecto: la página pesa menos de 150 KB comprimidos', `${tripKb.toFixed(1)} KB`);
    }

    // Análisis: zona por AGEB
    const aDir = join(root, 'data/processed/public/analysis');
    const geoFile = JSON.parse(await readFile(join(aDir, 'agebs.geojson'), 'utf8'));
    const allIds = geoFile.features.map(f => f.properties.id);
    await go('/web/analisis.html');
    if (await waitFor('!!window.vanyven && !!vanyven.zone && !!vanyven.map.getLayer("agebs-fill")', 'la vista de análisis y sus capas')) {
      const aLoaded = new Set(served.keys());
      const panelOpen = () => ev('document.getElementById("zone-toggle").getAttribute("aria-expanded")==="true"');
      check(await visible('#zone-panel') && !(await visible('#zone-body')) && await ev('document.getElementById("zone-clear").disabled')
        && /Toca un AGEB/.test(await ev('document.getElementById("zone-title").textContent')) && await panelOpen() === !vp.mobile,
        'análisis: empieza sin zona (título con la invitación, «Quitar todo» desactivado; el panel empieza cerrado en celular y abierto en escritorio)');
      if (vp.mobile) {
        const h = await ev('document.getElementById("zone-panel").getBoundingClientRect().height');
        check(h < 90 && !(await visible('#zone-empty')), 'análisis: en celular el panel cerrado es una franja baja que deja ver el mapa', `${Math.round(h)} px`);
        await ev('document.getElementById("zone-toggle").click()');
      }
      check(await visible('#zone-empty') && await panelOpen(), 'análisis: abierto, el panel explica qué es un AGEB y cómo elegir');
      check(JSON.stringify(await ev('[...document.querySelectorAll("#day-group button")].map(b=>[b.textContent,b.getAttribute("aria-pressed")])')) === '[["Día hábil","true"],["Sábado","false"],["Domingo","false"]]',
        'análisis: tres días, con el día hábil elegido');
      check([...aLoaded].some(p => p.endsWith('agebs.geojson')) && [...aLoaded].some(p => p.endsWith('weekday.json')) && ![...aLoaded].some(p => /saturday|sunday|colonias|\/routes\//.test(p)),
        'análisis: al abrir solo se piden los AGEB y el día hábil', [...aLoaded].filter(p => p.includes('public')).map(p => p.split('/').pop()).join(', '));

      // Toda la zona debe reproducir las cifras de oro del pipeline (population.py)
      await ev(`vanyven.zone.select(${JSON.stringify(allIds)})`);
      const sumAll = await ev('(()=>{const s=vanyven.zone.summary();return {n:s.n,pz:s.pz,noStreet:s.noStreet,stops:s.stops,hist:s.hist}})()');
      const gold = await ev('vanyven.zone.gold()');
      const accAll = access({ hist: sumAll.hist });
      check(sumAll.n === allIds.length && sumAll.pz === gold.total && accAll.valid + sumAll.noStreet === gold.total,
        'análisis: toda la zona suma las mismas personas que el pipeline (cifras de oro)', `${sumAll.n} AGEB, ${sumAll.pz} personas`);
      check(Math.abs(accAll.pct - gold.le400) <= 0.06 && Math.abs(accAll.range[0] - gold.le400_range[0]) <= 1 && Math.abs(accAll.range[1] - gold.le400_range[1]) <= 1,
        'análisis: el % a ≤ 400 m de toda la zona y su rango coinciden con el del pipeline', `${accAll.pct} [${accAll.range}] vs ${gold.le400} [${gold.le400_range}]`);
      if (vp.mobile) {  // cerrado, el panel resume en una línea: título y cifras clave
        await ev('document.getElementById("zone-toggle").click()');
        const brief = await ev('document.getElementById("zone-brief").innerText');
        const h = await ev('document.getElementById("zone-panel").getBoundingClientRect().height');
        check(!(await panelOpen()) && /personas/.test(brief) && /% a 400 m/.test(brief) && h < 110 && !(await visible('#zone-body')),
          'análisis: con la zona elegida y el panel cerrado se ve un resumen corto (personas y % a ≤ 400 m)', `${Math.round(h)} px: ${brief}`);
        await ev('document.getElementById("zone-toggle").click()');
      }
      const bodyText = await ev('document.getElementById("zone-panel").innerText');
      check(await visible('#zone-body') && new RegExp(`Tu zona: ${allIds.length.toLocaleString('es-MX')} AGEB`).test(bodyText) && /Población/.test(bodyText) && /Paraderos/.test(bodyText) && /Con paradero en la zona/.test(bodyText) && /Acceso a pie/.test(bodyText),
        'análisis: el panel muestra población, acceso a pie, paraderos y las dos listas de rutas');
      check(await canvasFits(), 'análisis: el lienzo del mapa mide lo mismo que su contenedor');
      check(!/bueno|malo|buena|mala|deficiente|aceptable|frecuente|insuficiente/i.test(bodyText), 'análisis: el panel informa y no califica el servicio');
      check(await ev('location.search') === '' && await ev('location.hash') === '' && [...served.keys()].every(p => aLoaded.has(p)),
        'análisis: elegir una zona no escribe nada en la dirección ni pide archivos nuevos');

      // Cambiar de día recalcula con el archivo de ese día
      await ev('vanyven.zone.setDay("sunday")');
      await waitFor('vanyven.zone.day()==="sunday"', 'cambio a domingo');
      const goldSun = await ev('vanyven.zone.gold()');
      const accSun = access({ hist: (await ev('vanyven.zone.summary().hist')) });
      check(goldSun.le400 !== gold.le400 && Math.abs(accSun.pct - goldSun.le400) <= 0.06 && /domingo/.test(await ev('document.getElementById("zone-stops").innerText')) && await ev('document.querySelector("#day-group button[data-day=sunday]").getAttribute("aria-pressed")') === 'true',
        'análisis: al cambiar a domingo la zona se recalcula con los datos del domingo', `${gold.le400} -> ${goldSun.le400}`);
      await ev('vanyven.zone.setDay("weekday")');
      await waitFor('vanyven.zone.day()==="weekday"', 'regreso a día hábil');
      await ev('document.getElementById("zone-clear").click()');
      check(await ev('vanyven.zone.selected().length') === 0 && await visible('#zone-empty') && await ev('document.getElementById("zone-clear").disabled'),
        'análisis: «Quitar todo» deja la zona vacía');

      // Un municipio completo (el atajo del menú)
      const conkal = geoFile.features.filter(f => f.properties.mun === '013').map(f => f.properties.id);
      await ev('(()=>{const m=document.getElementById("mun-select");m.value="013";m.dispatchEvent(new Event("change"))})()');
      await waitFor(`vanyven.zone.selected().length===${conkal.length}`, 'municipio elegido');
      check(JSON.stringify((await ev('vanyven.zone.selected()')).sort()) === JSON.stringify([...conkal].sort()) && await ev('document.getElementById("mun-select").value') === '',
        'análisis: elegir un municipio suma todos sus AGEB y el menú vuelve a quedar en blanco', `${conkal.length} AGEB de Conkal`);
      await ev('document.getElementById("zone-clear").click()');

      // Un toque real sobre un AGEB lo suma, y otro lo quita
      const interior = f => {
        const ring = (f.geometry.type === 'Polygon' ? f.geometry.coordinates : f.geometry.coordinates[0])[0];
        const inside = ([x, y]) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
        const xs = ring.map(q => q[0]), ys = ring.map(q => q[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        let best = null, bestD = -1;
        for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
          const q = [x0 + (x1 - x0) * i / 20, y0 + (y1 - y0) * j / 20];
          if (!inside(q)) continue;
          const d = Math.min(...ring.map(v => Math.hypot(v[0] - q[0], v[1] - q[1])));
          if (d > bestD) { best = q; bestD = d; }
        }
        return [best, bestD];
      };
      const pick = geoFile.features.filter(f => f.properties.mun === '050' && f.properties.pz > 1500).map(f => [f, ...interior(f)]).find(([, q, d]) => q && d > 0.001);
      check(!!pick, 'prueba: hay un AGEB con un punto interior claro para tocar');
      if (pick) {
        const [feat, pt] = pick, id = feat.properties.id;
        const aRect = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()');
        // el punto queda un cuarto de la altura arriba del centro: el panel (abajo en celular, a la izquierda en escritorio) no lo tapa
        await ev(`vanyven.map.easeTo({center:[${pt[0]},${pt[1]}],zoom:15,offset:[0,${-aRect[3] * 0.25}],duration:0})`);
        await waitFor('vanyven.map.queryRenderedFeatures({layers:["agebs-fill"]}).length>0', 'AGEB a la vista');
        await sleep(300);
        const tx = aRect[0] + aRect[2] / 2, ty = aRect[1] + aRect[3] / 2 - aRect[3] * 0.25;
        await tap(tx, ty);
        await waitFor(`vanyven.zone.selected().length===1`, 'AGEB sumado con un toque');
        check(await ev('vanyven.zone.selected()[0]') === id && /Tu zona: 1 AGEB/.test(await ev('document.getElementById("zone-panel").innerText')),
          'análisis: un toque sobre un AGEB lo suma a la zona', id);
        const one = await ev('vanyven.zone.summary()'), pr = await ev(`vanyven.zone.props("${id}")`);
        check(one.pob === pr.pob && one.mz === pr.mz && one.n === 1, 'análisis: las cifras de un AGEB son las suyas (población y manzanas del archivo)', `${one.pob} personas`);
        await sleep(700);  // dos toques seguidos en el mismo punto serían un «doble toque» (acercar), no dos clics
        await tap(tx, ty);
        if (await waitFor('vanyven.zone.selected().length===0', 'AGEB quitado con otro toque')) check(true, 'análisis: otro toque sobre el mismo AGEB lo quita');
      }
      check(await noOverflow(), 'análisis: nada se sale del ancho de la pantalla');
      check(await creditsOk(['INEGI', 'OpenStreetMap', 'Protomaps', 'ATY']), 'análisis: el ícono (i) del mapa trae la no afiliación y todas las fuentes, y no hay pie aparte');
      check(await ev('[...document.querySelectorAll("#day-group button, #zone-clear, #mun-select")].every(e=>e.getBoundingClientRect().height>=44)'), 'análisis: los controles miden al menos 44 px de alto');
    }

    // Rutas por calle
    const streetsFile = JSON.parse(await readFile(join(root, 'data/processed/public/calles/weekday.json'), 'utf8'));
    await go('/web/calles.html');
    if (await waitFor('!!window.vanyven && !!vanyven.streets && !!vanyven.map.getLayer("calles-line")', 'la vista de rutas por calle y su capa')) {
      const sLoaded = new Set(served.keys());
      check([...sLoaded].some(p => p.endsWith('calles/weekday.json')) && ![...sLoaded].some(p => /saturday|sunday|analysis|\/routes\//.test(p)),
        'calles: al abrir solo se pide el archivo del día hábil', [...sLoaded].filter(p => p.includes('public')).map(p => p.split('/').pop()).join(', '));
      const fs = streetsFile.features;
      check(fs.length > 500 && fs.every(f => f.properties.n === f.properties.r.split(',').length && f.properties.r.split(',').every(r => streetsFile.routes[r]))
        && Math.max(...fs.map(f => f.properties.n)) <= streetsFile.stats.max,
        'calles: cada tramo trae sus rutas, n coincide con la lista y todas tienen nombre y color', `${fs.length} combinaciones, máx ${streetsFile.stats.max}`);
      const sPanelOpen = () => ev('document.getElementById("street-toggle").getAttribute("aria-expanded")==="true"');
      check(await visible('#street-panel') && await sPanelOpen() === !vp.mobile && await ev('[...document.querySelectorAll(".ticks span")].map(s=>s.textContent).join(" ")') === '1 2 4 8 14 20+'
        && await ev('!!document.getElementById("ramp").style.background'),
        'calles: la escala de color (1 a 20+) se ve siempre; el panel empieza cerrado en celular y abierto en escritorio');
      check(await canvasFits(), 'calles: el lienzo del mapa mide lo mismo que su contenedor');
      if (vp.mobile) await ev('document.getElementById("street-toggle").click()');
      const panelText = await ev('document.getElementById("street-panel").textContent');
      check(/km de calle con servicio/.test(panelText) && /no una calificación del servicio/.test(panelText) && !/bueno|malo|buena|mala|deficiente|aceptable|frecuente|insuficiente/i.test(panelText),
        'calles: el panel da las cifras del día, aclara que no califica y no usa palabras de calificación');

      // El deslizador esconde las calles con pocas rutas
      await ev('vanyven.streets.setMin(8)');
      await waitFor('(()=>{const n=vanyven.map.queryRenderedFeatures({layers:["calles-line"]}).map(f=>f.properties.n);return n.length>0&&n.every(x=>x>=8)})()', 'solo calles con 8 o más a la vista');
      const shown = await ev('vanyven.map.queryRenderedFeatures({layers:["calles-line"]}).map(f=>f.properties.n)');
      check(shown.length > 0 && shown.every(n => n >= 8) && shown.includes(8) && await ev('document.getElementById("minv").textContent') === '8',
        'calles: «al menos 8 rutas» deja solo calles con 8 o más', `${shown.length} trozos`);
      await ev('vanyven.streets.setMin(1)');

      // Un toque sobre una calle abre su ficha con las rutas
      const mid = fs.filter(f => f.properties.n >= 6).map(f => { const c = f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates[0]; return [f, c[Math.floor(c.length / 2)]]; })[0];
      check(!!mid, 'prueba: hay una calle con 6 o más rutas para tocar');
      if (mid) {
        const sRect = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()');
        await ev(`vanyven.map.jumpTo({center:${JSON.stringify(mid[1])},zoom:16})`);
        await waitFor('vanyven.map.queryRenderedFeatures({layers:["calles-line"]}).length>0', 'calles a la vista');
        await sleep(400);
        const cx = sRect[0] + sRect[2] / 2, cy = sRect[1] + sRect[3] / 2;
        await tap(cx, cy);
        if (await waitFor('vanyven.streets.cardOpen()', 'ficha de la calle')) {
          const title = await ev('document.getElementById("card-title").textContent'), rows = await ev('[...document.querySelectorAll("#card-routes li")].map(l=>l.firstChild.textContent)');
          check(new RegExp(`^${rows.length} rutas pasan por esta calle$`).test(title) && rows.length >= mid[0].properties.n && rows.every(r => streetsFile.routes[r])
            && (await ev('document.querySelector("#card-routes li").textContent')).includes(streetsFile.routes[rows[0]][0]),
            'calles: un toque sobre una calle muestra cuántas rutas pasan y cuáles (número, color y nombre)', `${rows.length} rutas`);
          check(vp.mobile ? !(await visible('#street-panel')) : await visible('#street-panel'),
            'calles: en celular la ficha ocupa el lugar del panel; en escritorio conviven');
          check(await ev('location.search') === '' && await ev('location.hash') === '' && [...served.keys()].every(p => sLoaded.has(p)),
            'calles: tocar una calle no escribe nada en la dirección ni pide archivos nuevos');
          check(await noOverflow(), 'calles: con la ficha abierta nada se sale del ancho');
        }
        await ev('vanyven.map.jumpTo({center:[-89.0,20.5],zoom:12})');
        await sleep(500);
        await tap(cx, cy);
        check(await waitFor('!vanyven.streets.cardOpen()', 'ficha cerrada al tocar donde no hay calle') && await visible('#street-panel'), 'calles: tocar donde no hay calle cierra la ficha');
      }

      // Cambiar de día carga el archivo de ese día
      await ev('vanyven.streets.setDay("sunday")');
      await waitFor('vanyven.streets.day()==="sunday"', 'cambio a domingo');
      const sun = await ev('vanyven.streets.data().stats');
      check(await ev('vanyven.map.getSource("calles").serialize().data.day') === 'sunday' && [...served.keys()].some(p => p.endsWith('calles/sunday.json')) && sun.km !== streetsFile.stats.km
        && await ev('document.querySelector("#day-group button[data-day=sunday]").getAttribute("aria-pressed")') === 'true' && /Domingo/.test(await ev('document.getElementById("street-stats").textContent')),
        'calles: al cambiar a domingo se carga su archivo, el mapa y las cifras cambian', `${streetsFile.stats.km} -> ${sun.km} km`);
      check(await noOverflow() && await ev('[...document.querySelectorAll("#day-group button, #min, #street-toggle")].every(e=>e.getBoundingClientRect().height>=44)'), 'calles: nada se sale del ancho y los controles miden al menos 44 px');
      check(await creditsOk(['ATY', 'Protomaps', 'OpenStreetMap']), 'calles: el ícono (i) del mapa trae la no afiliación y las fuentes, y no hay pie aparte');
    }

    // Acceso a paraderos
    const accessFile = JSON.parse(await readFile(join(root, 'data/processed/public/acceso/weekday.json'), 'utf8'));
    const accessSunday = JSON.parse(await readFile(join(root, 'data/processed/public/acceso/sunday.json'), 'utf8'));
    await go('/web/acceso.html');
    if (await waitFor('!!window.vanyven && !!vanyven.access && !!vanyven.map.getLayer("acceso-line")', 'la vista de acceso a paraderos y su capa')) {
      await waitFor('vanyven.map.querySourceFeatures("acceso",{sourceLayer:"acceso"}).length>0', 'teselas de acceso dibujadas', 30_000);
      await sleep(800);
      const aLoaded = new Set(served.keys());
      const tileBytes = () => [...wire].filter(([p]) => p.endsWith('acceso/weekday.pmtiles')).reduce((n, [, b]) => n + b, 0);
      check([...aLoaded].some(p => p.endsWith('acceso/weekday.json')) && wire.has('/data/processed/public/acceso/weekday.pmtiles') && ![...aLoaded, ...wire.keys()].some(p => /saturday|sunday|analysis|\/routes\/|calles\//.test(p)),
        'acceso: al abrir solo se piden el JSON y las teselas del día hábil', [...aLoaded].filter(p => p.includes('acceso')).map(p => p.split('/').pop()).join(', '));
      check(tileBytes() > 0 && tileBytes() < 600_000, 'acceso: la vista inicial baja pocas teselas (no el archivo entero de ~3.8 MB)', `${Math.round(tileBytes() / 1024)} KB de teselas`);
      check(accessFile.stops.length > 3000 && accessFile.stops.every(s => s[4].split(',').every(r => accessFile.routes[r])) && accessFile.km.length === 5
        && Math.abs(accessFile.gold.pct.reduce((a, b) => a + b, 0) - 100) < 0.5 && accessFile.gold.le400_range[0] <= accessFile.gold.le400 && accessFile.gold.le400 <= accessFile.gold.le400_range[1],
        'acceso: el JSON del día trae paraderos con rutas conocidas, km por clase y cifras de población coherentes', `${accessFile.stops.length} paraderos`);
      check(await canvasFits(), 'acceso: el lienzo del mapa mide lo mismo que su contenedor (el centro del mapa no queda corrido)');
      const aPanelOpen = () => ev('document.getElementById("access-toggle").getAttribute("aria-expanded")==="true"');
      check(await visible('#access-panel') && await aPanelOpen() === !vp.mobile
        && await ev('[...document.querySelectorAll("#classticks span")].map(s=>s.textContent).join(" ")') === '≤200 m ≤400 ≤800 ≤2000 +2 km'
        && await ev('new Set([...document.querySelectorAll("#classbar span")].map(s=>s.style.background)).size') === 5,
        'acceso: la escala de cinco colores se ve siempre; el panel empieza cerrado en celular y abierto en escritorio');
      if (vp.mobile) await ev('document.getElementById("access-toggle").click()');
      const aText = await ev('document.getElementById("access-panel").textContent');
      check(/% de las personas/.test(aText) && /Entre \d+ y \d+ %/.test(aText) && /no una calificación del servicio/.test(aText) && /el INEGI no los avala/.test(aText)
        && !/bueno|malo|buena|mala|deficiente|aceptable|frecuente|insuficiente/i.test(aText) && await ev('document.querySelectorAll("#access-rows tr").length') === 5,
        'acceso: el panel da las cifras por clase y el rango, aclara que es análisis propio y no califica');
      if (vp.mobile) await ev('document.getElementById("access-toggle").click()');  // abierto tapa la mitad del mapa: se cierra para tocar

      // Las cinco clases se dibujan; los paraderos solo al acercarse
      await ev('vanyven.map.jumpTo({center:[-89.62,20.97],zoom:11.5})');
      await waitFor('new Set(vanyven.map.queryRenderedFeatures({layers:["acceso-line"]}).map(f=>f.properties.c)).size>=5', 'las cinco clases a la vista', 30_000);
      check(await ev('vanyven.map.queryRenderedFeatures({layers:["paraderos"]}).length') === 0, 'acceso: de lejos no se dibujan los 3,000 paraderos');

      // Un toque sobre un paradero abre su ficha, y gana a la calle que pasa debajo
      const stop = accessFile.stops[1500];
      const aRect = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()');
      const ax = aRect[0] + aRect[2] / 2, ay = aRect[1] + aRect[3] / 2;
      await ev(`vanyven.map.jumpTo({center:[${stop[2]},${stop[1]}],zoom:16.3})`);
      await waitFor('vanyven.map.queryRenderedFeatures({layers:["paraderos"]}).length>0 && vanyven.map.queryRenderedFeatures({layers:["acceso-line"]}).length>0', 'paraderos y calles a la vista');
      await sleep(400);
      await tap(ax, ay);
      if (await waitFor('vanyven.access.cardOpen()', 'ficha del paradero')) {
        const title = await ev('document.getElementById("card-title").textContent'), sub = await ev('document.getElementById("card-sub").textContent');
        const rows = await ev('[...document.querySelectorAll("#card-routes li")].map(l=>l.firstChild.textContent)');
        check(await ev('vanyven.access.cardKind()') === 'stop' && title === (stop[3] || 'Paradero sin nombre') && sub === `Paradero ${stop[0]}` && rows.join() === stop[4]
          && (await ev('document.querySelector("#card-routes li").textContent')).includes(accessFile.routes[rows[0]][0]),
          'acceso: un toque sobre un paradero muestra su nombre, su número y sus rutas (con nombre y color)', `${title}, ${rows.length} rutas`);
        check(vp.mobile ? !(await visible('#access-panel')) : await visible('#access-panel'), 'acceso: en celular la ficha ocupa el lugar del panel; en escritorio conviven');
        check(await ev('location.search') === '' && await ev('location.hash') === '' && [...served.keys()].every(p => aLoaded.has(p) || p.endsWith('.pmtiles') || p.includes('basemap')),
          'acceso: tocar no escribe nada en la dirección ni pide archivos de datos nuevos');
        check(await noOverflow(), 'acceso: con la ficha abierta nada se sale del ancho');
      }

      // Un toque sobre una calle (sin paradero cerca) dice su clase
      await ev('document.getElementById("card-close").click()');
      const pick = await ev(`(()=>{const m=vanyven.map,r=m.getCanvas().getBoundingClientRect();
        const stops=m.queryRenderedFeatures({layers:["paraderos"]}).map(f=>m.project(f.geometry.coordinates));
        const far=p=>stops.every(s=>Math.hypot(s.x-p.x,s.y-p.y)>40);
        for(const f of m.queryRenderedFeatures({layers:["acceso-line"]})){const g=f.geometry,ls=g.type==='LineString'?[g.coordinates]:g.coordinates;
          for(const l of ls)for(let i=1;i<l.length;i++){const a=m.project(l[i-1]),b=m.project(l[i]),p={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
            if(Math.hypot(a.x-b.x,a.y-b.y)>30&&p.x>20&&p.y>20&&p.x<r.width-20&&p.y<r.height-200&&far(p))return [p.x,p.y]}}return null})()`);
      check(!!pick, 'prueba: hay un tramo de calle sin paraderos cerca para tocar');
      if (pick) {
        await tap(aRect[0] + pick[0], aRect[1] + pick[1]);
        if (await waitFor('vanyven.access.cardOpen()', 'ficha de la calle')) {
          const near = await ev(`[...new Set(vanyven.map.queryRenderedFeatures([[${pick[0] - 10},${pick[1] - 10}],[${pick[0] + 10},${pick[1] + 10}]],{layers:["acceso-line"]}).map(f=>f.properties.c))]`);
          const phrases = ['A 200 m o menos caminando', 'De 201 a 400 m caminando', 'De 401 a 800 m caminando', 'De 801 a 2000 m caminando', 'A más de 2 km caminando, o sin conexión con la red'];
          const t = await ev('document.getElementById("card-title").textContent');
          check(await ev('vanyven.access.cardKind()') === 'street' && near.map(c => phrases[c]).includes(t) && await ev('document.getElementById("card-routes").hidden') === true,
            'acceso: un toque sobre una calle dice a qué distancia caminando queda un paradero (la clase de esa calle)', t);
        }
      }
      // Con dos paraderos al alcance del dedo (a 20 px), gana el más cercano, no el primero que devuelva el mapa
      const pair = await ev(`(()=>{const S=vanyven.access.info().stops.map(([id,lat,lng])=>({id,lat,lng})),k=Math.PI/180,
        m=(a,b)=>Math.hypot((a.lng-b.lng)*Math.cos(a.lat*k),a.lat-b.lat)*111320;
        for(const a of S)for(const b of S){if(a.id>=b.id||Math.abs(a.lat-b.lat)>0.0015)continue;const d=m(a,b);
          if(d<40||d>150)continue;const mid={lat:(a.lat+b.lat)/2,lng:(a.lng+b.lng)/2};
          if(S.filter(c=>m(mid,c)<300).length===2)return {a,b,d}}return null})()`);
      check(!!pair, 'prueba: hay dos paraderos a 40-150 m entre sí y ninguno más cerca');
      if (pair) {
        await ev('document.getElementById("card-close").click()');
        await ev(`vanyven.map.jumpTo({center:[${pair.a.lng},${pair.a.lat}],zoom:Math.log2(20*78271.52*Math.cos(${pair.a.lat}*Math.PI/180)/${pair.d})})`);
        await waitFor('vanyven.map.queryRenderedFeatures({layers:["paraderos"]}).length>=2', 'los dos paraderos a la vista');
        await sleep(400);
        if (await ev('document.getElementById("access-toggle").getAttribute("aria-expanded")') === 'true' && vp.mobile) await ev('document.getElementById("access-toggle").click()');
        const spot = await ev(`(()=>{const m=vanyven.map,a=m.project([${pair.a.lng},${pair.a.lat}]),b=m.project([${pair.b.lng},${pair.b.lat}]),k=7/Math.hypot(b.x-a.x,b.y-a.y);
          return {gap:Math.hypot(b.x-a.x,b.y-a.y),nearA:[a.x+(b.x-a.x)*k,a.y+(b.y-a.y)*k],nearB:[b.x+(a.x-b.x)*k,b.y+(a.y-b.y)*k]}})()`);
        const opened = [];
        for (const at of [spot.nearA, spot.nearB]) {
          await ev('document.getElementById("card-close").click()');
          const r = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top]})()');  // medido ahora: a 7 px del paradero no sobra ni uno
          await tap(r[0] + at[0], r[1] + at[1]);
          const top = await ev(`(()=>{const e=document.elementFromPoint(${r[0] + at[0]},${r[1] + at[1]});return e&&(e.id||e.className||e.tagName)})()`);
          await waitFor('vanyven.access.cardOpen()', `ficha del paradero más cercano (bajo el dedo: ${top})`, 5_000);
          opened.push(await ev('document.getElementById("card-sub").textContent'));
          await sleep(500);  // dos toques seguidos serían un doble toque: el mapa se acercaría en vez de abrir la ficha
        }
        check(spot.gap > 15 && spot.gap < 25 && opened[0] === `Paradero ${pair.a.id}` && opened[1] === `Paradero ${pair.b.id}`,
          'acceso: con dos paraderos al alcance del dedo se abre el más cercano al toque', `${opened.join(' y ')}; a ${Math.round(spot.gap)} px entre sí`);
      }

      // Con una calle de mejor clase al lado (la que MapLibre dibuja y devuelve primero), un toque sobre un tramo da la clase de ese tramo
      await ev('document.getElementById("card-close").click()');
      await ev('vanyven.map.jumpTo({center:[-89.62,20.97],zoom:12.8})');
      await waitFor('vanyven.map.queryRenderedFeatures({layers:["acceso-line"]}).length>0', 'calles a la vista');
      await sleep(500);
      const spots = await ev(`(()=>{const m=vanyven.map,r=m.getCanvas().getBoundingClientRect(),out=[];let seen=0;
        for(const f of m.queryRenderedFeatures({layers:["acceso-line"]})){const g=f.geometry,ls=g.type==='LineString'?[g.coordinates]:g.coordinates;
          for(const l of ls)for(let i=1;i<l.length;i++){const a=m.project(l[i-1]),b=m.project(l[i]),x=(a.x+b.x)/2,y=(a.y+b.y)/2;
            if(Math.hypot(a.x-b.x,a.y-b.y)<12||x<20||y<90||x>r.width-60||y>r.height-200||++seen>4000||out.length>=6)continue;
            if(document.elementFromPoint(r.left+x,r.top+y)!==m.getCanvas())continue;  // el panel o un botón lo tapan
            const c=f.properties.c;
            if(m.queryRenderedFeatures([[x-10,y-10],[x+10,y+10]],{layers:["acceso-line"]}).some(h=>h.properties.c<c))out.push([x,y,c])}}return out})()`);
      check(spots.length >= 4, 'prueba: hay tramos de calle con otra de mejor clase a menos de 10 px', `${spots.length} tramos`);
      const classPhrases = ['A 200 m o menos caminando', 'De 201 a 400 m caminando', 'De 401 a 800 m caminando', 'De 801 a 2000 m caminando', 'A más de 2 km caminando, o sin conexión con la red'];
      let right = 0;
      for (const [x, y, c] of spots) {
        await ev('document.getElementById("card-close").click()');
        const r = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top]})()');
        await tap(r[0] + x, r[1] + y);
        await waitFor('vanyven.access.cardOpen()', 'ficha de la calle tocada', 5_000);
        if (await ev('document.getElementById("card-title").textContent') === classPhrases[c]) right++;
        await sleep(500);  // sin doble toque
      }
      check(spots.length >= 4 && right === spots.length, 'acceso: un toque sobre un tramo da la clase de ese tramo aunque haya una calle de mejor clase al lado', `${right} de ${spots.length}`);
      await ev('vanyven.map.jumpTo({center:[-89.0,20.5],zoom:12})');
      await sleep(500);
      await tap(ax, ay);
      check(await waitFor('!vanyven.access.cardOpen()', 'ficha cerrada al tocar donde no hay nada') && await visible('#access-panel'), 'acceso: tocar donde no hay calle ni paradero cierra la ficha');

      // Cambiar de día recarga teselas, paraderos y cifras de ese día
      await ev('vanyven.map.jumpTo({center:[-89.62,20.97],zoom:11.5})');
      await ev('vanyven.access.setDay("sunday")');
      await waitFor('vanyven.access.day()==="sunday"', 'cambio a domingo');
      await waitFor('vanyven.map.querySourceFeatures("acceso",{sourceLayer:"acceso"}).length>0', 'teselas del domingo', 30_000);
      await sleep(500);
      check(await ev('vanyven.map.getSource("acceso").url').then(u => u.endsWith('acceso/sunday.pmtiles')) && wire.has('/data/processed/public/acceso/sunday.pmtiles') && [...served.keys()].some(p => p.endsWith('acceso/sunday.json'))
        && await ev('vanyven.map.getSource("paraderos").serialize().data.features.length') === accessSunday.stops.length
        && (await ev('document.getElementById("access-brief").textContent')).startsWith(`${accessSunday.gold.le400.toLocaleString('es-MX', { minimumFractionDigits: 1 })} %`)
        && /Domingo/.test(await ev('document.getElementById("access-stats").textContent')) && await ev('document.querySelector("#day-group button[data-day=sunday]").getAttribute("aria-pressed")') === 'true',
        'acceso: al cambiar a domingo se cargan sus teselas, paraderos y cifras', `${accessFile.stops.length} -> ${accessSunday.stops.length} paraderos`);
      check(await noOverflow() && await ev('[...document.querySelectorAll("#day-group button, #access-toggle")].every(e=>e.getBoundingClientRect().height>=44)'), 'acceso: nada se sale del ancho y los controles miden al menos 44 px');
      check(await creditsOk(['ATY', 'INEGI', 'Protomaps', 'OpenStreetMap']), 'acceso: el ícono (i) del mapa trae la no afiliación y las fuentes, y no hay pie aparte');
    }

    // Pulsar un día antes de que el mapa termine de cargar: sin errores, y la página queda en ese día
    const earlyDay = async (url, ready) => {
      const { result: { identifier } } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `new MutationObserver((_, o) => {
        const b = document.querySelector('#day-group button[data-day=sunday]'); if (b) { b.click(); o.disconnect(); } }).observe(document, { childList: true, subtree: true });` });
      const before = jsErrors.length;
      try { await go(url); await waitFor(ready, 'la página con el domingo pedido antes de cargar', 30_000); await sleep(800); }
      finally { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
      return { errors: jsErrors.length - before, status: await ev('document.getElementById("status").hidden') };
    };
    let early = await earlyDay('/web/acceso.html', '!!window.vanyven && !!vanyven.access && !!vanyven.map.getLayer("acceso-line") && vanyven.access.day()==="sunday"');
    check(early.errors === 0 && early.status && await ev('vanyven.map.getSource("acceso").url').then(u => u.endsWith('acceso/sunday.pmtiles'))
      && await ev('vanyven.map.getSource("paraderos").serialize().data.features.length') === accessSunday.stops.length
      && (await ev('document.getElementById("access-stats").textContent')).startsWith('Domingo'),
      'acceso: pulsar «Domingo» antes de que cargue el mapa no da errores y la página queda en domingo', `${early.errors} errores`);
    early = await earlyDay('/web/calles.html', '!!window.vanyven && !!vanyven.streets && !!vanyven.map.getLayer("calles-line") && vanyven.streets.day()==="sunday"');
    check(early.errors === 0 && early.status && await ev('vanyven.map.getSource("calles").serialize().data.features.length') === await ev('vanyven.streets.data().features.length')
      && (await ev('document.getElementById("street-stats").textContent')).startsWith('Domingo'),
      'calles: pulsar «Domingo» antes de que cargue el mapa no da errores y la página queda en domingo', `${early.errors} errores`);

    // Mapa vacío y selector
    await go('/web/mapa.html');
    if (!await waitFor('!!window.vanyven && !!vanyven.map.getLayer("stop-selected")', 'el mapa y sus capas')) continue;
    // El mapa base es propio: las calles salen de merida.pmtiles (leído por rangos) y solo se pidió a este servidor
    check(await waitFor('vanyven.map.querySourceFeatures("protomaps",{sourceLayer:"roads"}).length>0', 'teselas de calles del mapa base propio', 30_000),
      'mapa: el mapa base propio dibuja calles', `${[...served.keys()].filter(p => p.includes('basemap')).length} archivos de vendor/basemap`);
    check(await visible('#hint'), 'mapa: empieza vacío con la invitación a elegir una ruta');
    check(await creditsOk(['OpenStreetMap', 'Protomaps', 'ATY']), 'mapa: el ícono (i) del mapa trae la no afiliación y las fuentes, y no hay pie aparte');
    check(await noOverflow(), 'mapa: nada se sale del ancho de la pantalla');
    check(await ev('document.getElementById("route-input").getBoundingClientRect().height>=44'), 'selector: el campo mide al menos 44 px de alto');
    await ev('document.getElementById("route-input").focus()');
    check((await options()).length === 105, 'selector: al abrirlo salen las 105 rutas', String((await options()).length));
    await type('periferico');
    check((await options()).includes('2'), 'selector: «periferico» (sin acento) encuentra el Periférico');
    await type('10');
    const o10 = await options();
    check(o10[0] === '10' && o10.every(n => n.startsWith('10')), 'selector: «10» pone la ruta 10 primero y solo trae números que empiezan con 10', o10.slice(0, 4).join(','));
    await type('zzzz');
    check(await visible('#route-list li.empty'), 'selector: sin coincidencias avisa con un mensaje');
    // Tocar una opción de la lista con el dedo/ratón (no solo Enter): el campo pierde el foco y la lista no debe cerrarse antes del toque
    await ev('(()=>{const i=document.getElementById("route-input");i.blur();i.focus()})()');  // reabre la lista completa
    await sleep(300);
    const opt = await ev('(()=>{const r=document.querySelector("#route-list li[data-route=\\"2\\"]").getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()');
    await tap(opt[0], opt[1]);
    await waitFor('location.search==="?ruta=2"', 'elegir una opción tocándola');
    check((await ev('document.getElementById("route-input").value')).startsWith('2 · '), 'selector: tocar una opción de la lista elige esa ruta');
    await ev('document.getElementById("route-clear").click()');
    await sleep(300);
    await type('xmat');
    const ox = await options();
    check(ox.length >= 1, 'selector: «xmat» encuentra Xmatkuil', ox.join(','));
    await key('Enter', 13, '\r');
    const route = ox[0];
    await waitFor(`vanyven.map.queryRenderedFeatures({layers:["route-stops"]}).length>5`, 'paraderos de la ruta dibujados');
    check((await ev('document.getElementById("route-input").value')).startsWith(`${route} · `), 'selector: Enter elige la ruta y la muestra en el campo');
    check(!(await visible('#hint')), 'mapa: al elegir se oculta la invitación');
    check((await ev('location.search')) === `?ruta=${route}`, 'la dirección recuerda la ruta (se puede compartir)');
    check(await ev('vanyven.map.queryRenderedFeatures({layers:["route-line"]}).length>0'), 'mapa: se dibuja el recorrido');

    // Dos paraderos aislados (a >= 70 m de cualquier otro de la ruta), tomados de los datos; el mapa se
    // centra en cada uno y se toca a ~8 px del punto: el paradero más cercano al toque es el que cuenta
    const data = await (await fetch(`${base}/data/processed/public/routes/${route}.json`)).json();
    const uniq = new Map(data.directions.flatMap(d => d.stops).map(s => [s[0], s]));
    const all = [...uniq.values()];
    const dist = (p, q) => Math.hypot((p[1] - q[1]) * 111320, (p[2] - q[2]) * 111320 * Math.cos(p[1] * Math.PI / 180));
    const isolated = all.filter(s => all.every(o => o === s || dist(s, o) >= 70));
    const a = isolated[Math.floor(isolated.length / 3)];
    const b = isolated.find(s => a && dist(s, a) >= 1500) ?? isolated.at(-1);
    check(!!a && !!b && a !== b, 'prueba: hay dos paraderos aislados en la ruta', `${isolated.length} de ${all.length}`);
    const rect = await ev('(()=>{const r=document.getElementById("map").getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()');
    const [mw, mh] = [rect[2], rect[3]];
    const focusOn = async s => {
      await ev(`vanyven.map.jumpTo({center:[${s[2]},${s[1]}],zoom:16})`);
      await waitFor('vanyven.map.queryRenderedFeatures({layers:["route-stops"]}).length>0', 'paraderos a la vista tras acercar');
      await sleep(300);
    };
    const tapCenter = (dx = 6, dy = 6) => tap(rect[0] + mw / 2 + dx, rect[1] + mh / 2 + dy);
    const stopsPx = () => ev(`[...vanyven.map.queryRenderedFeatures({layers:["route-stops"]})].map(f=>{const p=vanyven.map.project(f.geometry.coordinates);return [f.properties.id,p.x,p.y]})`);
    let px = [];
    if (a && b) {
      await focusOn(a);
      await tapCenter();
      await waitFor('!document.getElementById("stop-card").hidden', 'ficha abierta');
      check(await ev('document.getElementById("card-id").innerText') === `Paradero n.º ${a[0]}`, 'ficha: un toque cerca del punto abre ese paradero', await ev('document.getElementById("card-id").innerText'));
      const name = await ev('document.getElementById("card-name").innerText');
      check(name === a[3] && !/_\d{3,}$/.test(name), 'ficha: muestra el nombre del paradero sin el sufijo del número', name);
      const chips = await ev('[...document.querySelectorAll("#card-routes button")].map(b=>b.textContent)');
      check(chips.join() === a[4].split(',').join(), 'ficha: muestra las rutas que pasan', chips.join(','));
      check(chips.includes(route), 'ficha: las rutas que pasan incluyen la ruta elegida');
      check(!/por hora|frecuencia|camiones|sentido|hacia/i.test(await ev('document.getElementById("stop-card").innerText')), 'ficha: no muestra estimaciones de frecuencia ni destinos (basta el número de la ruta)');
      check(await ev(`(()=>{const r=document.getElementById("stop-card").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`), 'ficha: cabe dentro de la pantalla');
      check(await apart('#stop-card', '.maplibregl-ctrl-attrib') && await apart('#stop-card', '.maplibregl-ctrl-zoom-in'), 'ficha: no tapa la atribución ni el zoom del mapa');


      // Votos de la ficha (con conteos de ejemplo)
      await ev('localStorage.clear()');
      await waitFor('document.getElementById("card-note").textContent!==""', 'conteos de la ficha');
      const topKeys = async () => ev('[...document.querySelectorAll("#card-top li")].map(li=>li.firstChild.textContent+"|"+li.lastChild.textContent)');
      const wantTop = counts => topCategories(counts, VOTE_CATEGORIES, VOTE_TOP).map(c => `${c.label}|${c.n}`);
      const sampleA = sampleCounts(a[0], VOTE_CATEGORIES);
      check(await visible('#card-sample') && /Datos de ejemplo/.test(await ev('document.getElementById("card-sample").innerText')), 'votos: la ficha marca «Datos de ejemplo»');
      check(JSON.stringify(await topKeys()) === JSON.stringify(wantTop(sampleA)), 'votos: la ficha muestra las categorías más votadas con su conteo', (await topKeys()).join(' / '));
      const shown = await topKeys();
      check(shown.length <= VOTE_TOP && shown.every(s => +s.split('|')[1] > 0), `votos: la ficha muestra a lo más ${VOTE_TOP} categorías y ninguna con 0`);
      check(await visible('#card-people') === (shown.length > 0) && await visible('#card-note') === (shown.length > 0)
        && (shown.length === 0 || /no significa que no exista \(solo se muestran las 3 categorías más votadas\)/.test(await ev('document.getElementById("card-note").innerText'))),
        'votos: la sección y el aviso «no significa que no exista» salen solo si hay votos');
      check(!(await visible('#card-vote')) && await ev('document.getElementById("vote-toggle").getAttribute("aria-expanded")') === 'false', 'votos: las categorías empiezan ocultas');
      await ev('document.getElementById("vote-toggle").click()');
      check(await visible('#card-vote') && await ev('document.getElementById("vote-toggle").getAttribute("aria-expanded")') === 'true', '«¿Qué ves aquí?» despliega las categorías para votar');
      check(/Vanyven no recopila datos sobre cómo usas el transporte público: ni qué rutas tomas, ni de dónde a dónde, ni a qué hora\. En este navegador solo se guarda qué marcaste/.test(await ev('document.getElementById("card-vote").innerText')), 'votos: al desplegar se muestra el aviso de privacidad aprobado');
      check(await ev('document.querySelectorAll("#vote-list button").length') === VOTE_CATEGORIES.length && await ev('[...document.querySelectorAll("#vote-list button, #vote-toggle")].every(b=>b.getBoundingClientRect().height>=44)'),
        'votos: un botón por categoría y todos miden al menos 44 px');
      check(await ev(`(()=>{const r=document.getElementById("stop-card").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()`)
        && await apart('#stop-card', '.maplibregl-ctrl-attrib') && await apart('#stop-card', '.maplibregl-ctrl-zoom-in'), 'votos: con las categorías desplegadas la ficha cabe y no tapa la atribución ni el zoom');
      const k0 = VOTE_CATEGORIES[0].key, btn0 = `document.querySelector('#vote-list button[data-key="${k0}"]')`;
      const mineOf = () => ev('JSON.parse(localStorage.getItem("vanyven.votos.v1")??"{}")');
      await ev(`${btn0}.click()`); await sleep(150);
      const plus = { ...sampleA, [k0]: (sampleA[k0] ?? 0) + 1 };
      check(await ev(`${btn0}.getAttribute("aria-pressed")`) === 'true' && JSON.stringify(await topKeys()) === JSON.stringify(wantTop(plus)), 'votos: el primer toque suma uno y marca el botón');
      check(JSON.stringify((await mineOf())[a[0]]) === JSON.stringify({ route, cats: [k0] }), 'votos: en el navegador solo se guarda qué marcaste y con qué ruta', JSON.stringify(await mineOf()));
      await ev(`${btn0}.click()`); await sleep(150);
      check(await ev(`${btn0}.getAttribute("aria-pressed")`) === 'false' && JSON.stringify(await topKeys()) === JSON.stringify(wantTop(sampleA)) && !(a[0] in await mineOf()), 'votos: el segundo toque resta y deja de guardar el voto');
      // Tope de la ruta: 10 paraderos ya votados con esta ruta -> uno nuevo no puede votar, y al liberar uno sí
      for (let i = 1; i <= VOTE_MAX_STOPS_PER_ROUTE; i++) await ev(`vanyven.votes.toggle("L${i}", ${JSON.stringify(k0)}, ${JSON.stringify(route)})`);
      await ev(`${btn0}.click()`); await sleep(150);
      check(await ev(`${btn0}.getAttribute("aria-pressed")`) === 'false' && new RegExp(`Ya votaste en ${VOTE_MAX_STOPS_PER_ROUTE} paraderos de la ruta ${route}`).test(await ev('document.getElementById("vote-msg").innerText')), 'votos: con 10 paraderos votados en la ruta, uno nuevo no vota y se explica por qué');
      await ev(`vanyven.votes.toggle("L1", ${JSON.stringify(k0)}, ${JSON.stringify(route)})`);
      await ev(`${btn0}.click()`); await sleep(150);
      check(await ev(`${btn0}.getAttribute("aria-pressed")`) === 'true' && (await ev('document.getElementById("vote-msg").innerText')) === '', 'votos: al liberar un paradero de la ruta ya se puede votar');
      await ev('document.getElementById("vote-toggle").click()');  // se pliega para no tapar el mapa en las pruebas que siguen
      await ev('localStorage.clear()');

      await focusOn(b);
      // la ficha abierta tapa la mitad de abajo del mapa: se sube el paradero para tocarlo por encima de ella
      await ev('vanyven.map.panBy([0, 150], { animate: false })'); await sleep(300);
      const bPx = await ev(`(()=>{const p=vanyven.map.project([${b[2]},${b[1]}]);return [p.x,p.y]})()`);
      const cardTop = await ev('document.getElementById("stop-card").getBoundingClientRect().top - document.getElementById("map").getBoundingClientRect().top');
      check(bPx[1] > 20 && bPx[1] < cardTop - 20, 'prueba: el segundo paradero queda a la vista, por encima de la ficha abierta', `y=${Math.round(bPx[1])}, ficha desde ${Math.round(cardTop)}`);
      await tap(rect[0] + bPx[0] + 6, rect[1] + bPx[1] + 6);
      await waitFor(`document.getElementById("card-id").innerText==="Paradero n.º ${b[0]}"`, 'segunda ficha');
      check(await ev('[...document.querySelectorAll(".stop-card")].filter(e=>!e.hidden).length') === 1, 'ficha: solo hay una abierta a la vez');
      px = await stopsPx();

      // Tocar un lugar vacío cierra la ficha
      let empty;
      for (let x = 30; x < mw - 70 && !empty; x += 25) for (let y = 70; y < mh - 260 && !empty; y += 25) {
        if (px.every(o => Math.hypot(o[1] - x, o[2] - y) > 40)) empty = [x, y];
      }
      check(!!empty, 'prueba: hay un lugar vacío del mapa donde tocar');
      if (empty) { await tap(rect[0] + empty[0], rect[1] + empty[1]); await sleep(300); check(!(await visible('#stop-card')), 'ficha: tocar un lugar vacío del mapa la cierra'); }

      // Saltar a otra ruta desde la ficha: un paradero con varias rutas
      const multi = all.find(s => s[4].includes(',') && all.every(o => o === s || dist(s, o) >= 15));
      check(!!multi, 'prueba: hay un paradero con varias rutas');
      if (multi) {
        await focusOn(multi);
        await tapCenter(0, 0);
        await waitFor(`document.getElementById("card-id").innerText==="Paradero n.º ${multi[0]}"`, 'ficha del paradero con varias rutas');
        const other = (await ev('[...document.querySelectorAll("#card-routes button:not(:disabled)")].map(b=>b.textContent)')).find(n => n !== route);
        check(!!other, 'ficha: ofrece otra ruta que pasa por el paradero');
        await ev(`[...document.querySelectorAll("#card-routes button")].find(b=>b.textContent===${JSON.stringify(other)}).click()`);
        await waitFor(`location.search===${JSON.stringify('?ruta=' + other)}`, 'cambio de ruta desde la ficha');
        check((await ev('location.search')) === `?ruta=${other}`, 'ficha: tocar otra ruta la elige en el mapa', other);
        check(await ev('[...document.querySelectorAll(".stop-card")].filter(e=>!e.hidden).length') <= 1, 'ficha: tras cambiar de ruta sigue habiendo a lo sumo una');
      }
    }

    // Quitar la ruta
    await ev('document.getElementById("route-clear").click()');
    await sleep(500);
    check(await visible('#hint') && await ev('vanyven.map.queryRenderedFeatures({layers:["route-stops","route-line"]}).length') === 0 && !(await visible('#stop-card')),
      'mapa: «×» quita la ruta, los paraderos y la ficha y vuelve la invitación');
    check((await ev('location.search')) === '', 'la dirección vuelve a quedar sin ruta');

    // Direcciones: válida, y valores que no son un número de ruta
    await go(`/web/mapa.html?ruta=${route}`);
    await waitFor(`!!window.vanyven && !!vanyven.map.getLayer("route-line") && vanyven.map.queryRenderedFeatures({layers:["route-line"]}).length>0`, 'ruta desde la dirección');
    check((await ev('document.getElementById("route-input").value')).startsWith(`${route} · `), 'dirección con ?ruta=N: abre esa ruta');
    await go('/web/mapa.html?ruta=..%2F..%2Fraw');
    await waitFor('!!window.vanyven && !!vanyven.map.getLayer("stop-selected")', 'mapa con ruta inválida');
    await sleep(500);
    check(await visible('#hint') && ![...served.keys()].some(p => p.includes('/routes/')), 'dirección con ?ruta= inválida: se ignora y no pide ningún archivo');
  }

  // Lo que no debe servirse nunca
  const raw = await fetch(`${base}/data/raw/gtfs/stops.txt`);
  check(raw.status === 404 && (await fetch(`${base}/web/../README.md`)).status === 404, 'el servidor de prueba no expone data/raw ni el resto del repo');
  check(jsErrors.length === 0, 'sin errores de JavaScript ni del navegador', jsErrors.slice(0, 3).join(' | '));
} catch (e) {
  failures.push(String(e.message ?? e)); console.error('FALLA:', e.stack ?? e);
} finally { clearTimeout(dog); await chrome?.close(); server.close(); }

console.log(failures.length ? `\n${failures.length} comprobación(es) fallaron` : '\nTodas las comprobaciones pasaron');
process.exit(failures.length ? 1 : 0);
