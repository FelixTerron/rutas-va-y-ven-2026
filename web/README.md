# web/

Sitio estático de **Vanyven** (vista pública): páginas HTML y módulos JavaScript nativos, **sin empaquetador** (decisión del 2026-11-25; ver `docs/DECISIONS.md`).

| Archivo | Qué es |
|---|---|
| `index.html` | Inicio: «Abrir el mapa», aviso de privacidad y de independencia. No carga el mapa ni hace peticiones externas. |
| `mapa.html` | Mapa vacío con selector de ruta (número o nombre) y ficha de paradero. |
| `js/config.js` | Lo que cambia al publicar: dónde están los datos y el mapa base, y la vista inicial. |
| `js/search.js`, `js/util.js` | Funciones puras (búsqueda sin acentos, validación de colores y números de ruta). |
| `js/selector.js`, `js/card.js`, `js/mapa.js` | Selector (combobox accesible), ficha única (con votos) y mapa. |
| `trayecto.html`, `js/trayecto.js` | «Tu trayecto»: eliges hasta 3 rutas y se arma una tarjeta (imagen) para compartir. **Elegir rutas no hace ninguna petición**: la página carga siempre `index.json`, `shapes.json` y `colonias.json`. |
| `js/trip.js`, `js/trip-card.js` | Lógica pura de «Tu trayecto» (colonias por turnos, ajuste de siluetas, partir texto) y dibujo de la tarjeta en un canvas. El aspecto vive en `TRIP_THEME` (`config.js`). |
| `calles.html`, `js/calles.js` | **Rutas por calle** (el mapa del mismo nombre del visor local): cada calle con servicio coloreada por cuántas rutas distintas pasan (escala de 1 a 20+), día hábil/sábado/domingo, deslizador «al menos N rutas» y ficha con las rutas de la calle tocada. Pide `data/processed/public/calles/` (`python -m va_y_ven.route_streets`), un archivo por día. |
| `acceso.html`, `js/acceso.js` | **Acceso a paraderos** (el mapa del mismo nombre del visor local): cada calle coloreada por la distancia caminando al paradero más cercano (5 clases), los paraderos del día (desde el zoom 13), panel con el % de personas y de calle por clase y el rango, y ficha del paradero (nombre, número y rutas) o de la calle (su clase). Las calles salen de un PMTiles por día y las demás cifras de un JSON por día, en `data/processed/public/acceso/` (`python -m va_y_ven.access_tiles`; necesita `data/raw/inegi/`). |
| `js/days.js`, `js/panel.js`, `js/route-rows.js`, `js/ui.js` | Piezas compartidas por análisis, calles y acceso: selector de día, panel que empieza cerrado en celular, lista de rutas y `ui.js` (`$`, `fmt`, `say`, el corte de 699 px, el aro de lo tocado y la ficha que ocupa el lugar del panel en celular). |
| `analisis.html`, `js/analisis.js` | **Vista de análisis** (aparte de la pública; el inicio la enlaza como «Análisis por zona»): eliges AGEB en el mapa (o un municipio completo) y ves población, acceso a pie, paraderos y rutas de la zona, para día hábil, sábado o domingo. Todo se suma en el navegador; lo elegido no se escribe en la dirección. El panel de cifras empieza cerrado en celular (título y resumen) y abierto en escritorio; se abre y se cierra con su botón. Pide `data/processed/public/analysis/` (`python -m va_y_ven.analysis_data`). |
| `js/zone.js`, `js/basemap.js` | Suma pura de los AGEB elegidos (sin DOM, probada aparte) y el estilo del mapa base propio, que comparten el mapa de rutas y el de análisis. |
| `js/votes.js` | Votos por paradero: reglas (3 más votadas, alternar, tope por ruta) y almacenamiento en el navegador. Hoy con conteos de **ejemplo** (la ficha lo dice). |
| `css/vanyven.css` | Estilos, móvil primero. |
| `vendor/` | MapLibre GL JS y el mapa base propio en `vendor/basemap/` (**no se versionan**; se generan con los comandos de abajo). |

Los datos salen de `data/processed/public/` (no se versiona; ver `pipeline/va_y_ven/public_data.py`). La web nunca lee el GTFS crudo.

## Probar en local (desde la raíz del repo)
```bash
PYTHONPATH=pipeline uv run python -m va_y_ven.public_data   # datos ligeros (1 s)
PYTHONPATH=pipeline uv run python -m va_y_ven.analysis_data # AGEB y cifras por día para la vista de análisis (~20 s; necesita data/raw/inegi/)
PYTHONPATH=pipeline uv run python -m va_y_ven.web_vendor    # MapLibre verificado por huella (una vez)
eval "$(fnm env --shell bash)" && fnm use                   # Node (el estilo se genera con @protomaps/basemaps)
PYTHONPATH=pipeline uv run python -m va_y_ven.basemap       # mapa base de Mérida, 6.7 MB, huellas verificadas (una vez)
PYTHONPATH=pipeline uv run python -m va_y_ven.serve         # solo esta máquina; abrir http://127.0.0.1:8000/web/
eval "$(fnm env --shell bash)" && fnm use && node pipeline/tests/web_smoke.mjs   # prueba de humo
```
**Probar en un celular (misma red Wi-Fi):** `PYTHONPATH=pipeline uv run python -m va_y_ven.serve --lan` imprime una dirección tipo `http://192.168.x.x:8000/web/`; ábrela en el celular. Escucha solo en la dirección de tu Wi-Fi y solo sirve `web/` y los datos públicos; úsalo en una red de confianza (tu casa), no en un café. Si no abre: revisa que el celular esté en la misma red (no en la de invitados, que a veces aísla equipos) y que macOS permita las conexiones entrantes.

`va_y_ven.serve` reemplaza a `python -m http.server`: solo sirve `web/` y los datos públicos, solo en `127.0.0.1`, y entiende peticiones por rangos (el mapa autohospedado las necesita; `http.server` las ignora).

**Mapa base propio:** Protomaps (PMTiles) recortado a Mérida, servido desde `vendor/basemap/` con `pmtiles.js`; la página no pide nada a terceros. Estilo «grayscale» con etiquetas en español y una sola tipografía. Decisión y mediciones en `docs/DECISIONS.md`.
