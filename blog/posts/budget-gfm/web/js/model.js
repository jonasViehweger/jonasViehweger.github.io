// The autoencoder, run with onnxruntime (web in the post, node in the parity test).
import { BANDS, WINDOW_DAYS, encoderInputs, queryInputs } from "./core.js";

/** `ort` is the onnxruntime module, `base` the folder (URL or path) with the .onnx files. */
export async function createModel(ort, base) {
  const [enc, dec] = await Promise.all([
    ort.InferenceSession.create(`${base}encoder.onnx`),
    ort.InferenceSession.create(`${base}decoder.onnx`),
  ]);
  const nb = BANDS.length;

  async function embed(inp) {
    const { z } = await enc.run({
      x: new ort.Tensor("float32", inp.x, [1, inp.n, nb]),
      t: new ort.Tensor("int64", inp.t, [1, inp.n]),
      doy: new ort.Tensor("int64", inp.doy, [1, inp.n]),
      pad: new ort.Tensor("bool", inp.pad, [1, inp.n]),
    });
    return z.data;
  }

  /** Daily reconstruction of the window, as Float32Array[] per band. */
  async function decode(z, start, days = WINDOW_DAYS) {
    const q = queryInputs(start, days);
    const { y } = await dec.run({
      z: new ort.Tensor("float32", z, [1, z.length]),
      t: new ort.Tensor("int64", q.t, [1, days]),
      doy: new ort.Tensor("int64", q.doy, [1, days]),
    });
    return BANDS.map((_, b) => Float32Array.from({ length: days }, (_, k) => y.data[k * nb + b]));
  }

  /** Embedding and reconstruction of the window [start, start + 365) from the acquisitions `idx`. */
  async function reconstruct(series, idx, start) {
    if (!idx.length) return null;
    const z = await embed(encoderInputs(series, idx, start));
    return { z, y: await decode(z, start) };
  }

  return { embed, decode, reconstruct };
}

/** The model in the browser, created on first call and shared afterwards. */
let modelP;
export function getModel(base = new URL("../model/", import.meta.url).href) {
  modelP ??= loadOrtWeb().then((ort) => createModel(ort, base));
  return modelP;
}

/** onnxruntime-web from the CDN, loaded on first use. */
let ortWeb;
export async function loadOrtWeb() {
  if (!ortWeb) {
    const v = "1.22.0";
    ortWeb = await import(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${v}/dist/ort.wasm.min.mjs`);
    ortWeb.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${v}/dist/`;
    ortWeb.env.wasm.numThreads = 1; // threads need cross-origin isolation, which GitHub Pages can't set
  }
  return ortWeb;
}
