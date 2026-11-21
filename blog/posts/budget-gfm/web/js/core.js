// Data handling shared by the post and the parity test (no DOM, no imports).
// Mirrors budgetgfm.data / scripts/export_web.py; keep the two in sync.

export const BANDS = ["B02", "B03", "B04", "B05", "B06", "B07", "B08", "B8A", "B11", "B12"];
export const WINDOW_DAYS = 365;
const DAY_MS = 864e5;

/** Byte length of a series record with n acquisitions (see export_web.series_bytes) */
export const seriesBytes = (n) => 8 + 2 * n * (1 + BANDS.length);

/** Series record (see export_web.series_bytes) -> {day: Int32Array (days since 1970), x: Float32Array[] per band (reflectance)} */
export function parseSeries(buf) {
  const dv = new DataView(buf);
  const t0 = dv.getInt32(0, true);
  const n = dv.getInt32(4, true);
  const day = new Int32Array(n);
  let d = t0;
  for (let i = 0; i < n; i++) {
    d += dv.getInt16(8 + 2 * i, true);
    day[i] = d;
  }
  const off = 8 + 2 * n;
  const x = BANDS.map((_, b) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = dv.getInt16(off + 2 * (b * n + i), true) / 10000;
    return a;
  });
  return { day, x, n };
}

export const toDate = (day) => new Date(day * DAY_MS);
export const fromDate = (date) => Math.floor(date.getTime() / DAY_MS);

/** 1-based day of year, as budgetgfm.data._doy */
export function doy(day) {
  const y = new Date(day * DAY_MS).getUTCFullYear();
  return day - Date.UTC(y, 0, 1) / DAY_MS + 1;
}

/** Value of `band` (e.g. "B08") at acquisition / day `i`; x is one array per band. */
export const values = (x, band, i) => x[BANDS.indexOf(band)][i];

/** Indices of the acquisitions in [start, start + days). */
export function windowIdx(series, start, days = WINDOW_DAYS) {
  const out = [];
  for (let i = 0; i < series.n; i++) if (series.day[i] >= start && series.day[i] < start + days) out.push(i);
  return out;
}

/** Encoder inputs for the acquisitions `idx` of a window starting at `start`.
 *  All exported acquisitions are clear-sky, so nothing is padded. */
export function encoderInputs(series, idx, start) {
  const n = idx.length;
  const x = new Float32Array(n * BANDS.length);
  const t = new BigInt64Array(n);
  const d = new BigInt64Array(n);
  idx.forEach((i, k) => {
    for (let b = 0; b < BANDS.length; b++) x[k * BANDS.length + b] = series.x[b][i];
    t[k] = BigInt(series.day[i] - start);
    d[k] = BigInt(doy(series.day[i]));
  });
  return { n, x, t, doy: d, pad: new Uint8Array(n) };
}

/** Decoder query for every day of the window. */
export function queryInputs(start, days = WINDOW_DAYS) {
  const t = new BigInt64Array(days);
  const d = new BigInt64Array(days);
  for (let k = 0; k < days; k++) {
    t[k] = BigInt(k);
    d[k] = BigInt(doy(start + k));
  }
  return { n: days, t, doy: d };
}

/** Least-squares harmonic regression y ~ c0 + sum_k a_k cos(2πkt/P) + b_k sin(2πkt/P). */
export function harmonicFit(t, y, K, period = 365.25) {
  const p = 1 + 2 * K;
  if (t.length < p) return null;
  const row = (ti) => {
    const r = [1];
    for (let k = 1; k <= K; k++) {
      const w = (2 * Math.PI * k * ti) / period;
      r.push(Math.cos(w), Math.sin(w));
    }
    return r;
  };
  // normal equations A c = r, with a tiny ridge for stability
  const A = Array.from({ length: p }, () => new Float64Array(p));
  const rhs = new Float64Array(p);
  t.forEach((ti, i) => {
    const r = row(ti);
    for (let a = 0; a < p; a++) {
      rhs[a] += r[a] * y[i];
      for (let b = 0; b < p; b++) A[a][b] += r[a] * r[b];
    }
  });
  for (let a = 0; a < p; a++) A[a][a] += 1e-9;
  const c = solve(A, rhs);
  if (!c) return null;
  const predict = (ti) => row(ti).reduce((s, v, j) => s + v * c[j], 0);
  const component = (k, ti) => {
    const w = (2 * Math.PI * k * ti) / period;
    return c[2 * k - 1] * Math.cos(w) + c[2 * k] * Math.sin(w);
  };
  const resid = t.map((ti, i) => y[i] - predict(ti));
  const rmse = Math.sqrt(resid.reduce((s, r) => s + r * r, 0) / t.length);
  return { coef: Array.from(c), predict, component, rmse, K };
}

function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
