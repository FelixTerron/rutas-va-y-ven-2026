// Mapa base propio (Protomaps, autohospedado): lo comparten el mapa de rutas y la vista de análisis.
import { BASEMAP_DIR } from './config.js';

/** Estilo del mapa base propio: el JSON lleva marcadores @...@ en lugar de direcciones (MapLibre pide absolutas). */
export async function mapStyle() {
  await new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = `${BASEMAP_DIR}/pmtiles.js`; s.onload = ok; s.onerror = () => fail(new Error('pmtiles.js no cargó'));
    document.head.append(s);
  });
  maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
  const dir = new URL(BASEMAP_DIR, location.href).href;
  const r = await fetch(`${BASEMAP_DIR}/style.json`);
  if (!r.ok) throw new Error(`style.json: HTTP ${r.status}`);
  return JSON.parse((await r.text()).replace('@GLYPHS@', `${dir}/fonts`).replace('@SPRITE@', `${dir}/sprites`)
    .replace('@PMTILES@', `${dir}/merida.pmtiles`));
}
