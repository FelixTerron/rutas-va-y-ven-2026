// «Tu trayecto»: lógica pura (sin página ni dibujo), para poder probarla aparte.
import { normalize } from './search.js';

/**
 * Hasta ``n`` nombres de colonia tomados por turnos de cada lista (así una ruta con muchas no
 * desplaza a las demás) y sin repetir el mismo nombre. ``lists``: un arreglo de nombres por ruta.
 */
export function pickColonias(lists, n) {
  const seen = new Set(), out = [];
  for (let i = 0; out.length < n && lists.some(l => i < l.length); i++) {
    for (const l of lists) {
      if (i >= l.length || out.length >= n) continue;
      const key = normalize(l[i]);
      if (!seen.has(key)) { seen.add(key); out.push(l[i]); }
    }
  }
  return out;
}

/**
 * Ajusta varias líneas ``[[lon, lat], ...]`` al recuadro ``{x, y, w, h}`` sin deformarlas (la longitud
 * se achica con el coseno de la latitud) y las centra. Devuelve las líneas en píxeles, con el norte arriba.
 */
export function fitLines(lines, box) {
  const pts = lines.flat();
  if (!pts.length) return lines.map(() => []);
  const k = Math.cos(pts.reduce((s, p) => s + p[1], 0) / pts.length * Math.PI / 180);
  const xs = pts.map(p => p[0] * k), ys = pts.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min(box.w / Math.max(x1 - x0, 1e-9), box.h / Math.max(y1 - y0, 1e-9));
  const ox = box.x + (box.w - (x1 - x0) * s) / 2, oy = box.y + (box.h - (y1 - y0) * s) / 2;
  return lines.map(l => l.map(([lon, lat]) => [ox + (lon * k - x0) * s, oy + (y1 - lat) * s]));
}

/**
 * Parte ``text`` en líneas de hasta ``maxWidth`` según ``measure(texto) -> ancho``. Si pasan de
 * ``maxLines``, la última se corta con «…». Una palabra más larga que la línea queda sola.
 */
export function wrapText(text, maxWidth, measure, maxLines = Infinity) {
  const lines = [];
  let cur = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && measure(next) > maxWidth) { lines.push(cur); cur = word; } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length <= maxLines) return lines;
  let last = lines[maxLines - 1];
  while (last.length > 1 && measure(`${last}…`) > maxWidth) last = last.slice(0, -1);
  return [...lines.slice(0, maxLines - 1), `${last}…`];
}
