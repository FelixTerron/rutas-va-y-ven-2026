// Panel de cifras sobre el mapa: empieza cerrado en el celular (para no tapar el mapa) y abierto en
// escritorio. ``show()`` vuelve a pintar su estado; ``after(abierto)`` deja a cada página ajustar lo suyo.
import { narrow } from './ui.js';

export function bindToggle(button, more, after = () => {}) {
  let expanded = !narrow.matches;
  const show = () => {
    more.hidden = !expanded;
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'Ocultar' : 'Ver más';
    after(expanded);
  };
  button.addEventListener('click', () => { expanded = !expanded; show(); });
  return show;
}
