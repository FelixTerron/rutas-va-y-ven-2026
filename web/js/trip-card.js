// «Tu trayecto»: dibuja la tarjeta compartible en un canvas (sin MapLibre, sin red). Solo usa lo que recibe.
import { fitLines, wrapText } from './trip.js';
import { safeColor, textOn } from './util.js';

export const CARD = { w: 1080, h: 1350 };
const SIDE = 60;

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/**
 * ``trip``: ``{ routes: [{num, color}], lines: [[trazo, ...] por ruta; trazo = [[lon, lat], ...]], colonias: [nombre], phrase?: texto }``.
 * ``theme``: colores y tipografía (config.js). ``siteUrl``: enlace de la página, o '' para no ponerlo.
 */
export function drawCard(canvas, { routes, lines, colonias, phrase = '' }, theme, siteUrl = '') {
  canvas.width = CARD.w;
  canvas.height = CARD.h;
  const g = canvas.getContext('2d');
  const font = (px, weight) => `${weight} ${px}px ${theme.font}`;
  const text = (s, x, y, px, color, weight = 400, align = 'left') => {
    g.font = font(px, weight); g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y);
  };
  const paragraph = (s, y, px, color, step, maxLines, weight = 400) => {
    g.font = font(px, weight);
    const rows = wrapText(s, CARD.w - 2 * SIDE, t => g.measureText(t).width, maxLines);
    rows.forEach((row, i) => text(row, SIDE, y + i * step, px, color, weight));
    return y + rows.length * step;
  };

  g.fillStyle = theme.bg;
  g.fillRect(0, 0, CARD.w, CARD.h);
  text('Vanyven', SIDE, 100, 44, theme.accent, 700);
  text('Tu trayecto', SIDE, 196, 92, theme.ink, 700);

  routes.forEach((r, i) => {  // una pastilla de color por ruta, con su número
    const x = SIDE + i * 170, color = safeColor(r.color);
    roundRect(g, x, 236, 150, 88, 18);
    g.fillStyle = color;
    g.fill();
    text(r.num, x + 75, 296, 48, textOn(color), 700, 'center');
  });

  const frame = { x: SIDE, y: 360, w: CARD.w - 2 * SIDE, h: 440 };  // la silueta de las rutas
  roundRect(g, frame.x, frame.y, frame.w, frame.h, 24);
  g.fillStyle = '#ffffff';
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = theme.frame;
  g.stroke();
  const strokes = lines.flatMap((ls, i) => ls.map(pts => ({ pts, color: safeColor(routes[i].color) })));
  const fitted = fitLines(strokes.map(s => s.pts), { x: frame.x + 50, y: frame.y + 50, w: frame.w - 100, h: frame.h - 100 });
  g.lineCap = g.lineJoin = 'round';
  fitted.forEach((pts, i) => {
    if (pts.length < 2) return;
    g.beginPath();
    pts.forEach(([px, py], j) => (j ? g.lineTo(px, py) : g.moveTo(px, py)));
    for (const [width, color] of [[20, '#ffffff'], [11, strokes[i].color]]) {
      g.lineWidth = width;
      g.strokeStyle = color;
      g.stroke();
    }
  });

  let y = 870;
  if (phrase) y = paragraph(phrase, y, 46, theme.ink, 56, 2, 700) + 24;
  if (colonias.length) {
    y = paragraph('Algunas de las colonias que recorren tus rutas', y, 30, theme.muted, 40, 2, 600);
    y = paragraph(colonias.join(' · '), y + 8, 36, theme.ink, 48, 3);
  }

  let fy = 1222;  // pie: independencia y fuentes (siempre); con enlace, termina antes de 1350
  fy = paragraph('Vanyven no pertenece ni está afiliado a la ATY, a ningún gobierno ni a ningún partido político.', fy, 26, theme.muted, 34, 2);
  fy = paragraph('Rutas: ATY (GTFS). Colonias y mapa: © OpenStreetMap contributors.', fy + 4, 26, theme.muted, 34, 1);
  if (siteUrl) text(siteUrl, SIDE, fy + 8, 28, theme.accent, 700);
}
