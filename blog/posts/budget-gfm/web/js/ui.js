// Browser components of the post: data loading, theme, maps and charts.
import * as Plot from "https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.17/+esm";
import L from "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/+esm";
import { BANDS, harmonicFit, parseSeries, seriesBytes, toDate, values } from "./core.js";

const DATA = new URL("../data/", import.meta.url);
const LEAFLET_CSS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";
const WORLD = "https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-50m.json";
const TOPOJSON = "https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/+esm";
const fmt = (v, d = 3) => (v == null || Number.isNaN(v) ? "–" : v.toFixed(d));
const fmtDate = (d) => d.toISOString().slice(0, 10);

/* ---------------- data ---------------- */

export const loadJSON = async (name) => (await fetch(new URL(name, DATA))).json();
export const loadText = async (name) => (await fetch(new URL(name, DATA))).text();

// Bytes [start, start + len) of a data file, via an HTTP Range request. A server that ignores Range
// (answers 200 with the whole file, e.g. some dev servers) gets the file kept and sliced instead.
const wholeFiles = new Map();
async function fetchRange(name, start, len) {
  if (!wholeFiles.has(name)) {
    const r = await fetch(new URL(name, DATA), { headers: { Range: `bytes=${start}-${start + len - 1}` } });
    if (r.status === 206) return r.arrayBuffer();
    if (!wholeFiles.has(name)) wholeFiles.set(name, r.arrayBuffer());
  }
  return (await wholeFiles.get(name)).slice(start, start + len);
}

/** Series of a point of points.json: its record in series_<key prefix>.bin at byte offset p.o */
const seriesCache = new Map();
export function loadSeries(p) {
  if (!seriesCache.has(p.key)) {
    seriesCache.set(p.key, fetchRange(`series_${p.key[0]}.bin`, p.o, seriesBytes(p.n)).then(parseSeries));
  }
  return seriesCache.get(p.key);
}

export async function loadTrainAnim() {
  const meta = await loadJSON("train_anim.json");
  const buf = await (await fetch(new URL("train_anim.bin", DATA))).arrayBuffer();
  meta.pred = new Int16Array(buf); // (epochs, days, bands) * 10000
  return meta;
}

/* ---------------- theme ---------------- */

export function readTheme() {
  const cs = getComputedStyle(document.body);
  const v = (n) => cs.getPropertyValue(`--viz-${n}`).trim();
  return {
    dark: document.body.classList.contains("quarto-dark"),
    surface: v("surface"), text: v("text"), text2: v("text-2"), muted: v("muted"), grid: v("grid"),
    land: v("land"), border: v("border"),
    neutral: v("neutral"), series: [v("s1"), v("s2"), v("s3"), v("s4"), v("s5")],
  };
}

/** For Generators.observe: notifies with readTheme() now and on every light/dark switch. */
export function observeTheme(notify) {
  const read = () => notify(readTheme());
  read();
  const mo = new MutationObserver(read);
  mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  return () => mo.disconnect();
}

// sequential blue, light -> dark (reference palette steps 150..650)
const BLUES = ["#b7d3f6", "#86b6ef", "#5598e7", "#2a78d6", "#1c5cab", "#104281"];
function ramp(stops) {
  const rgb = stops.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
  return (u) => {
    const x = Math.min(1, Math.max(0, u)) * (rgb.length - 1);
    const i = Math.min(rgb.length - 2, Math.floor(x));
    const f = x - i;
    return `rgb(${rgb[i].map((c, k) => Math.round(c + f * (rgb[i + 1][k] - c))).join(",")})`;
  };
}
export const blues = (dark) => ramp(dark ? [...BLUES].reverse() : BLUES);

/* ---------------- map ---------------- */

function ensureLeafletCss() {
  if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
    document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: LEAFLET_CSS }));
  }
}

// Natural Earth land + country borders, drawn in the theme colors instead of a tile service
let worldP;
function world() {
  worldP ??= Promise.all([import(TOPOJSON), fetch(WORLD).then((r) => r.json())]).then(([topo, w]) => ({
    land: mapCoords(dropAntarctica(topo.feature(w, w.objects.land)), unwrap),
    borders: mapCoords(topo.mesh(w, w.objects.countries, (a, b) => a !== b), unwrap),
  }));
  return worldP;
}

// Rings crossing the antimeridian (Russia, Fiji) jump from +180 to -180, which Leaflet draws as a
// band around the whole world; keep consecutive vertices within 180° (parts end up beyond ±180).
function unwrap(line) {
  let prev = line[0][0];
  return line.map(([lon, lat]) => {
    while (lon - prev > 180) lon -= 360;
    while (lon - prev < -180) lon += 360;
    prev = lon;
    return [lon, lat];
  });
}

/** Applies f to every ring / line of a GeoJSON feature, collection or geometry. */
function mapCoords(g, f) {
  if (g.type === "FeatureCollection") return { ...g, features: g.features.map((x) => mapCoords(x, f)) };
  if (g.type === "Feature") return { ...g, geometry: mapCoords(g.geometry, f) };
  const c = g.coordinates;
  if (g.type === "LineString") return { ...g, coordinates: f(c) };
  if (g.type === "Polygon" || g.type === "MultiLineString") return { ...g, coordinates: c.map(f) };
  if (g.type === "MultiPolygon") return { ...g, coordinates: c.map((p) => p.map(f)) };
  return g;
}

// Antarctica reaches the pole, which Web Mercator stretches to infinity; there are no points on it
function dropAntarctica(land) {
  const keep = (poly) => poly[0].some(([, lat]) => lat > -60);
  const strip = (g) => (g.type === "MultiPolygon" ? { ...g, coordinates: g.coordinates.filter(keep) } : g);
  return land.type === "FeatureCollection"
    ? { ...land, features: land.features.map((f) => ({ ...f, geometry: strip(f.geometry) })) }
    : { ...land, geometry: strip(land.geometry) };
}

/**
 * Leaflet map of `points` that works as an Observable view: `.value` is the clicked point.
 * style(p, theme) -> {fill, stroke, hollow}; tip(p) -> html. Recolors itself on theme switches.
 */
export function pointMap(points, { style, tip, initial, center = [50, 10], zoom = 4, height = 440 }) {
  ensureLeafletCss();
  const root = document.createElement("div");
  root.className = "viz-map";
  root.style.height = `${height}px`;
  const map = L.map(root, {
    preferCanvas: true, scrollWheelZoom: false, center, zoom, minZoom: 1, maxZoom: 12,
    maxBounds: [[-65, -240], [85, 240]], maxBoundsViscosity: 1,
  });
  map.attributionControl.setPrefix(false).addAttribution('<a href="https://www.naturalearthdata.com/">Natural Earth</a>');
  map.on("focus", () => map.scrollWheelZoom.enable());
  map.on("blur mouseout", () => map.scrollWheelZoom.disable());
  map.createPane("base").style.zIndex = 200;
  // SVG, not canvas: the canvas renderer kept the extent of the first view and cut off the land when zooming out
  const baseRenderer = L.svg({ pane: "base", padding: 1 });
  const renderer = L.canvas({ padding: 0.5, tolerance: 4 });
  let land, borders;
  world().then((w) => {
    land = L.geoJSON(w.land, { pane: "base", renderer: baseRenderer, interactive: false }).addTo(map);
    borders = L.geoJSON(w.borders, { pane: "base", renderer: baseRenderer, interactive: false }).addTo(map);
    paint();
  });
  const markers = points.map((p) => {
    const m = L.circleMarker([p.lat, p.lon], { renderer, radius: 4, weight: 1.5 });
    m.bindTooltip(() => tip(p), { className: "viz-tip", direction: "top", offset: [0, -4] });
    m.on("click", () => select(p));
    return m.addTo(map);
  });
  const ring = L.circleMarker([0, 0], { renderer, radius: 9, weight: 2.5, fill: false, interactive: false });

  function paint() {
    const theme = readTheme();
    land?.setStyle({ stroke: false, fillColor: theme.land, fillOpacity: 1 });
    borders?.setStyle({ color: theme.border, weight: 0.7, opacity: 1 });
    markers.forEach((m, i) => {
      const s = style(points[i], theme);
      m.setStyle({ color: s.stroke ?? s.fill, fillColor: s.hollow ? theme.surface : s.fill, fillOpacity: 0.9, opacity: 1 });
    });
    ring.setStyle({ color: theme.text });
  }
  function select(p) {
    root.value = p;
    ring.setLatLng([p.lat, p.lon]).addTo(map).bringToFront();
    root.dispatchEvent(new Event("input", { bubbles: true }));
  }
  paint();
  new MutationObserver(paint).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  // Leaflet needs a real size; the element is attached after this returns
  new ResizeObserver(() => map.invalidateSize()).observe(root);
  if (initial) {
    root.value = initial;
    ring.setLatLng([initial.lat, initial.lon]).addTo(map);
  }
  /** Select `p` from code (as a click would) and pan to it. */
  root.select = (p) => {
    select(p);
    map.panTo([p.lat, p.lon]);
  };
  return root;
}

export function legend(items) {
  const el = document.createElement("div");
  el.className = "viz-legend";
  el.innerHTML = items
    .map((it) =>
      it.ramp
        ? `<span>${it.lo}<span class="ramp" style="background:linear-gradient(90deg,${it.ramp.join(",")})"></span>${it.hi}</span>`
        : it.dash
          ? `<span><span class="dash" style="${it.color ? `border-color:${it.color}` : ""}"></span>${it.label}</span>`
          : `<span><span class="sw ${it.ring ? "ring" : ""}" style="background:${it.color ?? ""}"></span>${it.label}</span>`,
    )
    .join("");
  return el;
}

/* ---------------- charts ---------------- */

const axisStyle = (theme) => ({
  style: { color: theme.text2, background: "transparent", fontSize: "11px" },
  marginLeft: 48,
});

/** Full series of one band / index, with the selected window shaded and DISFOR labels marked. */
export function seriesChart(series, { band, theme, labels = [], window: win, width, height = 220 }) {
  const data = Array.from(series.day, (d, i) => ({ date: toDate(d), v: values(series.x, band, i) }));
  const marks = [];
  if (win) marks.push(Plot.rectX([win], { x1: (w) => toDate(w), x2: (w) => toDate(w + 365), fill: theme.neutral, fillOpacity: 0.35 }));
  // DISFOR labels: a rule at each label start, names in a band above the plot
  labels.forEach(([name, start], k) => {
    const d = new Date(Math.max(new Date(start), toDate(series.day[0])));
    marks.push(Plot.ruleX([d], { stroke: theme.text2, strokeDasharray: "2,3" }));
    marks.push(Plot.text([d], { x: (x) => x, frameAnchor: "top", dy: -24 + (k % 2) * 12, dx: 3, textAnchor: "start", text: () => name, fill: theme.text2, fontSize: 10 }));
  });
  if (labels.length) height += 24;
  marks.push(
    Plot.gridY({ stroke: theme.grid, strokeOpacity: 1 }),
    Plot.dot(data, { x: "date", y: "v", r: 2.5, fill: theme.series[0], stroke: theme.surface, strokeWidth: 0.5 }),
    Plot.tip(data, Plot.pointerX({ x: "date", y: "v", title: (d) => `${fmtDate(d.date)}\n${band} ${fmt(d.v)}` })),
  );
  return Plot.plot({ ...axisStyle(theme), width, height, marginTop: labels.length ? 44 : 20, x: { type: "utc", label: null }, y: { label: band, nice: true }, marks });
}

/** Observations of one window, a harmonic fit and its components. Returns {plot, fit}. */
export function harmonicChart(series, idx, start, { band, K, theme, width }) {
  const t = idx.map((i) => series.day[i] - start);
  const y = idx.map((i) => values(series.x, band, i));
  const fit = harmonicFit(t, y, K);
  const obs = t.map((ti, k) => ({ date: toDate(start + ti), v: y[k] }));
  const days = Array.from({ length: 365 }, (_, k) => k);
  const curve = fit ? days.map((k) => ({ date: toDate(start + k), v: fit.predict(k) })) : [];
  const comps = fit
    ? Array.from({ length: K }, (_, j) => days.map((k) => ({ date: toDate(start + k), v: fit.component(j + 1, k), k: j + 1 }))).flat()
    : [];
  const x = { type: "utc", label: null, domain: [toDate(start), toDate(start + 365)] };
  const main = Plot.plot({
    ...axisStyle(theme), width, height: 240, x, y: { label: band, nice: true },
    marks: [
      Plot.gridY({ stroke: theme.grid, strokeOpacity: 1 }),
      Plot.line(curve, { x: "date", y: "v", stroke: theme.series[0], strokeWidth: 2 }),
      Plot.ruleY(fit ? [fit.coef[0]] : [], { stroke: theme.text2, strokeDasharray: "4,3" }),
      Plot.dot(obs, { x: "date", y: "v", r: 3, fill: theme.text, stroke: theme.surface, strokeWidth: 0.75 }),
      Plot.text(fit ? [fit.coef[0]] : [], { y: (d) => d, frameAnchor: "right", dy: -6, text: (d) => `intercept ${fmt(d, 4)}`, fill: theme.text2, fontSize: 10 }),
      Plot.tip(obs, Plot.pointerX({ x: "date", y: "v", title: (d) => `${fmtDate(d.date)}\n${band} ${fmt(d.v)}` })),
    ],
  });
  // one panel per harmonic on a shared y scale (amplitudes comparable), its coefficients written on it
  const terms = fit
    ? Array.from({ length: K }, (_, j) => {
      const k = j + 1, a = fit.coef[2 * k - 1], b = fit.coef[2 * k];
      return { k, a, b, amp: Math.hypot(a, b) };
    })
    : [];
  const A = Math.max(1e-6, ...terms.map((d) => d.amp));
  const parts = K > 0 && fit
    ? Plot.plot({
      ...axisStyle(theme), width, height: 30 + 56 * K, x,
      y: { label: null, ticks: 0, domain: [-1.1 * A, 2.1 * A] }, fy: { axis: null, padding: 0.12 },
      marks: [
        Plot.ruleY([0], { stroke: theme.grid }),
        Plot.line(comps, { x: "date", y: "v", fy: "k", stroke: theme.series[0], strokeWidth: 1.5 }),
        Plot.text(terms, {
          fy: "k", frameAnchor: "top-left", dx: 4, dy: 3, fill: theme.text, fontSize: 11,
          text: (d) => `k=${d.k} · period ${(365.25 / d.k).toFixed(0)} d · cos ${fmt(d.a, 4)} · sin ${fmt(d.b, 4)}`,
        }),
      ],
    })
    : null;
  return { main, parts, fit, n: t.length };
}

/** One-click choice between `options` (a row of toggle buttons); an Observable view. */
export function segmented(options, { label, value = options[0], format = String } = {}) {
  const root = document.createElement("div");
  root.className = "viz-seg";
  if (label) root.append(Object.assign(document.createElement("span"), { className: "viz-seg-label", textContent: label }));
  const group = document.createElement("div");
  group.className = "viz-seg-opts";
  group.setAttribute("role", "group");
  const buttons = options.map((o) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: format(o) });
    b.onclick = () => set(o, true);
    group.append(b);
    return b;
  });
  root.append(group);
  function set(o, notify) {
    root.value = o;
    buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i] === o)));
    if (notify) root.dispatchEvent(new Event("input", { bubbles: true }));
  }
  set(options.includes(value) ? value : options[0], false);
  /** Set the value from code (as a click would). */
  root.set = (o) => options.includes(o) && set(o, true);
  return root;
}

/** A row of plain action buttons: items [{label, ...}], onClick(item). Not a view. */
export function buttonRow(items, { label, onClick }) {
  const root = document.createElement("div");
  root.className = "viz-seg";
  if (label) root.append(Object.assign(document.createElement("span"), { className: "viz-seg-label", textContent: label }));
  const group = document.createElement("div");
  group.className = "viz-seg-opts";
  for (const it of items) {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: it.label });
    b.onclick = () => onClick(it);
    group.append(b);
  }
  root.append(group);
  return root;
}

/** Model reconstruction of one window. Click a dot to drop / restore that acquisition.
 *  `onToggle(i)` gets the series index of the clicked acquisition. */
export function reconChart(series, idx, dropped, start, rec, { band, theme, width, onToggle, harmonic = 0 }) {
  const obs = idx.map((i) => ({ i, date: toDate(series.day[i]), v: values(series.x, band, i), dropped: dropped.has(i) }));
  const line = rec ? Array.from({ length: 365 }, (_, k) => ({ date: toDate(start + k), v: values(rec.y, band, k) })) : [];
  const kept = obs.filter((o) => !o.dropped);
  const hfit = harmonic ? harmonicFit(kept.map((o) => series.day[o.i] - start), kept.map((o) => o.v), harmonic) : null;
  const hline = hfit ? Array.from({ length: 365 }, (_, k) => ({ date: toDate(start + k), v: hfit.predict(k) })) : [];
  const plot = Plot.plot({
    ...axisStyle(theme), width, height: 260,
    x: { type: "utc", label: null, domain: [toDate(start), toDate(start + 365)] },
    y: { label: band, nice: true },
    marks: [
      Plot.gridY({ stroke: theme.grid, strokeOpacity: 1 }),
      Plot.line(hline, { x: "date", y: "v", stroke: theme.text2, strokeWidth: 1.5, strokeDasharray: "5,4" }),
      Plot.line(line, { x: "date", y: "v", stroke: theme.series[0], strokeWidth: 2 }),
      Plot.dot(obs, {
        x: "date", y: "v", r: 4,
        fill: (d) => (d.dropped ? theme.surface : theme.text), stroke: (d) => (d.dropped ? theme.muted : theme.surface), strokeWidth: 1,
      }),
      Plot.tip(obs, Plot.pointer({ x: "date", y: "v", title: (d) => `${fmtDate(d.date)}  ${band} ${fmt(d.v)}\nclick to ${d.dropped ? "restore" : "drop"}` })),
    ],
  });
  plot.style.cursor = "pointer";
  plot.addEventListener("click", () => plot.value && onToggle(plot.value.i));
  return plot;
}

/** The 32-dim embedding as a strip of cells on a diverging scale. */
export function embeddingStrip(z, { theme, width, max = 1 }) {
  const div = ramp(theme.dark ? ["#d95926", "#55544f", "#3987e5"] : ["#eb6834", "#e9e8e3", "#2a78d6"]);
  const data = Array.from(z, (v, k) => ({ k, v }));
  return Plot.plot({
    width, height: 54, marginLeft: 48, marginTop: 4, marginBottom: 18,
    style: { color: theme.text2, background: "transparent", fontSize: "11px" },
    x: { type: "band", label: null, tickFormat: (k) => (k % 4 === 0 ? k : ""), padding: 0.08 },
    y: { axis: null },
    marks: [
      Plot.cell(data, { x: "k", fill: (d) => div((d.v / max + 1) / 2), rx: 2 }),
      Plot.tip(data, Plot.pointerX({ x: "k", title: (d) => `dim ${d.k}: ${fmt(d.v)}` })),
    ],
  });
}

/** Per band y-limits for the training animation, fixed across epochs (as plot.robust_ylims). */
function animLimits(anim) {
  if (anim.ylims) return anim.ylims;
  const D = anim.days, nb = anim.bands.length, E = anim.epochs.length;
  const q = (arr, p) => arr[Math.floor(p * (arr.length - 1))];
  anim.ylims = anim.bands.map((_, b) => {
    const o = anim.obs.x.filter((_, i) => anim.obs.valid[i]).map((r) => r[b] / 10000).sort((x, y) => x - y);
    const p = [];
    for (let e = 0; e < E; e += 5) for (let k = 0; k < D; k += 7) p.push(anim.pred[(e * D + k) * nb + b] / 10000);
    p.sort((x, y) => x - y);
    const lo = Math.min(q(o, 0.01), q(p, 0.01)), hi = Math.max(q(o, 0.99), q(p, 0.99));
    return [lo - 0.1 * (hi - lo), hi + 0.1 * (hi - lo)];
  });
  return anim.ylims;
}

/** One frame of the training animation: a grid of per-band plots, recent epochs fading in grey. */
export function trainFrame(anim, e, { theme, width, history = 6 }) {
  const D = anim.days, nb = anim.bands.length;
  const ylims = animLimits(anim);
  const date = (k) => toDate(anim.start + k);
  const cols = width < 560 ? 1 : 2;
  const w = Math.floor((width - (cols - 1) * 12) / cols);
  const grid = document.createElement("div");
  grid.style.cssText = `display:grid;grid-template-columns:repeat(${cols},1fr);gap:4px 12px`;
  anim.bands.forEach((band, b) => {
    const curve = (ei, step) => {
      const out = [];
      for (let k = 0; k < D; k += step) out.push({ k, v: anim.pred[(ei * D + k) * nb + b] / 10000, age: e - ei });
      return out;
    };
    const past = [];
    for (let h = Math.min(history, e); h >= 1; h--) past.push(...curve(e - h, 3));
    const obs = anim.obs.t.map((t, i) => ({ k: t, v: anim.obs.x[i][b] / 10000, valid: anim.obs.valid[i] })).filter((o) => o.valid);
    const last = Math.floor(b / cols) === Math.floor((nb - 1) / cols);
    grid.append(Plot.plot({
      width: w, height: last ? 110 : 90, marginLeft: 44, marginTop: 6, marginBottom: last ? 24 : 6, marginRight: 4,
      style: { color: theme.text2, background: "transparent", fontSize: "10px" },
      x: { type: "utc", label: null, ticks: last ? 4 : 0, domain: [date(0), date(D)] },
      y: { label: null, ticks: 2, domain: ylims[b], clamp: true },
      marks: [
        Plot.frame({ stroke: theme.grid }),
        Plot.text([band], { frameAnchor: "top-left", dx: 4, dy: 3, text: (d) => d, fill: theme.text2 }),
        Plot.line(past, { x: (d) => date(d.k), y: "v", z: "age", stroke: theme.muted, strokeOpacity: (d) => 0.6 * 0.75 ** (d.age - 1), strokeWidth: 1 }),
        Plot.dot(obs, { x: (d) => date(d.k), y: "v", r: 1.8, fill: theme.text }),
        Plot.line(curve(e, 1), { x: (d) => date(d.k), y: "v", stroke: theme.series[0], strokeWidth: 2 }),
      ],
    }));
  });
  return grid;
}

/** Play / pause + slider over `n` frames; an Observable view whose value is the frame index. */
export function scrubber(n, { label = (i) => i, delay = 60, initial = 0, autoplay = false } = {}) {
  const root = document.createElement("div");
  root.className = "viz-scrubber";
  root.innerHTML = `<button type="button">Play</button><input type="range" min="0" max="${n - 1}" step="1"><output></output>`;
  const [btn, range, out] = root.children;
  let timer = null;
  const set = (i) => {
    root.value = i;
    range.value = i;
    out.textContent = label(i);
    root.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const stop = () => { clearInterval(timer); timer = null; btn.textContent = "Play"; };
  const play = () => {
    if (+range.value >= n - 1) set(0);
    btn.textContent = "Pause";
    timer = setInterval(() => (+range.value >= n - 1 ? stop() : set(+range.value + 1)), delay);
  };
  btn.onclick = () => (timer ? stop() : play());
  range.oninput = (ev) => { ev.stopPropagation(); stop(); set(+range.value); };
  root.value = initial;
  range.value = initial;
  out.textContent = label(initial);
  if (autoplay) {
    // start when scrolled into view, once
    new IntersectionObserver(([en], obs) => { if (en.isIntersecting) { obs.disconnect(); play(); } }, { threshold: 0.5 }).observe(root);
  }
  return root;
}

/** Train / val loss per epoch (log scale), with an optional marker at `epoch`. */
export function lossChart(loss, { theme, width, epoch }) {
  const long = loss.flatMap((d) => [
    { epoch: d.epoch, v: d.train_loss, set: "train" },
    { epoch: d.epoch, v: d.val_loss, set: "val" },
  ]);
  const color = { train: theme.series[0], val: theme.series[1] };
  const last = ["train", "val"].map((s) => long.filter((d) => d.set === s).at(-1));
  return Plot.plot({
    ...axisStyle(theme), width, height: 240, marginRight: 40,
    x: { label: "epoch" }, y: { type: "log", label: "loss (MSE)", grid: false, tickFormat: (d) => d.toExponential(0) },
    marks: [
      Plot.gridY({ stroke: theme.grid, strokeOpacity: 1 }),
      epoch != null ? Plot.ruleX([epoch], { stroke: theme.text2, strokeDasharray: "3,3" }) : null,
      Plot.line(long, { x: "epoch", y: "v", z: "set", stroke: (d) => color[d.set], strokeWidth: 1.5 }),
      // val sits above train, so nudge the end labels apart
      Plot.text(last.filter((d) => d.set === "val"), { x: "epoch", y: "v", text: "set", dx: 6, dy: -6, textAnchor: "start", fill: theme.text }),
      Plot.text(last.filter((d) => d.set === "train"), { x: "epoch", y: "v", text: "set", dx: 6, dy: 6, textAnchor: "start", fill: theme.text }),
      Plot.tip(long, Plot.pointerX({ x: "epoch", y: "v", title: (d) => `epoch ${d.epoch}\n${d.set} ${d.v.toExponential(2)}` })),
    ],
  });
}

/** Model names of the Ethiopia results in their fixed color order. */
export const ethiopiaModels = (rows) => [...new Set(rows.map((r) => r.name))];

/** Model name -> color: series slots in order, baselines (not models) in neutral gray. */
const BASELINES = ["coordinates"];
export function ethiopiaColors(rows, theme) {
  const models = ethiopiaModels(rows).filter((n) => !BASELINES.includes(n));
  return Object.fromEntries(ethiopiaModels(rows).map((n) => [n, BASELINES.includes(n) ? theme.muted : theme.series[models.indexOf(n)]]));
}

const HEADS = { knn1: "k-NN, k=1", knn3: "k-NN, k=3", linear: "linear (ridge)" };

/** Slope chart: balanced accuracy at 10 vs 49 (all, balanced) labelled samples per class, one
 *  line per model, one panel per classifier (stacked on narrow screens). One-shot is left out:
 *  a single draw varies more than the models differ. "this model" is drawn thick and labelled,
 *  the coordinates baseline dashed. */
const SHOTS = { 10: "10 per class", 49: "49 (all, balanced)" };
export function ethiopiaChart(rows, { theme, width }) {
  rows = rows.filter((r) => r.samples_n in SHOTS);
  const color = ethiopiaColors(rows, theme);
  const narrow = width < 560;
  const facet = narrow ? "fy" : "fx";
  const heads = Object.keys(HEADS).filter((h) => rows.some((r) => r.head === h));
  const own = (d) => d.name === "this model";
  const others = rows.filter((d) => !own(d));
  const models = others.filter((d) => !BASELINES.includes(d.name));
  const base = others.filter((d) => BASELINES.includes(d.name));
  const mine = rows.filter(own);
  const pos = { [facet]: "head", x: "samples_n", y: "ba_mean" };
  return Plot.plot({
    width, height: narrow ? 3 * 220 : 320, marginLeft: 40, marginRight: narrow ? 70 : 76, marginTop: narrow ? 40 : 24, marginBottom: 40,
    style: { color: theme.text2, background: "transparent", fontSize: "11px" },
    [facet]: { domain: heads, tickFormat: (h) => HEADS[h], label: null, axis: narrow ? null : "top", padding: narrow ? 0.22 : 0.1 },
    x: { type: "point", domain: [10, 49], tickFormat: (n) => SHOTS[n], padding: 0.2, label: "labelled samples per class →", labelAnchor: "right" },
    y: { domain: [0.3, 0.55], ticks: 5, label: "↑ balanced accuracy", grid: true },
    marks: [
      narrow ? Plot.text(heads, { fy: (h) => h, frameAnchor: "top-left", dy: -14, text: (h) => HEADS[h], fill: theme.text, fontWeight: 600, fontSize: 11 }) : null,
      Plot.line(base, { ...pos, z: "name", stroke: (d) => color[d.name], strokeWidth: 1.5, strokeDasharray: "5,3" }),
      Plot.line(models, { ...pos, z: "name", stroke: (d) => color[d.name], strokeWidth: 1.5 }),
      Plot.line(mine, { ...pos, stroke: color["this model"], strokeWidth: 3 }),
      Plot.dot(others, { ...pos, fill: (d) => color[d.name], r: 3, stroke: theme.surface, strokeWidth: 1 }),
      Plot.dot(mine, { ...pos, fill: color["this model"], r: 4.5, stroke: theme.surface, strokeWidth: 1 }),
      Plot.text(mine, Plot.selectLast({ ...pos, z: "head", text: () => "this model", dx: 8, textAnchor: "start", fill: theme.text, fontWeight: 600, fontSize: 11 })),
      Plot.tip(rows, Plot.pointer({ ...pos, title: (d) => `${d.name} · ${HEADS[d.head]}
${d.samples_n} per class: balanced accuracy ${fmt(d.ba_mean)} ± ${fmt(d.ba_std)}` })),
    ],
  });
}

export function rmseTable(rows) {
  const el = document.createElement("table");
  el.className = "viz-table";
  const order = ["train", "val", "global"];
  el.innerHTML = `<thead><tr><th>set</th><th>points</th><th>mean RMSE</th><th>median RMSE</th></tr></thead><tbody>${rows
    .sort((a, b) => order.indexOf(a.split) - order.indexOf(b.split))
    .map((r) => `<tr><td>${r.split}</td><td>${r.points}</td><td>${fmt(r.mean, 4)}</td><td>${fmt(r.median, 4)}</td></tr>`)
    .join("")}</tbody>`;
  return el;
}
