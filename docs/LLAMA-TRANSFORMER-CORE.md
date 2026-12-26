# First-party Llama transformer core

This module executes one autoregressive token through a Llama-style decoder stack using Project Freedom's own tensor operations.

## Implemented path

- Token embedding lookup
- RMSNorm
- Query, key, and value projections
- Rotary position embeddings
- Grouped-query causal attention with an explicit per-layer KV cache
- Attention output projection and residual connection
- SwiGLU feed-forward projections and residual connection
- Final RMSNorm and vocabulary logits

## Weight contract

The caller supplies already-decoded Float32 tensors in conventional row-major model shapes. Embeddings are `[vocabulary, hidden]`; linear projections are `[output, input]`. GGUF stores its first dimension contiguously, so an adapter must reverse the GGUF dimension list when constructing these model-facing shapes without changing the underlying flat element order.

Required Llama tensor names follow the common GGUF mapping: `token_embd.weight`, `output_norm.weight`, `output.weight`, and per-layer `blk.N.*` attention and feed-forward weights.

## Scope and limits

- This is a Llama-style architecture implementation, not a universal transformer.
- It performs one token per call and returns an explicit KV cache for the next position.
- The caller must supply a compatible tokenizer, verified model config, and decoded weights.
- No model file I/O, tokenizer, hashing, network, subprocess, or hosted inference is performed here.
- It is a correctness-first CPU implementation and is not yet optimized for mobile or large models.
- It does not claim that a complete downloadable model is runnable until a full GGUF-to-model adapter and end-to-end generation tests pass.
