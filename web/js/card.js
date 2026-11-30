// Ficha del paradero: una sola en la página, así que nunca hay dos abiertas a la vez.
import { safeColor, textOn } from './util.js';
import { VOTE_CATEGORIES, VOTE_TOP } from './config.js';
import { topCategories } from './votes.js';

/**
 * ``routeInfo``: ``Map(ruta -> [ruta, nombre, color])``. ``onRoute(ruta)`` se llama al tocar una
 * de las rutas que pasan por el paradero. ``votes``: ver votes.js. Todo el texto entra con
 * textContent (los nombres vienen de datos ajenos). Eventos de ``root``: ``closed`` y ``resized``.
 */
export function createCard(routeInfo, onRoute, votes) {
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = id => document.getElementById(id);
  const root = $('stop-card');
  $('card-close').addEventListener('click', hide);
  document.addEventListener('keydown', e => {  // Escape en el selector solo cierra su lista
    if (e.key === 'Escape' && !root.hidden && e.target.id !== 'route-input') hide();
  });

  let stop = null, route = null, token = 0;

  function setPanel(open) {
    $('card-vote').hidden = !open;
    $('vote-toggle').setAttribute('aria-expanded', String(open));
    root.classList.toggle('voting', open);  // la ficha crece y sube hasta el botón: las categorías quedan a la vista
    root.scrollTo({ top: open ? $('vote-toggle').offsetTop - 8 : 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    root.dispatchEvent(new Event('resized'));
  }
  $('vote-toggle').addEventListener('click', () => setPanel($('card-vote').hidden));

  /** Lo que dice la gente: solo las categorías con más votos y nunca las de 0 (la sección se oculta si no hay). */
  async function renderTop() {
    const mine = ++token, shown = stop;
    const counts = await votes.counts(shown.id);
    if (mine !== token) return;  // se abrió otro paradero mientras llegaban los conteos
    const top = topCategories(counts, VOTE_CATEGORIES, VOTE_TOP);
    $('card-top').replaceChildren(...top.map(c => {
      const li = document.createElement('li'), b = document.createElement('b');
      b.textContent = c.n;
      li.append(c.label, b);
      return li;
    }));
    $('card-note').textContent = `Que algo no aparezca no significa que no exista (solo se muestran las ${VOTE_TOP} categorías más votadas).`;
    $('card-people').hidden = !top.length;
    root.dispatchEvent(new Event('resized'));
  }

  const pressed = () => { for (const b of $('vote-list').querySelectorAll('button')) b.setAttribute('aria-pressed', String(votes.has(stop.id, b.dataset.key))); };

  async function onVote(key) {
    const r = votes.toggle(stop.id, key, route);
    $('vote-msg').textContent = r.ok ? '' : r.reason === 'limit'
      ? `Ya votaste en ${votes.maxPerRoute} paraderos de la ruta ${route}. Quita todos tus votos de otro paradero para votar en este.`
      : 'Elige una ruta en el mapa para poder votar.';
    pressed();
    if (r.ok) await renderTop();
  }

  function show(s, currentRoute) {
    stop = s; route = currentRoute;
    const { id, name, routes } = s;
    $('card-name').textContent = name || 'Paradero sin nombre';
    $('card-id').textContent = `Paradero n.º ${id}`;
    const chips = $('card-routes');
    chips.replaceChildren();
    for (const num of routes) {
      const info = routeInfo.get(num);
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = num;
      if (info) {
        b.style.background = safeColor(info[2]);
        b.style.color = textOn(safeColor(info[2]));
        b.title = info[1];
        b.addEventListener('click', () => onRoute(num));
      } else b.disabled = true;  // ruta sin trazo en el mapa: se muestra el número, sin acción
      if (num === currentRoute) b.setAttribute('aria-current', 'true');
      li.append(b);
      chips.append(li);
    }
    $('card-sample').hidden = !votes.isSample;
    $('vote-msg').textContent = '';
    $('vote-list').replaceChildren(...VOTE_CATEGORIES.map(c => {
      const li = document.createElement('li'), b = document.createElement('button');
      b.type = 'button'; b.dataset.key = c.key; b.textContent = c.label;
      b.addEventListener('click', () => onVote(c.key));
      li.append(b);
      return li;
    }));
    pressed();
    $('card-vote').hidden = true;
    $('vote-toggle').setAttribute('aria-expanded', 'false');
    root.classList.remove('voting');
    root.scrollTop = 0;
    $('card-people').hidden = true;  // hasta que lleguen los conteos
    root.hidden = false;
    renderTop();
  }

  function hide() { root.hidden = true; root.dispatchEvent(new Event('closed')); }

  return { show, hide, root };
}
