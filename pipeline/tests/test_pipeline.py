"""Pruebas de la lógica delicada del pipeline, con datos inventados (no descargan nada).

Son funciones ``test_*`` simples. Uso (desde la raíz del repo; ``pyproject.toml`` ya fija la ruta):
    uv run pytest                 (recomendado: muestra qué prueba falla y por qué)
    PYTHONPATH=pipeline uv run python pipeline/tests/test_pipeline.py     (sin pytest, sirve igual)
"""

from __future__ import annotations

import gzip
import sqlite3
import tempfile
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.geometry import LineString, Point, box

from va_y_ven import (
    access,
    access_tiles,
    analysis_data,
    basemap,
    colonias,
    coverage,
    gtfs,
    population,
    public_data,
    route_streets,
    serve,
    viewer,
)

UNREACHED = access.UNREACHED_M


def _ring(center: tuple[int, int], values: list[int]) -> dict[tuple[int, int], int]:
    """Las 8 celdas alrededor de ``center`` con los valores dados (en orden)."""
    cx, cy = center
    around = [(cx + dx, cy + dy) for dx, dy in viewer._NEIGHBORS]
    return dict(zip(around, values, strict=True))


def test_holes_fill_enclosed_cell_with_neighbor_median():
    cells = _ring((0, 0), [100, 100, 100, 100, 300, 300, 300, 300])
    holes = viewer._holes(cells)
    assert (0, 0, 200, 100, 300) in holes  # mediana, mín y máx de las vecinas


def test_holes_do_not_fill_cell_with_too_few_neighbors():
    cells = _ring((0, 0), [100] * 8)
    too_many = 8 - viewer.FILL_MIN_NEIGHBORS + 1  # con esas menos, quedan bajo el mínimo
    for gone in list(cells)[:too_many]:
        del cells[gone]
    assert all((x, y) != (0, 0) for x, y, *_ in viewer._holes(cells))


def test_holes_never_invent_a_distance_between_2km_and_unreached():
    # 4 vecinas a 100 m y 4 sin conexión: la mediana ingenua sería ~5050 m, que no existe.
    holes = viewer._holes(_ring((0, 0), [100] * 4 + [UNREACHED] * 4))
    medians = {m for x, y, m, *_ in holes if (x, y) == (0, 0)}
    assert medians == {UNREACHED}


def test_grid_cell_with_reachable_and_unreachable_streets_is_unreached():
    # Dos puntos en la misma celda: uno a 100 m y otro sin conexión. Antes salía 5050 m.
    x, y = -89.62, 20.97
    walk = gpd.GeoDataFrame(
        {"walk_m": [100, UNREACHED]}, geometry=[Point(x, y), Point(x + 1e-6, y)], crs=4326
    )
    flat, n_cells, _ = viewer._grid(walk)
    ix, iy, median, lo, hi, est = flat[:6]
    assert (median, lo, hi, est) == (UNREACHED, 100, UNREACHED, 0)


def test_shortest_edge_wins_between_the_same_two_nodes():
    pairs = access.shortest_by_pair(np.array([1, 2]), np.array([2, 1]), np.array([120.0, 50.0]))
    assert len(pairs) == 1 and pairs["len_m"].iloc[0] == 50.0


def test_walk_uses_shortest_of_parallel_ways():
    """Dos tramos entre los nodos 1 y 2 (recto de 100 m y curvo de ~224 m, el curvo al final de la
    lista) y uno más de 2 a 3. Con una parada junto al nodo 1, los puntos del tramo 2-3 deben
    medirse por el recto (~100 m + lo recorrido), no por el curvo."""
    ways = {
        (1, 2): LineString([(0, 0), (100, 0)]),
        (2, 3): LineString([(100, 0), (200, 0)]),
        (1, 2, "curvo"): LineString([(0, 0), (50, 100), (100, 0)]),
    }
    rows = [
        {"u": k[0], "v": k[1], "geometry": g, "lo": k[0], "hi": k[1], "len_m": g.length,
         "len_key": round(g.length, 1)}
        for k, g in ways.items()
    ]
    edges = gpd.GeoDataFrame(rows, geometry="geometry", crs=access.CRS_METERS)
    stops = gpd.GeoDataFrame(
        {"stop_id": ["a"]}, geometry=[Point(0, 5)], crs=access.CRS_METERS
    )
    original = access.walk_edges
    access.walk_edges = lambda: edges
    try:
        walk, _ = access.walk_access(stops=stops, step_m=25.0)
    finally:
        access.walk_edges = original
    on_2_3 = walk[walk.geometry.x > 110]
    assert on_2_3["walk_m"].min() <= 125, on_2_3["walk_m"].min()  # con el bug salía ~236
    # ``edge`` es la fila del tramo y ``k`` el orden de la muestra, en el punto medio de su pedazo
    straight = walk[walk["edge"] == 0].sort_values("k")
    assert list(straight["k"]) == [0, 1, 2, 3], list(straight["k"])
    assert list(straight.geometry.x.round(1)) == [12.5, 37.5, 62.5, 87.5]
    assert set(walk["edge"]) == {0, 1, 2}, set(walk["edge"])  # el tramo curvo (fila 2) también


def test_peak_trips_count_distinct_trips_in_window_across_routes():
    rows = [  # (viaje, parada, salida)
        ("a", "1", "06:59:59"),  # antes de la ventana
        ("b", "1", "07:00:00"),  # entra (el inicio cuenta)
        ("c", "1", "08:59:59"),  # entra
        ("d", "1", "09:00:00"),  # fuera (el fin no cuenta)
        ("e", "1", "25:10:00"),  # hora >= 24 del GTFS: fuera
        ("b", "1", "07:30:00"),  # mismo viaje pasa dos veces por la parada: cuenta una vez
        ("x", "2", "07:15:00"),  # otra parada con otra ruta
    ]
    served = pd.DataFrame(rows, columns=["trip_id", "stop_id", "departure_time"])
    counts = gtfs.peak_trip_counts(served)
    assert counts["1"] == 2 and counts["2"] == 1
    assert "3" not in counts.index  # sin salidas en la ventana no aparece (stops_served pone 0)


def test_sorted_routes_are_distinct_and_in_numeric_order():
    routes = pd.Series(["26", "3", "100", "26", "7B", "3"])
    assert gtfs.sorted_routes(routes) == "3,26,100,7B"  # no "100,26,3": se ordena como número


def test_peak_trips_ignore_blank_departure_times():
    served = pd.DataFrame(
        {"trip_id": ["a", "b"], "stop_id": ["1", "1"], "departure_time": [np.nan, "07:10:00"]}
    )
    assert gtfs.peak_trip_counts(served).to_dict() == {"1": 1}  # antes: ValueError


def test_stops_served_keeps_stops_without_peak_departures_and_lists_routes():
    """GTFS de juguete: la parada 1 tiene 2 salidas en la franja, la 2 ninguna (debe quedar con 0,
    no desaparecer) y la 3 tiene una hora vacía. El viaje ``tx`` es de otro servicio y no cuenta."""
    files = {
        "calendar.txt": "service_id,wednesday\nS,1\nX,0\n",
        "routes.txt": "route_id,route_short_name\n3,R3\n26A,R26.1\n100,R100\n",
        "trips.txt": "trip_id,route_id,service_id\nt1,3,S\nt2,26A,S\nt3,100,S\ntx,100,X\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon\n1,Uno,20.97,-89.62\n2,Dos,20.97,-89.62\n"
        "3,Tres,20.97,-89.62\n",
        "stop_times.txt": "trip_id,stop_id,departure_time\nt1,1,07:10:00\nt2,1,08:05:00\n"
        "t3,1,10:00:00\ntx,1,07:20:00\nt1,2,10:30:00\nt2,3,\nt3,3,07:30:00\n",
    }
    with tempfile.TemporaryDirectory() as tmp:
        for name, text in files.items():
            (Path(tmp) / name).write_text(text, encoding="utf-8")
        got = gtfs.stops_served("weekday", gtfs_dir=Path(tmp), area="all").set_index("stop_id")
    assert list(got.index) == ["1", "2", "3"]  # la 2 no desaparece
    assert got["peak_trips"].to_dict() == {"1": 2, "2": 0, "3": 1}
    assert got["trips"].to_dict() == {"1": 3, "2": 1, "3": 2}  # tx (otro servicio) no cuenta
    assert got.loc["1", "route_list"] == "3,26,100"  # orden numérico, variantes unidas


def _street_points(rows: list[tuple[float, float, int]]) -> gpd.GeoDataFrame:
    """Puntos de calle de juguete (x, y, metros caminando) en metros."""
    return gpd.GeoDataFrame(
        {"walk_m": [w for _, _, w in rows]},
        geometry=[Point(x, y) for x, y, _ in rows],
        crs=access.CRS_METERS,
    )


def test_population_classes_cover_street_far_and_no_street_cases():
    points = _street_points([(10, 0, 150), (3000, 0, 9999)])
    stops = np.array([Point(0, 0)], dtype=object)
    centroids = np.array(
        [Point(20, 0), Point(3010, 0), Point(500, 400), Point(6000, 6000)], dtype=object
    )
    klass, no_street, on_street = population.assign_classes(centroids, points, stops)
    assert klass.tolist()[:2] == [0, 4]  # 150 m caminando; sin conexión (9999)
    assert on_street.tolist() == [True, True, False, False]
    # sin calle cerca: la 3.ª está a ~640 m de una parada (se reporta aparte); la 4.ª a >2.5 km
    # de toda parada, así que caminando serían >2 km (clase 4) y no queda "sin calle".
    assert no_street.tolist() == [False, False, True, False]
    assert klass[3] == 4


def test_edge_walk_gives_best_and_worst_street_around_a_block():
    block = box(0, 0, 50, 50)
    points = _street_points([(-10, 25, 100), (60, 25, 500), (500, 500, 70)])  # el 3.º está lejos
    blocks = np.array([block, box(900, 900, 950, 950)], dtype=object)
    low, high = population.edge_walk(blocks, points)
    assert (low[0], high[0]) == (100, 500)
    assert np.isnan(low[1]) and np.isnan(high[1])  # una manzana sin calles en el borde


def test_population_by_class_weights_by_people_and_excludes_blocks_without_street():
    # 3 manzanas: 100 personas junto a una calle a 100 m, 300 junto a una a 900 m (la otra calle
    # de su borde está a 100 m) y 50 sin calle cerca pero con parada cerca (fuera de los %).
    points = _street_points([(0, 0, 100), (200, 0, 900), (230, 0, 100)])
    stops = gpd.GeoDataFrame(geometry=[Point(0, 0)], crs=access.CRS_METERS)
    fake = gpd.GeoDataFrame(
        {"pob": [100, 300, 50], "MUN": ["050"] * 3},
        geometry=[box(-20, -20, 20, 20), box(190, -20, 215, 20), box(0, 1200, 20, 1220)],
        crs=access.CRS_METERS,
    )
    original = population.blocks
    population.blocks = lambda: fake
    try:
        r = population.population_by_class(points, stops)
    finally:
        population.blocks = original
    assert r["no_street"] == 50 and r["total"] == 450
    # cifra central: 100 -> clase 0 (100 m); 300 -> su centroide (202.5, 0) cae junto a (200, 0):
    # 900 m = clase 3. ≤400 m: 100 / 400 = 25 %; >800 m: 300 / 400 = 75 %
    assert r["le400"] == 25.0 and r["gt800"] == 75.0
    # con la mejor calle del borde (100 m) las 300 pasan a ≤200 m; con la peor (900 m) se quedan
    assert r["le400_range"] == [25, 100] and r["gt800_range"] == [0, 75]


def test_public_clean_name_strips_only_the_trailing_stop_number():
    assert public_data.clean_name("Parque Caucel_2050") == "Parque Caucel"
    assert public_data.clean_name("C-59-G x 110 Col. Dzitya_3390") == "C-59-G x 110 Col. Dzitya"
    assert public_data.clean_name("Calle 60 x 55") == "Calle 60 x 55"  # sin sufijo: igual


def test_public_main_trip_is_the_most_used_shape_of_each_direction():
    rows = [  # (ruta, sentido, trazo, viaje): en el sentido 0, "B" tiene 2 viajes y "A" 1
        ("95", "0", "A", "t1"), ("95", "0", "B", "t2"), ("95", "0", "B", "t3"),
        ("95", "1", "C", "t4"), ("95", "1", "D", "t5"),  # empate: gana el trazo "C" (orden)
    ]
    trips = pd.DataFrame(rows, columns=["base_route", "direction_id", "shape_id", "trip_id"])
    best = public_data.main_trips(trips).set_index("direction_id")
    assert best.loc["0", "shape_id"] == "B" and best.loc["0", "trip_id"] == "t2"
    assert best.loc["1", "shape_id"] == "C" and len(best) == 2


def test_public_main_trips_rejects_route_names_that_are_not_safe_file_names():
    trips = pd.DataFrame(
        [("../../x", "0", "A", "t1")],
        columns=["base_route", "direction_id", "shape_id", "trip_id"],
    )
    try:
        public_data.main_trips(trips)
    except ValueError:
        return
    raise AssertionError("debía rechazar una ruta con nombre no numérico")


def test_public_stops_follow_the_trip_order_as_numbers_not_text():
    st = pd.DataFrame(  # como texto, "10" iría antes que "2"
        {"trip_id": ["t"] * 3, "stop_id": ["c", "b", "a"], "stop_sequence": ["10", "2", "1"]}
    )
    assert public_data.stops_by_trip(st) == {"t": ["a", "b", "c"]}


def test_public_simplify_drops_a_1m_wiggle_keeps_ends_and_a_real_bend():
    x, y, m = -89.62, 20.97, 9e-6  # ~1 m en latitud
    straight = LineString([(x, y), (x + 0.001, y + m), (x + 0.002, y)])  # el medio se desvía 1 m
    bent = LineString([(x, y), (x + 0.001, y + 100 * m), (x + 0.002, y)])  # el medio, 100 m
    lines = gpd.GeoSeries([straight, bent], index=["s", "b"], crs=4326)
    out = public_data.simplify_lines(lines, tol_m=5)
    end = round(x + 0.002, 5)  # el trazo sale redondeado a 5 decimales
    assert out["s"] == [[x, y], [end, y]]
    assert len(out["b"]) == 3 and out["b"][0] == [x, y] and out["b"][-1] == [end, y]


def test_public_card_outline_drops_a_40m_bend_but_keeps_a_200m_one():
    x, y, m = -89.62, 20.97, 9e-6
    small = LineString([(x, y), (x + 0.001, y + 40 * m), (x + 0.002, y)])
    big = LineString([(x, y), (x + 0.001, y + 200 * m), (x + 0.002, y)])
    out = public_data.simplify_lines(gpd.GeoSeries([small, big], index=["s", "b"], crs=4326),
                                     public_data.CARD_SIMPLIFY_M)
    assert len(out["s"]) == 2 and len(out["b"]) == 3


def test_serve_parses_one_byte_range_and_rejects_the_rest():
    assert serve.parse_range("", 100) is None
    assert serve.parse_range("bytes=0-9", 100) == (0, 9)
    assert serve.parse_range("bytes=90-", 100) == (90, 99)  # sin fin: hasta el último byte
    assert serve.parse_range("bytes=90-500", 100) == (90, 99)  # el fin se recorta al tamaño
    assert serve.parse_range("bytes=-10", 100) == (90, 99)  # los últimos 10 bytes
    for bad in ["bytes=100-", "bytes=5-2", "bytes=-", "bytes=-0", "items=0-1", "bytes=0-1,5-6"]:
        try:
            serve.parse_range(bad, 100)
        except ValueError:
            continue
        raise AssertionError(f"debía rechazar {bad!r}")


def test_serve_only_allows_files_under_web_and_public_data():
    assert serve.allowed_file("/web/index.html") is not None
    assert serve.allowed_file("/web/js/../index.html") is not None  # sigue dentro de web/
    outside_paths = ["/README.md", "/web/../README.md", "/web/..%2FREADME.md", "/data/raw/x"]
    for outside in [*outside_paths, "/../etc/passwd"]:
        assert serve.allowed_file(outside) is None, outside


def test_serve_sends_exactly_the_requested_bytes_and_hides_other_folders():
    index = gtfs.ROOT / "web" / "index.html"
    full = index.read_bytes()
    with ThreadingHTTPServer(("127.0.0.1", 0), serve.Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        part = urllib.request.Request(f"{base}/web/index.html", headers={"Range": "bytes=10-29"})
        with urllib.request.urlopen(part) as r:
            assert r.status == 206 and r.headers["Content-Range"] == f"bytes 10-29/{len(full)}"
            assert r.headers["Content-Length"] == "20" and r.read() == full[10:30]
        with urllib.request.urlopen(f"{base}/web/index.html") as r:
            assert r.status == 200 and r.read() == full
        try:
            urllib.request.urlopen(f"{base}/data/raw/gtfs/stops.txt")
        except urllib.error.HTTPError as e:
            assert e.code == 404
        else:
            raise AssertionError("no debía servir data/raw")
        server.shutdown()


def test_basemap_rejects_downloads_whose_digest_does_not_match():
    import base64
    import hashlib

    data = b"mapa"
    sha256 = hashlib.sha256(data).hexdigest()
    sha512 = "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()
    assert basemap.verified(data, sha256, "a") == data
    assert basemap.verified(data, sha512, "b") == data
    for expected in (sha256, sha512):
        try:
            basemap.verified(b"alterado", expected, "x")
        except RuntimeError:
            continue
        raise AssertionError("debía rechazar un archivo alterado")
    # Las huellas fijadas tienen la forma esperada (un descuido al pegarlas la rompería)
    assert all(len(h) == 64 for h in [basemap.CLI_SHA256, *basemap.ASSETS.values()])
    npm = [i for _, i in basemap.NPM.values()]
    assert all(i.startswith("sha512-") and len(i) == 7 + 88 for i in npm)


def test_serve_args_default_to_this_machine_only():
    assert serve.parse_args([]) == (8000, False)
    assert serve.parse_args(["9000"]) == (9000, False)
    assert serve.parse_args(["--lan"]) == (8000, True)
    assert serve.parse_args(["--lan", "9000"]) == (9000, True)
    assert serve.parse_args(["9000", "--lan"]) == (9000, True)


def test_colonias_names_and_assignment_follow_the_documented_rules():
    from shapely.geometry import LineString, Polygon

    name = colonias.colonia_name
    assert name("Colonia  San José Tzal") == "San José Tzal" and name("Fracc. Lourdes") == "Lourdes"
    assert name("Manzana 115") is None and name("x") is None
    assert name("<b>" + "a" * 80) is None  # largo: no cabe en una tarjeta
    assert colonias.name_key("Sian Ka'an") == colonias.name_key("SIAN KAAN")

    def way(*pts):
        return {"type": "way", "role": "outer", "geometry": [{"lon": x, "lat": y} for x, y in pts]}

    # relación de OpenStreetMap con el contorno partido en dos tramos: se arma un cuadrado de 1 x 1
    halves = [way((0, 0), (1, 0), (1, 1)), way((1, 1), (0, 1), (0, 0))]
    assert abs(colonias.shape({"type": "relation", "members": halves}).area - 1) < 1e-9
    open_way = {"type": "way", "geometry": way((0, 0), (1, 0))["geometry"]}
    assert colonias.shape(open_way) is None  # un contorno abierto no es un polígono

    # en metros: «Uno» es un polígono de 1 km; «Dos» un punto a 3 km; «Lejos» queda a más de 800 m
    square = Polygon([(0, 0), (1000, 0), (1000, 1000), (0, 1000)])
    polys = gpd.GeoDataFrame({"name": ["Uno"]}, geometry=[square], crs=32616)
    far = np.array([[3000.0, 500.0], [6000.0, 500.0]])
    walk = LineString([(-500, 500), (4000, 500)])
    names, gap = colonias.route_colonias([walk], polys, ["Dos", "Lejos"], far)
    assert names == ["Uno", "Dos"]  # en el orden recorrido y sin «Lejos»
    assert 0.3 < gap < 0.5  # lo que no tiene polígono ni punto a <= 800 m queda sin colonia
    one = np.array([[500.0, 1500.0]])
    same, _ = colonias.route_colonias([LineString([(500, -300), (500, 1300)])], polys, ["Uno"], one)
    assert same == ["Uno"]  # mismo nombre por polígono y por punto: una sola vez


def test_fine_distance_bins_add_up_to_the_coarse_access_classes():
    walk = np.append(np.arange(0, 2601, 1.0), UNREACHED)
    fine = np.digitize(walk, population.FINE_EDGES, right=True)
    coarse = np.digitize(walk, population.EDGES, right=True)
    # recipientes de 100 m: 0-1 = hasta 200 m, 0-3 = hasta 400, 0-7 = hasta 800, 0-19 = hasta 2000
    assert (np.digitize(fine, [1, 3, 7, 19], right=True) == coarse).all()
    assert len(population.FINE_EDGES) + 1 == analysis_data.N_BINS == 21


def test_ageb_histograms_count_only_valid_blocks_and_every_ageb_appears():
    ageb = np.array(["A", "A", "B", "B"])
    klass, pob = np.array([0, 1, 0, 20]), np.array([10, 5, 7, 3])
    valid = np.array([True, True, False, True])  # la manzana de 7 personas no tiene calle cercana
    h = analysis_data.histograms(ageb, klass, pob, valid, ["A", "B", "C"])
    assert h["A"][0] == 10 and h["A"][1] == 5 and sum(h["A"]) == 15
    assert h["B"][20] == 3 and sum(h["B"]) == 3  # la inválida no cuenta
    assert h["C"] == [0] * analysis_data.N_BINS  # un AGEB sin manzanas válidas sale en ceros


def test_route_sets_ignore_border_lines_and_corner_clips_and_keep_stop_routes_apart():
    polys = gpd.GeoDataFrame({"id": ["X", "Y"]}, crs=32616,
                             geometry=[box(0, 0, 1000, 1000), box(1000, 0, 2000, 1000)])
    stops = gpd.GeoDataFrame({"route_list": ["3,26", "3", "99"]}, crs=32616,
                             geometry=[Point(500, 500), Point(1500, 500), Point(5000, 5000)])
    lines = gpd.GeoDataFrame({"base_route": ["3", "9", "40", "7"]}, crs=32616, geometry=[
        LineString([(-200, 500), (2200, 500)]),  # cruza X y Y, y para en los dos
        LineString([(1000, 0), (1000, 1000)]),   # va por el borde entre X y Y: no es de ninguno
        LineString([(500, -200), (500, 1200)]),  # cruza X sin parar
        LineString([(-200, 800), (5, 800)]),     # solo roza la esquina de X (5 m): no cuenta
    ])
    out = analysis_data.route_sets(polys, stops, lines)
    assert out["X"] == (1, ["3", "26"], ["40"])  # orden numérico, no de texto
    assert out["Y"] == (1, ["3"], [])  # la ruta 99 está fuera de todo AGEB y no aparece


def test_route_streets_share_the_common_stretch_and_do_not_repeat_edges():
    y = 2_300_000.0
    sh = gpd.GeoDataFrame({"shape_id": ["a", "b", "a2"]}, crs=32616, geometry=[
        LineString([(500_000, y), (500_100, y)]),  # ruta 1
        LineString([(500_050, y), (500_150, y)]),  # ruta 2: comparte los 50 m del medio
        LineString([(500_000, y), (500_100, y)]),  # otra variante de la ruta 1, idéntica
    ])
    sr = pd.DataFrame({"shape_id": ["a", "b", "a2"], "base_route": ["1", "2", "1"]})
    samples = coverage.sample_cells(sh)
    cells, pairs = coverage.cell_routes(samples, sh, sr)
    edges = route_streets.street_edges(samples, cells, pairs)
    merged = route_streets.merge_by_routes(edges).set_index("routes").geometry.length
    assert sorted(merged.index) == ["1", "1,2", "2"]
    assert 40 < merged["1,2"] < 80  # el tramo común (50 m) más lo que alcanza la tolerancia
    assert abs(merged.sum() - 150) < 15  # cada metro de calle sale una vez, aunque lo usen varias
    assert len(edges) == len(edges.drop_duplicates("geometry"))
    # cada arista une dos celdas vecinas: nunca salta un tramo sin servicio
    assert edges.geometry.length.max() < 15


def _runs(edges, ks, walks, lengths):
    points = pd.DataFrame({"edge": edges, "k": ks, "walk_m": walks})
    return access_tiles.runs(points, np.array(lengths, dtype=float))


def test_access_classes_and_runs_split_on_class_change_and_on_skipped_samples():
    classes = access_tiles.classes(np.array([0, 200, 201, 400, 800, 2000, 2001, 9999]))
    assert list(classes) == [0, 0, 1, 1, 2, 3, 4, 4]  # cada borde pertenece a su clase
    # tramo 0 de 100 m (4 muestras de 25 m) y tramo 1 de 30 m (1 muestra de 30 m)
    t = _runs([0, 0, 0, 0, 1], [0, 1, 2, 3, 0], [100, 150, 300, 350, 9999], [100, 30])
    assert t[["edge", "a", "b", "cls", "whole"]].values.tolist() == [
        [0, 0, 50, 0, False], [0, 50, 100, 1, False], [1, 0, 30, 4, True]]
    # el filtro de distancia quitó la muestra 2: la corrida no puede cruzar el hueco
    t = _runs([0, 0, 0], [0, 1, 3], [100, 100, 100], [100])
    assert t[["a", "b", "whole"]].values.tolist() == [[0, 50, False], [75, 100, False]]
    # todo el tramo con una sola clase: ``whole``
    assert _runs([0, 0], [0, 1], [100, 100], [50])["whole"].tolist() == [True]
    try:
        _runs([1, 0], [0, 0], [100, 100], [10, 10])
    except ValueError:
        pass
    else:
        raise AssertionError("Los puntos desordenados deben rechazarse")


def test_access_run_lines_cut_the_edge_geometry_without_gaps_at_the_ends():
    line = LineString([(0, 0), (100, 0)])
    t = _runs([0, 0, 0, 0], [0, 1, 2, 3], [100, 100, 300, 300], [100])
    first, second = access_tiles.run_lines(t, np.array([line], dtype=object))
    assert (first.coords[0], first.coords[-1]) == ((0.0, 0.0), (50.0, 0.0))  # llega a la esquina
    assert (second.coords[0], second.coords[-1]) == ((50.0, 0.0), (100.0, 0.0))
    whole = access_tiles.run_lines(_runs([0, 0], [0, 1], [100, 100], [50]),
                                   np.array([LineString([(0, 0), (50, 0)])], dtype=object))
    assert whole[0].length == 50


def _varint_at(buf, i):
    n = shift = 0
    while True:
        b = buf[i]
        i, n, shift = i + 1, n | (b & 0x7F) << shift, shift + 7
        if b < 0x80:
            return n, i


def _fields(buf):
    """Lector mínimo de protobuf: (número, valor) con bytes para los campos con largo."""
    i = 0
    while i < len(buf):
        key, i = _varint_at(buf, i)
        if key & 7 == 0:
            value, i = _varint_at(buf, i)
        else:
            size, i = _varint_at(buf, i)
            value, i = buf[i:i + size], i + size
        yield key >> 3, value


def _decode_tile(data):
    """(nombre de la capa, extensión, [(clase, [línea, ...]), ...]) de una tesela MVT nuestra."""
    (_, layer), = _fields(data)
    name, extent, values, features = None, None, [], []
    for number, value in _fields(layer):
        if number == 1:
            name = value.decode()
        elif number == 5:
            extent = value
        elif number == 4:
            values.append(dict(_fields(value))[5])
        elif number == 2:
            f = dict(_fields(value))
            tags, i = [], 0
            while i < len(f[2]):
                n, i = _varint_at(f[2], i)
                tags.append(n)
            assert f[3] == 2 and tags[0] == 0  # LINESTRING con la clave «c»
            words, i = [], 0
            while i < len(f[4]):
                n, i = _varint_at(f[4], i)
                words.append(n)
            lines, cx, cy, i = [], 0, 0, 0
            while i < len(words):
                assert words[i] == 9  # MoveTo ×1
                cx, cy = cx + _unzig(words[i + 1]), cy + _unzig(words[i + 2])
                line, count = [(cx, cy)], words[i + 3] >> 3
                assert words[i + 3] & 7 == 2
                for j in range(count):
                    cx += _unzig(words[i + 4 + 2 * j])
                    cy += _unzig(words[i + 5 + 2 * j])
                    line.append((cx, cy))
                lines.append(line)
                i += 4 + 2 * count
            features.append((values[tags[1]], lines))
    return name, extent, features


def _unzig(n):
    return (n >> 1) ^ -(n & 1)


def test_mvt_bytes_follow_the_spec_for_one_line():
    """Bytes calculados a mano con la especificación MVT 2.1, sin usar el codificador."""
    line = np.array([[0, 0], [10, -10]])
    geometry = bytes([9, 0, 0, 10, 20, 19])  # MoveTo(0,0); LineTo(+10,-10) con zigzag 20 y 19
    # propiedad c = valor 1; tipo LINESTRING (2); geometría
    feature = bytes([0x12, 2, 0, 1, 0x18, 2, 0x22, len(geometry)]) + geometry
    layer = bytes([0x78, 2, 0x0A, 6]) + b"acceso" + bytes([0x28, 0x80, 0x20, 0x1A, 1]) + b"c"
    for v in range(5):
        layer += bytes([0x22, 2, 0x28, v])
    layer += bytes([0x12, len(feature)]) + feature
    assert access_tiles.encode_tile({1: [line]}) == bytes([0x1A, len(layer)]) + layer


def test_mvt_roundtrip_keeps_every_line_and_class():
    a = np.array([[0, 0], [100, 50], [4095, 4095]])
    b = np.array([[-16, 7], [20, 7]])  # el buffer deja coordenadas negativas
    c = np.array([[500, 500], [500, 600]])
    name, extent, features = _decode_tile(access_tiles.encode_tile({0: [a, b], 4: [c]}, 2048))
    assert (name, extent) == ("acceso", 2048)
    assert features == [(0, [[tuple(p) for p in a], [tuple(p) for p in b]]),
                        (4, [[tuple(p) for p in c]])]


def test_tiles_keep_a_line_across_a_tile_edge_in_both_tiles_and_skip_empty_ones():
    # a zoom 1 hay 4 teselas; la línea cruza de la 0/0 a la 1/0 (x = 0 en Web Mercator)
    lines = [LineString([(-3e6, 1e7), (3e6, 1e7)]), LineString([(5e6, -1e7), (6e6, -1e7)])]
    geoms = np.array(lines, dtype=object)
    cls = np.array([2, 3])
    tree = shapely.STRtree(geoms)
    left = _decode_tile(access_tiles.make_tile(geoms, cls, tree, 1, 0, 0))[2]
    right = _decode_tile(access_tiles.make_tile(geoms, cls, tree, 1, 1, 0))[2]
    assert [c for c, _ in left] == [2] and [c for c, _ in right] == [2]  # la otra no entra
    (_, (l_line,)), (_, (r_line,)) = left[0], right[0]
    units = access_tiles.extent(1)  # a zoom 1 la resolución es la de zoom bajo
    assert l_line[-1][0] > units and r_line[0][0] < 0  # pasa del borde (buffer): sin hueco
    assert _decode_tile(access_tiles.make_tile(geoms, cls, tree, 1, 0, 0))[1] == units
    assert access_tiles.make_tile(geoms, cls, tree, 1, 0, 1) is None  # abajo a la izquierda: nada
    assert access_tiles.make_tile(geoms, cls, tree, 1, 1, 1) is not None  # la segunda línea



def test_mbtiles_store_rows_in_tms_order_and_pmtiles_metadata_is_complete():
    tiles = {(2, 1, 0): gzip.compress(b"x"), (3, 5, 6): gzip.compress(b"y")}
    with tempfile.TemporaryDirectory() as tmp:
        bounds = (-90.0, 20.0, -89.0, 21.0)
        path = access_tiles.write_mbtiles(Path(tmp) / "t.mbtiles", tiles, bounds)
        db = sqlite3.connect(path)
        rows = db.execute("SELECT zoom_level, tile_column, tile_row FROM tiles ORDER BY 1")
        rows = rows.fetchall()
        meta = dict(db.execute("SELECT name, value FROM metadata"))
        db.close()
    assert rows == [(2, 1, 3), (3, 5, 1)]  # fila TMS = 2**z - 1 - y
    assert (meta["format"], meta["minzoom"], meta["maxzoom"]) == ("pbf", "2", "3")
    assert '"id": "acceso"' in meta["json"]


def test_access_stop_rows_clean_names_round_coordinates_and_keep_route_order():
    stops = gpd.GeoDataFrame(
        {"stop_id": ["10", "11"], "stop_name": ["Parque Caucel_2050", np.nan],
         "route_list": ["3,26,100", "9"]},
        geometry=[Point(-89.123456789, 20.987654321), Point(-89.5, 21.0)], crs=4326,
    )
    assert access_tiles.stop_rows(stops) == [
        ["10", 20.98765, -89.12346, "Parque Caucel", "3,26,100"],  # [id, lat, lon, nombre, rutas]
        ["11", 21.0, -89.5, "", "9"],  # un nombre vacío en el GTFS queda como texto vacío
    ]


if __name__ == "__main__":
    tests = {n: f for n, f in globals().items() if n.startswith("test_")}
    for name, fn in tests.items():
        fn()
        print(f"ok  {name}")
    print(f"{len(tests)} pruebas pasaron")
