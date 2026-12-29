// Charts of the ethiopia-crops post. Theme, map and controls come from the budget-gfm post
// (../budget-gfm/web/js/ui.js, styled by ../budget-gfm/web/viz.css), so both posts share one
// palette in light and dark mode.
import * as Plot from "https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.17/+esm";
import { pointMap } from "../budget-gfm/web/js/ui.js";

export { observeTheme, legend, segmented } from "../budget-gfm/web/js/ui.js";

// one hue per source / split / crop, the same in every chart
const SOURCE = { AlphaEarth: 2, OlmoEarth: 4, ours: 0 };
export const SPLITS = ["train", "test"];
export const CROPS = ["wheat", "teff", "barley", "maize"];
export const splitColor = (theme) => ({ train: theme.series[2], test: theme.series[1] });
export const cropColor = (theme) => ({ wheat: theme.series[1], teff: theme.series[0], barley: theme.series[4], maize: theme.series[3] });

const d3timeFormat = (d) => d.toISOString().slice(0, 10);
const d3range = (a, b, step) => Array.from({ length: Math.ceil((b - a) / step) }, (_, i) => a + i * step);
const d3sum = (v) => v.reduce((a, b) => a + b, 0);
const d3extent = (v) => [Math.min(...v), Math.max(...v)];
const base = (theme) => ({ color: theme.text2, background: "transparent", fontSize: "12px" });

export const HEADS = { linear: "linear (ridge, λ=0)", knn3: "k-NN, k=3" };
// the controls without imagery: coordinates, support period end (survey date) and both
export const sourceColor = (theme) => ({
  ...Object.fromEntries(Object.entries(SOURCE).map(([s, i]) => [s, theme.series[i]])),
  ctrl_xy: theme.series[1], ctrl_end: theme.series[3], ctrl_xy_end: theme.text2,
});

/** Columns of balanced accuracy, one per row of `keys` (in that order) and head, with ± 1 std
 *  whiskers where the source gives one, the value above each column and chance (1 / 4 classes)
 *  as a dashed rule. With one head the columns are labelled on the x axis; with several, there
 *  is one panel per head and the columns are told apart by color (add a legend). A row with a
 *  note (a stand-in head) gets an asterisk on its value. */
export function accuracyColumns(rows, keys, { theme, width, heads = ["linear"] }) {
  const data = heads.flatMap((h) => keys.map((k) => rows.find((r) => r.key === k && r.head === h)));
  const colors = sourceColor(theme);
  const color = (d) => colors[d.source];
  const top = (d) => d.ba_mean + (d.ba_std ?? 0);
  const withStd = data.filter((d) => d.ba_std != null);
  const faceted = heads.length > 1;
  const narrow = width < 480;
  const pos = { x: "label", ...(faceted ? { fx: "head" } : {}) };
  return Plot.plot({
    width: Math.min(width, faceted ? 640 : 140 + 150 * keys.length), height: 300,
    marginLeft: 44, marginRight: 8, marginTop: 30, marginBottom: faceted ? 30 : narrow ? 52 : 40,
    style: base(theme),
    ...(faceted ? { fx: { domain: heads, tickFormat: (h) => HEADS[h], label: null, padding: 0.12, tickSize: 0 } } : {}),
    x: { domain: keys.map((k) => rows.find((r) => r.key === k).label), label: null, padding: faceted ? 0.15 : 0.35, axis: null },
    y: { domain: [0, 0.8], ticks: 4, grid: true, label: "↑ balanced accuracy" },
    marks: [
      Plot.barY(data, { ...pos, y: "ba_mean", fill: color }),
      Plot.ruleY([0.25], { stroke: theme.muted, strokeDasharray: "4,3" }),
      Plot.ruleX(withStd, { ...pos, y1: (d) => d.ba_mean - d.ba_std, y2: top, stroke: theme.text, strokeWidth: 1.25 }),
      Plot.tickY(withStd, { ...pos, y: (d) => d.ba_mean - d.ba_std, stroke: theme.text, strokeWidth: 1.25, inset: faceted ? 10 : 14 }),
      Plot.tickY(withStd, { ...pos, y: top, stroke: theme.text, strokeWidth: 1.25, inset: faceted ? 10 : 14 }),
      Plot.text(data, { ...pos, y: top, text: (d) => d.ba_mean.toFixed(2) + (d.note ? "*" : ""), dy: -9, fill: theme.text, fontWeight: 600 }),
      faceted ? null : Plot.axisX({ lineWidth: narrow ? 8 : 14, tickSize: 0, fill: theme.text2 }),
      Plot.ruleY([0], { stroke: theme.text2 }),
      Plot.tip(data, Plot.pointerX({ ...pos, y: "ba_mean",
        title: (d) => `${d.label} · ${d.note ?? HEADS[d.head]}\nbalanced accuracy ${d.ba_mean.toFixed(3)}${d.ba_std != null ? ` ± ${d.ba_std.toFixed(3)}` : ""}` })),
    ],
  });
}

/** Columns of the difference in balanced accuracy to a reference row (`ref`, AlphaEarth's own
 *  number), in percentage points, one panel per head. The reference is the zero line; its
 *  ± 1 std is a shaded band, the other rows' ± 1 std are whiskers. */
export function deviationColumns(rows, ref, keys, { theme, width, heads = ["linear", "knn3"], abs = false }) {
  const get = (k, h) => rows.find((r) => r.key === k && r.head === h);
  const refs = heads.map((h) => ({ head: h, ...get(ref, h) }));
  const data = heads.flatMap((h) => keys.map((k) => {
    const d = get(k, h), r = get(ref, h);
    const diff = 100 * (d.ba_mean - r.ba_mean);
    return { ...d, ref: r.ba_mean, diff, dev: abs ? Math.abs(diff) : diff, sd: d.ba_std != null ? 100 * d.ba_std : null };
  }));
  const colors = sourceColor(theme);
  const withStd = data.filter((d) => d.sd != null);
  const lo = abs ? 4 : Math.min(-10, ...data.map((d) => d.dev - (d.sd ?? 0)));
  const hi = Math.max(10, ...data.map((d) => d.dev + (d.sd ?? 0)));
  const end = (d) => d.dev + Math.sign(d.dev) * (d.sd ?? 0);
  const sign = (v) => (v > 0 ? "+" : v < 0 ? "−" : "±") + Math.abs(v).toFixed(1);
  const fmt = (v) => (abs ? v.toFixed(1) : sign(v));
  const pos = { x: "label", fx: "head" };
  return Plot.plot({
    width: Math.min(width, 560), height: 330,
    marginLeft: 44, marginRight: 8, marginTop: 30, marginBottom: 42,
    style: base(theme),
    fx: { domain: heads, label: null, padding: 0.12, tickSize: 0,
          tickFormat: (h) => `${HEADS[h]}\nAlphaEarth: ${refs.find((r) => r.head === h).ba_mean.toFixed(2)}` },
    x: { domain: keys.map((k) => rows.find((r) => r.key === k).label), label: null, padding: 0.3, axis: null },
    y: { domain: [lo - 4, hi + 4], ticks: 6, grid: true, nice: true, tickFormat: (v) => (v > 0 && !abs ? "+" : v < 0 ? "−" : "") + Math.abs(v),
         label: `↑ ${abs ? "absolute " : ""}difference to AlphaEarth's own result (pp)` },
    marks: [
      Plot.rectY(refs, { fx: "head", y1: (d) => (abs ? 0 : -100 * d.ba_std), y2: (d) => 100 * d.ba_std, fill: colors[refs[0].source], fillOpacity: 0.18 }),
      Plot.barY(data, { ...pos, y: "dev", fill: (d) => colors[d.source] }),
      Plot.ruleY([0], { stroke: colors[refs[0].source], strokeWidth: 2 }),
      Plot.ruleX(withStd, { ...pos, y1: (d) => (abs ? Math.max(0, d.dev - d.sd) : d.dev - d.sd), y2: (d) => d.dev + d.sd, stroke: theme.text, strokeWidth: 1.25 }),
      Plot.tickY(withStd.filter((d) => !abs || d.dev - d.sd > 0), { ...pos, y: (d) => d.dev - d.sd, stroke: theme.text, strokeWidth: 1.25, inset: 14 }),
      Plot.tickY(withStd, { ...pos, y: (d) => d.dev + d.sd, stroke: theme.text, strokeWidth: 1.25, inset: 14 }),
      ...[[(d) => d.dev >= 0, -9], [(d) => d.dev < 0, 9]].map(([f, dy]) =>
        Plot.text(data.filter(f), { ...pos, y: end, text: (d) => fmt(d.dev) + (d.note ? "*" : ""), dy, fill: theme.text, fontWeight: 600 })),
      Plot.tip(data, Plot.pointerX({ ...pos, y: "dev",
        title: (d) => `${d.label} · ${d.note ?? HEADS[d.head]}\nbalanced accuracy ${d.ba_mean.toFixed(3)}${d.ba_std != null ? ` ± ${d.ba_std.toFixed(3)}` : ""}\n${sign(d.diff)} pp vs. AlphaEarth's ${d.ref.toFixed(3)}` })),
    ],
  });
}

/** Stacked columns: points per crop (largest first), train at the bottom and test on top. The
 *  total is printed above each column, segment counts inside where the segment is tall enough
 *  (all counts are in the tooltip). */
export function classColumns(points, { theme, width }) {
  const counts = CROPS.flatMap((crop) => SPLITS.map((split) => ({
    crop, split, n: points.filter((p) => p.crop === crop && p.split === split).length,
  })));
  const totals = CROPS.map((crop) => ({ crop, n: d3sum(counts.filter((d) => d.crop === crop).map((d) => d.n)) }));
  const yMax = Math.max(...totals.map((d) => d.n));
  const color = splitColor(theme);
  const height = 280, marginTop = 30, marginBottom = 32;
  const minN = (18 / (height - marginTop - marginBottom)) * yMax;  // segment tall enough for a label
  const stack = { x: "crop", y: "n", fill: (d) => color[d.split], order: SPLITS };
  return Plot.plot({
    width: Math.min(width, 480), height, marginLeft: 48, marginRight: 8, marginTop, marginBottom,
    style: base(theme),
    x: { domain: CROPS, label: null, padding: 0.3, tickSize: 0 },
    y: { grid: true, label: "↑ points", nice: true },
    marks: [
      Plot.barY(counts, { ...stack, stroke: theme.surface, strokeWidth: 1 }),
      Plot.text(counts, Plot.stackY({ ...stack, z: "split", text: (d) => (d.n >= minN ? d.n : ""), fill: "white", fontWeight: 600, fontSize: 11 })),
      Plot.text(totals, { x: "crop", y: "n", text: (d) => d.n.toLocaleString("en-US"), dy: -8, fill: theme.text, fontWeight: 600, fontSize: 11 }),
      Plot.ruleY([0], { stroke: theme.text2 }),
      Plot.tip(counts, Plot.pointer(Plot.stackY({ ...stack, title: (d) => `${d.crop}, ${d.split}: ${d.n} points` }))),
    ],
  });
}

/** Map of all points, colored by split or by crop (test points hollow in crop mode). Train
 *  points are drawn last, so the far more numerous test points do not hide them. */
export function splitMap(points, { by = "split" } = {}) {
  const [lat0, lat1] = d3extent(points.map((p) => p.lat));
  const [lon0, lon1] = d3extent(points.map((p) => p.lon));
  points = [...points].sort((a, b) => SPLITS.indexOf(b.split) - SPLITS.indexOf(a.split));
  return pointMap(points, {
    style: (p, t) => by === "split"
      ? { fill: splitColor(t)[p.split] }
      : { fill: cropColor(t)[p.crop], hollow: p.split === "test" },
    tip: (p) => `<strong>${p.crop}</strong> · ${p.split}`,
    center: [(lat0 + lat1) / 2, (lon0 + lon1) / 2], zoom: 6,
  });
}

// Main (Meher) season of the labels and the one before it, as given by the EthCT2020 dataset
// description (June to February)
const SEASONS = [
  { label: "Meher 2019/20", start: new Date("2019-06-01"), end: new Date("2020-03-01"), labelled: false },
  { label: "Meher 2020/21 (labelled)", start: new Date("2020-06-01"), end: new Date("2021-03-01"), labelled: true },
];
const CAL_YEAR = [new Date("2020-01-01"), new Date("2021-01-01")];

const DAY = 864e5;
const fmtShort = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fmtMonth = (d) => d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
// group key of a survey (end) date: the Monday of its week, the first of its month, or itself
const GROUP = {
  day: (d) => d,
  week: (d) => new Date(+d - ((d.getUTCDay() + 6) % 7) * DAY),
  month: (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)),
};
const ROW_H = { day: 6, week: 14, month: 26 };

/** Support periods grouped by the week or month of their end (survey) date: each row spans the
 *  earliest start to the latest end of its periods, with the range of survey dates in it
 *  (firstEnd to end) and the summed train / test counts. by = "day" keeps every unique period. */
export function groupSupport(periods, by = "day") {
  const groups = new Map();
  for (const p of periods) {
    const k = +GROUP[by](p.end);
    const g = groups.get(k) ?? { key: new Date(k), start: p.start, end: p.end, firstEnd: p.end, train: 0, test: 0, periods: 0 };
    if (p.start < g.start) g.start = p.start;
    if (p.end > g.end) g.end = p.end;
    if (p.end < g.firstEnd) g.firstEnd = p.end;
    g.train += p.train; g.test += p.test; g.periods += 1;
    groups.set(k, g);
  }
  return [...groups.values()].sort((a, b) => a.key - b.key).map((g, i) => ({
    ...g, i, n: g.train + g.test,
    label: by === "month" ? fmtMonth(g.key) : by === "week" ? `wk of ${fmtShort(g.key)}` : fmtShort(g.key),
  }));
}

/** Gantt chart of the support periods, one row per unique period or per week / month of the
 *  survey date (`by`), rows in time order, over the two Meher seasons, with the calendar year of
 *  the annual embeddings as dashed rules. Each row is a thin line from its earliest start to its
 *  latest end, the survey dates in it drawn thick at the end. Next to it the number of points
 *  per row, stacked train / test. */
export function supportChart(periods, { theme, width, by = "day" }) {
  const rows = groupSupport(periods, by);
  const labelled = by !== "day";
  const countW = Math.min(150, Math.max(100, width * 0.2));
  const ganttW = width - countW - 8;
  const rowH = ROW_H[by];
  const marginTop = 44, marginBottom = 36, height = marginTop + marginBottom + rows.length * rowH;
  const y = { domain: rows.map((d) => d.i), axis: null, padding: 0.25 };
  const fmt = d3timeFormat;
  const tip = (d) => (d.periods > 1
    ? `${d.label}: ${d.periods} support periods, surveyed ${fmt(d.firstEnd)} – ${fmt(d.end)}\nspanning ${fmt(d.start)} – ${fmt(d.end)}`
    : `support period ${fmt(d.start)} – ${fmt(d.end)}`) + `\n${d.n} points (${d.train} train, ${d.test} test)`;
  const gantt = Plot.plot({
    width: ganttW, height, marginLeft: labelled ? (by === "week" ? 82 : 62) : 8, marginRight: 8, marginTop, marginBottom,
    style: base(theme),
    x: { type: "utc", domain: [new Date("2019-06-01"), new Date("2021-03-01")], label: null, ticks: "3 months", tickFormat: "%b %Y", grid: false },
    y,
    marks: [
      Plot.rectX(SEASONS, { x1: "start", x2: "end", fill: (d) => (d.labelled ? theme.series[0] : theme.neutral), fillOpacity: (d) => (d.labelled ? 0.16 : 0.35) }),
      Plot.text(SEASONS, { x: (d) => new Date((+d.start + +d.end) / 2), frameAnchor: "top", dy: -30, text: "label", fill: (d) => (d.labelled ? theme.series[0] : theme.text2), fontWeight: 600 }),
      Plot.ruleX(CAL_YEAR, { stroke: theme.text, strokeDasharray: "4,3", strokeOpacity: 0.7 }),
      Plot.text(["calendar year 2020"], { x: () => new Date("2020-07-02"), frameAnchor: "top", dy: -12, text: (d) => `← ${d} →`, fill: theme.text, fontSize: 11 }),
      Plot.ruleY(rows, { x1: "start", x2: "end", y: "i", stroke: theme.text2, strokeWidth: Math.max(2.5, rowH * 0.3), strokeOpacity: 0.75 }),
      Plot.barX(rows, { x1: "firstEnd", x2: (d) => new Date(+d.end + DAY), y: "i", fill: theme.text, insetTop: rowH * 0.1, insetBottom: rowH * 0.1 }),
      Plot.dot(rows, { x: "end", y: "i", r: Math.min(3, rowH * 0.3), fill: theme.text }),
      labelled ? Plot.axisY({ tickSize: 0, tickFormat: (i) => rows[i].label, fill: theme.text2, label: null }) : null,
      Plot.axisX({ tickSize: 4, fill: theme.text2 }),
      Plot.tip(rows, Plot.pointerY({ x: "end", y: "i", title: tip })),
    ],
  });
  const split = SPLITS.flatMap((s) => rows.map((d) => ({ ...d, split: s, count: d[s] })));
  const color = splitColor(theme);
  const counts = Plot.plot({
    width: countW, height, marginLeft: 4, marginRight: 36, marginTop, marginBottom,
    style: base(theme),
    x: { label: "points →", labelAnchor: "right", ticks: 2, grid: true, tickSize: 4 },
    y,
    marks: [
      Plot.barX(split, { x: "count", y: "i", fill: (d) => color[d.split], order: SPLITS }),
      Plot.text(rows.filter((d) => d.n >= 100), { x: "n", y: "i", text: "n", dx: 4, textAnchor: "start", fill: theme.text, fontSize: 10, fontWeight: 600 }),
      Plot.text([by === "day" ? "points per period" : `points per ${by}`], { frameAnchor: "top-left", dy: -30, text: (d) => d, fill: theme.text2, fontWeight: 600 }),
      Plot.ruleX([0], { stroke: theme.text2 }),
      Plot.tip(rows, Plot.pointerY({ x: "n", y: "i", title: tip })),
    ],
  });
  const root = document.createElement("div");
  root.style.cssText = "display:flex;gap:8px;align-items:flex-start";
  root.append(gantt, counts);
  return root;
}

/** Gaussian kernel density of `dates` (ms) on `grid`, bandwidth `bw` days, integrating to 1
 *  over days. */
function kde(dates, grid, bw) {
  const h = bw * DAY, c = 1 / (dates.length * bw * Math.sqrt(2 * Math.PI));
  return grid.map((x) => c * dates.reduce((s, d) => s + Math.exp(-0.5 * ((x - d) / h) ** 2), 0));
}

/** One panel per crop: density of the support period end (= survey) dates, train and test overlaid (each
 *  normalised to its own count, so the shapes compare), with each point as a tick underneath. */
export function supportEndDensity(points, { theme, width, bw = 7 }) {
  const color = splitColor(theme);
  const x0 = Date.UTC(2020, 7, 1), x1 = Date.UTC(2021, 1, 15);
  const grid = d3range(x0, x1, DAY);
  const curves = CROPS.flatMap((crop) => SPLITS.flatMap((split) => {
    const ds = points.filter((p) => p.crop === crop && p.split === split).map((p) => +p.support_end);
    return ds.length ? kde(ds, grid, bw).map((y, i) => ({ crop, split, n: ds.length, x: new Date(grid[i]), y })) : [];
  }));
  const yMax = Math.max(...curves.map((d) => d.y));
  const count = (crop, split) => points.filter((p) => p.crop === crop && p.split === split).length;
  const panelH = 110;
  return Plot.plot({
    width, height: 40 + CROPS.length * panelH, marginLeft: 20, marginRight: 12, marginTop: 8, marginBottom: 32,
    style: base(theme),
    fy: { domain: CROPS, axis: null, padding: 0.2 },
    x: { type: "utc", domain: [new Date(x0), new Date(x1)], label: null, ticks: "1 month", tickFormat: (d) => d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }) + (d.getUTCMonth() === 0 || +d === x0 ? ` ${d.getUTCFullYear()}` : "") },
    y: { domain: [-0.21 * yMax, yMax * 1.3], axis: null },
    marks: [
      Plot.areaY(curves, { x: "x", y1: 0, y2: "y", fy: "crop", z: "split", fill: (d) => color[d.split], fillOpacity: 0.25 }),
      Plot.lineY(curves, { x: "x", y: "y", fy: "crop", z: "split", stroke: (d) => color[d.split], strokeWidth: 1.75 }),
      Plot.ruleX(points, { x: "support_end", fy: "crop", y1: (d) => (d.split === "train" ? -0.2 : -0.1) * yMax, y2: (d) => (d.split === "train" ? -0.12 : -0.02) * yMax, stroke: (d) => color[d.split], strokeOpacity: 0.4 }),
      Plot.ruleY([0], { stroke: theme.text2, strokeWidth: 0.75 }),
      Plot.text(CROPS, { fy: (d) => d, frameAnchor: "top-left", dx: 4, dy: 2, text: (c) => `${c}  ·  ${count(c, "train")} train, ${count(c, "test")} test`, fill: theme.text, fontWeight: 600 }),
      Plot.axisX({ tickSize: 4, fill: theme.text2 }),
    ],
  });
}
