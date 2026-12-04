// Piezas que comparten las páginas con mapa (análisis, rutas por calle, acceso a paraderos).
export const $ = id => document.getElementById(id);
export const fmt = n => n.toLocaleString('es-MX');
export const say = (el, msg) => { el.textContent = msg; el.hidden = !msg; };
export const emptyCollection = () => ({ type: 'FeatureCollection', features: [] });

/** Pantalla de celular: ahí la ficha ocupa el lugar del panel y el panel empieza cerrado. */
export const narrow = matchMedia('(max-width: 699px)');

/** Aro negro que marca lo tocado (fuente y capa ``pick``); llamar después de ``map.on('load')``. */
export function addPick(map) {
  map.addSource('pick', { type: 'geojson', data: emptyCollection() });
  map.addLayer({ id: 'pick-ring', type: 'circle', source: 'pick', paint: { 'circle-radius': 13, 'circle-opacity': 0, 'circle-stroke-color': '#111111', 'circle-stroke-width': 3 } });
}

/** ``at``: [lng, lat] donde poner el aro, o ``null`` para quitarlo. */
const setPick = (map, at) => map.getSource('pick')?.setData(at
  ? { type: 'Feature', geometry: { type: 'Point', coordinates: at } }
  : emptyCollection());

/** Ficha que se abre al tocar el mapa: ``open(at)`` la muestra (y en el celular esconde el panel) y ``close()`` la quita. */
export function cardSlot({ map, card, panel, hint }) {
  return {
    open(at) { card.hidden = false; panel.hidden = narrow.matches; setPick(map, at); hint.hidden = true; },
    close() { card.hidden = true; panel.hidden = false; setPick(map, null); },
  };
}
