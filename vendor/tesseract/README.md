# Tesseract.js (vendored)

Text recognition for payment screenshots runs in the browser with these files, served by Tip itself (no CDN).

| File | From npm package | Licence |
|---|---|---|
| tesseract.esm.min.js, worker.min.js | tesseract.js 7.0.0 (dist/) | Apache-2.0 (LICENSE-tesseract.js.md) |
| core/tesseract-core-{lstm,simd-lstm,relaxedsimd-lstm}.wasm.js | tesseract.js-core 7.0.0 | Apache-2.0 (LICENSE-tesseract.js-core) |
| lang/eng.traineddata.gz | @tesseract.js-data/eng 1.0.0 (4.0.0_best_int) | package: MIT; model from tesseract-ocr/tessdata, Apache-2.0 |

Each tarball was checked against the registry's sha512 integrity value when downloaded (2026-12-09):

```
c9bddf2e2f0a214ac7918f3f4a3caf45e09ce8674fe26662ae7787ac8927f7bb  eng-1.0.0.tgz (sha256)
9a93bf51c3387f945d10a24bf8b3a4bf2e45c7c7161b8242aafbaf9d3c4b606a  tesseract.js-7.0.0.tgz (sha256)
ba584355515eaff877552022853c0e71f2cb70466e759d1d6940484929718ee0  tesseract.js-core-7.0.0.tgz (sha256)
```

The browser loads one core file (about 3.9 MB, picked by CPU features) and the model (2.9 MB), only the first
time a screenshot is read, then keeps them in its normal cache. To update: download the new versions, verify
their integrity, replace these files, and run tools/ocr-test.html on sample screenshots.
