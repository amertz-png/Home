# Precision cutout

`worker.js` cuts a scanned car out of its photo on the device with MobileSAM, a small Segment Anything model, prompted with the car's bounding box.

| File | What | Licence | In git |
| --- | --- | --- | --- |
| `worker.js` | Runs the model in a Web Worker | this repo | yes |
| `ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs` | ONNX Runtime Web 1.31.1 | MIT | yes |
| `ort-wasm-simd-threaded.wasm` | ONNX Runtime Web binary, 15 MB | MIT | no |
| `mobile_sam.encoder.onnx` | MobileSAM image encoder, 28 MB | Apache-2.0 | no |
| `mobile_sam.decoder.onnx` | SAM mask decoder, 17 MB | Apache-2.0 | no |

Run `sh fetch-models.sh` to download the three large files. If they are missing the game falls back to its quick cutout.

Some hosts serve data files but not `.onnx`. For those, `node pack-models.mjs` writes the two models as base64 JSON parts into `packed/`, which `worker.js` reads when the `.onnx` files are absent.
