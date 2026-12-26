# First-party inference controller

The owned inference controller implements Project Freedom's autoregressive generation loop: prompt tokenization, bounded context, KV-cache handoff, greedy/top-k/top-p sampling, repetition penalty, stop tokens, cancellation, streaming callbacks, and model lifecycle.

It accepts only a Project Freedom-owned tokenizer and a backend explicitly declared local, Freedom-owned, and network-disabled. It does not call OpenAI-compatible APIs, hosted inference services, or another agent framework. It requires a local tensor backend to perform model operations.

**Important limitation:** this is the owned generation controller, not yet a complete inference engine. A Freedom-owned tensor implementation, model-format loader, tokenizer implementation, model weights, and hardware benchmarks are still required. Backend metadata is a trust contract, not an OS sandbox; a production backend must prove offline execution independently.
