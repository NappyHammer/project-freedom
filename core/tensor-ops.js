const MAX_TENSOR_ELEMENTS = 64 * 1024 * 1024;

function product(shape) {
  if (!Array.isArray(shape) || shape.length < 1 || shape.length > 4 ||
      shape.some(size => !Number.isSafeInteger(size) || size < 1)) {
    throw new TypeError("Tensor shape must contain one to four positive integer dimensions.");
  }
  const count = shape.reduce((total, size) => total * size, 1);
  if (!Number.isSafeInteger(count) || count > MAX_TENSOR_ELEMENTS) {
    throw new RangeError("Tensor exceeds the configured element limit.");
  }
  return count;
}

function requireTensor(value, name) {
  if (!value || !(value.data instanceof Float32Array) ||
      !Array.isArray(value.shape) || product(value.shape) !== value.data.length) {
    throw new TypeError(`${name} must be a valid Float32 tensor.`);
  }
  return value;
}

function finite(value, name) {
  if (!Number.isFinite(value)) throw new TypeError(`${name} must be finite.`);
}

/** Creates a bounded, row-major Float32 tensor. */
export function createTensor(data, shape, { copy = true } = {}) {
  const count = product(shape);
  if (!(data instanceof Float32Array) && !Array.isArray(data)) {
    throw new TypeError("Tensor data must be a Float32Array or number array.");
  }
  if (data.length !== count) throw new RangeError("Tensor data length does not match its shape.");
  const values = copy ? Float32Array.from(data) : data;
  for (let index = 0; index < values.length; index += 1) {
    if (!Number.isFinite(values[index])) throw new TypeError("Tensor values must all be finite.");
  }
  return Object.freeze({ data: values, shape: Object.freeze([...shape]) });
}

/** Dense matrix multiplication: [m,k] x [k,n] -> [m,n]. */
export function matmul(left, right) {
  requireTensor(left, "left");
  requireTensor(right, "right");
  if (left.shape.length !== 2 || right.shape.length !== 2 ||
      left.shape[1] !== right.shape[0]) {
    throw new RangeError("Matrix dimensions are incompatible.");
  }
  const [m, k] = left.shape;
  const n = right.shape[1];
  const output = new Float32Array(m * n);
  for (let row = 0; row < m; row += 1) {
    for (let inner = 0; inner < k; inner += 1) {
      const scalar = left.data[row * k + inner];
      const rightOffset = inner * n;
      const outputOffset = row * n;
      for (let column = 0; column < n; column += 1) {
        output[outputOffset + column] += scalar * right.data[rightOffset + column];
      }
    }
  }
  return createTensor(output, [m, n], { copy: false });
}

/** Elementwise addition for tensors with identical shapes. */
export function add(left, right) {
  requireTensor(left, "left");
  requireTensor(right, "right");
  if (left.shape.length !== right.shape.length ||
      left.shape.some((size, index) => size !== right.shape[index])) {
    throw new RangeError("Tensor shapes must match for addition.");
  }
  const output = new Float32Array(left.data.length);
  for (let index = 0; index < output.length; index += 1) {
    output[index] = left.data[index] + right.data[index];
  }
  return createTensor(output, left.shape, { copy: false });
}

/** Root-mean-square normalization over the final tensor dimension. */
export function rmsNorm(input, weight, epsilon = 1e-5) {
  requireTensor(input, "input");
  requireTensor(weight, "weight");
  finite(epsilon, "epsilon");
  const width = input.shape[input.shape.length - 1];
  if (weight.data.length !== width || epsilon <= 0) {
    throw new RangeError("RMSNorm weight width or epsilon is invalid.");
  }
  const output = new Float32Array(input.data.length);
  for (let offset = 0; offset < input.data.length; offset += width) {
    let squareSum = 0;
    for (let index = 0; index < width; index += 1) {
      const value = input.data[offset + index];
      squareSum += value * value;
    }
    const scale = 1 / Math.sqrt(squareSum / width + epsilon);
    for (let index = 0; index < width; index += 1) {
      output[offset + index] = input.data[offset + index] * scale * weight.data[index];
    }
  }
  return createTensor(output, input.shape, { copy: false });
}

/** Numerically stable softmax over a one-dimensional tensor. */
export function softmax(input) {
  requireTensor(input, "input");
  if (input.shape.length !== 1) throw new RangeError("Softmax currently accepts a vector.");
  let maximum = -Infinity;
  for (const value of input.data) if (value > maximum) maximum = value;
  const output = new Float32Array(input.data.length);
  let total = 0;
  for (let index = 0; index < output.length; index += 1) {
    output[index] = Math.exp(input.data[index] - maximum);
    total += output[index];
  }
  if (!(total > 0) || !Number.isFinite(total)) throw new RangeError("Softmax normalization failed.");
  for (let index = 0; index < output.length; index += 1) output[index] /= total;
  return createTensor(output, input.shape, { copy: false });
}

/** SiLU activation. */
export function silu(input) {
  requireTensor(input, "input");
  const output = new Float32Array(input.data.length);
  for (let index = 0; index < output.length; index += 1) {
    const value = input.data[index];
    output[index] = value / (1 + Math.exp(-value));
  }
  return createTensor(output, input.shape, { copy: false });
}

/** Elementwise multiplication for identical tensor shapes. */
export function multiply(left, right) {
  requireTensor(left, "left");
  requireTensor(right, "right");
  if (left.shape.length !== right.shape.length ||
      left.shape.some((size, index) => size !== right.shape[index])) {
    throw new RangeError("Tensor shapes must match for multiplication.");
  }
  const output = new Float32Array(left.data.length);
  for (let index = 0; index < output.length; index += 1) {
    output[index] = left.data[index] * right.data[index];
  }
  return createTensor(output, left.shape, { copy: false });
}

/** Selects one vocabulary row from a [vocabulary, hidden] embedding table. */
export function embeddingLookup(table, tokenId) {
  requireTensor(table, "embedding table");
  if (table.shape.length !== 2 || !Number.isInteger(tokenId) ||
      tokenId < 0 || tokenId >= table.shape[0]) {
    throw new RangeError("Embedding token ID is outside the vocabulary.");
  }
  const width = table.shape[1];
  return createTensor(table.data.slice(tokenId * width, (tokenId + 1) * width), [width], { copy: false });
}

/** Applies Llama-style rotary position embedding to [heads, headDim] vectors. */
export function applyRotaryEmbedding(input, { position, heads, headDim, theta = 10000 } = {}) {
  requireTensor(input, "input");
  if (input.shape.length !== 2 || !Number.isInteger(position) || position < 0 ||
      !Number.isInteger(heads) || heads < 1 || !Number.isInteger(headDim) ||
      headDim < 2 || headDim % 2 !== 0 || input.shape[0] !== heads ||
      input.shape[1] !== headDim) {
    throw new RangeError("Rotary embedding dimensions or position are invalid.");
  }
  finite(theta, "theta");
  if (theta <= 0) throw new RangeError("Rotary theta must be positive.");
  const output = new Float32Array(input.data.length);
  for (let head = 0; head < heads; head += 1) {
    const base = head * headDim;
    for (let pair = 0; pair < headDim; pair += 2) {
      const frequency = 1 / Math.pow(theta, pair / headDim);
      const angle = position * frequency;
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const even = input.data[base + pair];
      const odd = input.data[base + pair + 1];
      output[base + pair] = even * cosine - odd * sine;
      output[base + pair + 1] = even * sine + odd * cosine;
    }
  }
  return createTensor(output, input.shape, { copy: false });
}

/**
 * Grouped-query causal attention for one query position.
 * Query: [queryHeads, headDim], keys/values: [sequence, kvHeads, headDim].
 */
export function groupedQueryAttention(query, keys, values, { queryHeads, kvHeads, headDim } = {}) {
  requireTensor(query, "query");
  requireTensor(keys, "keys");
  requireTensor(values, "values");
  if (!Number.isInteger(queryHeads) || !Number.isInteger(kvHeads) ||
      !Number.isInteger(headDim) || queryHeads < 1 || kvHeads < 1 ||
      queryHeads % kvHeads !== 0 || headDim < 1 ||
      query.shape.length !== 2 || query.shape[0] !== queryHeads || query.shape[1] !== headDim ||
      keys.shape.length !== 3 || values.shape.length !== 3 ||
      keys.shape[0] !== values.shape[0] || keys.shape[1] !== kvHeads ||
      values.shape[1] !== kvHeads || keys.shape[2] !== headDim ||
      values.shape[2] !== headDim || keys.shape[0] < 1) {
    throw new RangeError("Grouped-query attention tensor dimensions are incompatible.");
  }
  const sequence = keys.shape[0];
  const output = new Float32Array(queryHeads * headDim);
  const scale = 1 / Math.sqrt(headDim);
  const groupSize = queryHeads / kvHeads;
  const scores = new Float32Array(sequence);
  for (let head = 0; head < queryHeads; head += 1) {
    const kvHead = Math.floor(head / groupSize);
    let maximum = -Infinity;
    for (let step = 0; step < sequence; step += 1) {
      let dot = 0;
      const keyOffset = (step * kvHeads + kvHead) * headDim;
      const queryOffset = head * headDim;
      for (let dim = 0; dim < headDim; dim += 1) {
        dot += query.data[queryOffset + dim] * keys.data[keyOffset + dim];
      }
      scores[step] = dot * scale;
      if (scores[step] > maximum) maximum = scores[step];
    }
    let denominator = 0;
    for (let step = 0; step < sequence; step += 1) {
      scores[step] = Math.exp(scores[step] - maximum);
      denominator += scores[step];
    }
    if (!(denominator > 0) || !Number.isFinite(denominator)) {
      throw new RangeError("Attention normalization failed.");
    }
    const outputOffset = head * headDim;
    for (let step = 0; step < sequence; step += 1) {
      const probability = scores[step] / denominator;
      const valueOffset = (step * kvHeads + kvHead) * headDim;
      for (let dim = 0; dim < headDim; dim += 1) {
        output[outputOffset + dim] += probability * values.data[valueOffset + dim];
      }
    }
  }
  return createTensor(output, [queryHeads, headDim], { copy: false });
}
