# Gaussian splat compatibility fixtures

Existing data from [SharedTestModels](https://github.com/raymondyfei/SharedTestModels)
at commit `92aec9410cd3cbc661d4c4e3c5e8c78157357988`, published under CC0 1.0.
The repository README and licence were read before reuse. `LICENSE-CC0` is the
original licence. These are test fixtures, not Scenographist provider outputs.

| Local file | Original path | Bytes | SHA-256 | Points |
| --- | --- | ---: | --- | ---: |
| sample.spz | sample_gaussians_1.spz | 90 | 8896b9fa0071d26c2e2db585491cf5df64dbd737451fabaa894e8e0da459118d | 10 |

`sample.spz` is unchanged. Its gzip-decoded NGSP v2 header records ten points.
Chromium loads it through the real local streamed upload, R2, scan registration
and Studio Spark renderer, alongside an editable mesh. No generation service is
called. This tiny compatibility test is not a large-world or phone GPU benchmark.
