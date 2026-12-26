# First-party tensor operations

This module is the first CPU reference implementation of tensor operations owned by Project Freedom. It provides bounded Float32 tensor construction, dense matrix multiplication, elementwise operations, RMSNorm, stable vector softmax, SiLU, embedding lookup, rotary position embeddings, and grouped-query attention.

## Scope and limits

- The implementation is dependency-free JavaScript and runs locally in the JavaScript host.
- Tensor dimensions are limited to four axes and allocations to 64 million Float32 elements per tensor.
- The kernels are correctness-oriented reference code, not a high-performance inference engine.
- It does not yet load model files, decode quantized weights, execute a complete transformer layer, or provide a tokenizer.
- The attention primitive computes one query position against the supplied key/value sequence. The caller is responsible for passing only the valid causal prefix.
- No network, filesystem, subprocess, or hosted model access is performed.

These operations are a foundation for a later first-party transformer backend. They must pass numerical reference tests before being used for model generation. Optimized native or hardware kernels may be added as optional platform adapters without transferring inference policy or runtime ownership away from Project Freedom.
