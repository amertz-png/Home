#!/bin/sh
# Fetches the large files the precision cutout needs. Run from anywhere: sh gander/seg/fetch-models.sh
# Without them the game still works and falls back to the quick cutout.
set -e
cd "$(dirname "$0")"
# MobileSAM (Apache-2.0), ONNX export hosted with X-AnyLabeling releases.
curl -fL -o mobile_sam.encoder.onnx https://github.com/CVHub520/X-AnyLabeling/releases/download/v0.2.0/mobile_sam.encoder.onnx
curl -fL -o mobile_sam.decoder.onnx https://github.com/CVHub520/X-AnyLabeling/releases/download/v0.2.0/sam_vit_h_4b8939.decoder.onnx
# ONNX Runtime Web 1.31.1 (MIT): the WebAssembly binary that matches ort.wasm.min.mjs in this folder.
curl -fL -o ort-wasm-simd-threaded.wasm https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.wasm
ls -l
