# iOS local-model memory budgets

Project Freedom derives conservative local-inference ceilings from the device's reported physical RAM:

- Model file: one quarter of physical RAM, clamped to 512 MiB–2 GiB.
- Decoded tensor elements: physical RAM divided by 512, clamped to 2–16 million Float32 elements.
- KV cache: physical RAM divided by 64, clamped to 64–256 MiB.

For a 6 GiB device this yields a 1.5 GiB model-file ceiling, approximately 48 MiB of decoded Float32 values, and a 96 MiB KV-cache ceiling. For an 8 GiB device the caps are 2 GiB, 64 MiB, and 128 MiB.

These are hard guardrails, not a promise that a model under the file-size limit will fit in the app's real memory allowance. Memory-mapped model pages, activations, tokenizer state, the operating system, and other applications also consume memory. Load and generation still fail closed when the engine's independent byte/element limits are exceeded. A future device-memory-pressure monitor may lower these ceilings further; it must never silently raise them above the static caps.

The recommendation is recalculated when the local-model session prepares, using the current device's reported physical RAM. It is not a measurement of currently free memory, and the app does not yet subscribe to dynamic memory-pressure notifications; the static ceilings therefore remain conservative upper bounds rather than adaptive guarantees.
