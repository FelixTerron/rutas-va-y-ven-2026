// Selector de día de servicio: botones, y el último día que se pulsa es el que vale
// (si se pulsan dos seguidos y el primero tarda más en cargar, no pisa al segundo).
/**
 * ``days``: [[clave, etiqueta], ...]; ``load(clave)`` devuelve los datos de ese día;
 * ``onChange(datos, clave)`` se llama cuando el día cambió; ``onError()`` si no pudo cargarse.
 */
export function createDays({ group, days, load, onChange, onError }) {
  let day = days[0][0], request = 0;
  const buttons = days.map(([key, label]) => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.day = key; b.textContent = label;
    b.setAttribute('aria-pressed', String(key === day));
    b.addEventListener('click', () => set(key));
    return b;
  });
  group.replaceChildren(...buttons);

  async function set(key) {
    if (key === day) return;
    const mine = ++request;
    let data;
    try { data = await load(key); } catch { if (mine === request) onError(); return; }
    if (mine !== request) return;
    day = key;
    buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.day === key)));
    onChange(data, key);
  }
  return { day: () => day, set };
}
