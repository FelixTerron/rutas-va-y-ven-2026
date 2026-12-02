// Lista de rutas con su número en una pastilla de color y su nombre (análisis y calles).
import { safeColor, textOn } from './util.js';

/** Llena ``ul`` con ``routes``; ``info(ruta)`` da ``[nombre, color]`` (datos ajenos: se validan al pintar). */
export function fillRouteRows(ul, routes, info) {
  ul.replaceChildren(...routes.map(r => {
    const [name, color] = info(r) ?? ['', ''];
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
