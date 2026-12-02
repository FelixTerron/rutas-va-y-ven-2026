// Panel de cifras sobre el mapa: empieza cerrado en el celular (para no tapar el mapa) y abierto en
// escritorio. ``show()`` vuelve a pintar su estado; ``after(abierto)`` deja a cada página ajustar lo suyo.
export function bindToggle(button, more, after = () => {}) {
  let expanded = !matchMedia('(max-width: 699px)').matches;
  const show = () => {
    more.hidden = !expanded;
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'Ocultar' : 'Ver más';
    after(expanded);
  };
  button.addEventListener('click', () => { expanded = !expanded; show(); });
  return show;
}
