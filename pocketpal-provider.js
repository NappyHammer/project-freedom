const MAX_BASE_URL_LENGTH = 2048;
const REQUEST_TIMEOUT_MS = 180_000;

export function normalizePocketPalBaseUrl(value) {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_BASE_URL_LENGTH) {
    throw new Error("Enter the PocketPal server URL shown in PocketPal.");
  }
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error("PocketPal URL must be a valid absolute URL."); }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("PocketPal URL cannot contain credentials, query parameters, or a fragment.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Use HTTPS, or HTTP only for a same-device loopback address (localhost/127.0.0.1).");
  }
  return url.origin + url.pathname.replace(/\/$/, "");
}

function headers(apiKey) {
  const result = { Accept: "application/json" };
  if (apiKey) result.Authorization = "Bearer " + apiKey;
  return result;
}

async function requestJson(url, options, fetchImpl, timeoutMs = REQUEST_TIMEOUT_MS) {
  let response, data;
  const { signal: externalSignal, ...fetchOptions } = options;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const abortFromCaller = () => controller?.abort();
  if (externalSignal?.aborted) abortFromCaller();
  else externalSignal?.addEventListener("abort", abortFromCaller, { once: true });
  const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    response = await fetchImpl(url, {
      ...fetchOptions,
      ...(controller ? { signal: controller.signal } : externalSignal ? { signal: externalSignal } : {}),
      cache: "no-store",
      credentials: "omit",
      redirect: "error"
    });
    try { data = await response.json(); }
    catch {
      if (externalSignal?.aborted) throw Object.assign(new Error("PocketPal request was cancelled."), { name: "AbortError" });
      if (controller?.signal.aborted) {
        throw new Error("PocketPal took too long to respond. Check that its model is loaded and retry with a shorter prompt.");
      }
      throw new Error("PocketPal returned an invalid response.");
    }
  } catch (error) {
    if (error?.name === "AbortError" && externalSignal?.aborted) throw error;
    if (error?.message?.startsWith("PocketPal took too long") || error?.message === "PocketPal returned an invalid response.") throw error;
    if (controller?.signal.aborted) {
      throw new Error("PocketPal took too long to respond. Check that its model is loaded and retry with a shorter prompt.");
    }
    throw new Error("Could not reach PocketPal. Check that its Local API server is running, the URL is correct, and Allow web apps is enabled.");
  } finally {
    if (timeout !== null) clearTimeout(timeout);
    externalSignal?.removeEventListener("abort", abortFromCaller);
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error("PocketPal rejected the API key. Check the key in both apps.");
    if (response.status === 403) throw new Error("PocketPal refused browser access. Enable Allow web apps in its Local API server settings.");
    throw new Error(data?.error?.message || data?.error || "PocketPal request failed (" + response.status + ").");
  }
  return data;
}

export async function fetchPocketPalModels(baseUrl, apiKey = "", fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS, signal) {
  const base = normalizePocketPalBaseUrl(baseUrl);
  const data = await requestJson(base + "/v1/models", { method: "GET", headers: headers(apiKey), signal }, fetchImpl, timeoutMs);
  if (!Array.isArray(data?.data) || !data.data.length || typeof data.data[0]?.id !== "string") {
    throw new Error("PocketPal is reachable, but no model is currently loaded. Load a model in PocketPal first.");
  }
  return { models: data.data };
}

function isValidPocketPalContent(content) {
  if (typeof content === "string") return content.length > 0 && content.length <= 12_000;
  if (!Array.isArray(content) || !content.length || content.length > 9) return false;
  let imageCount = 0;
  let totalSize = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") return false;
    if (part.type === "text" && typeof part.text === "string" && part.text.length <= 12_000) {
      totalSize += part.text.length;
      continue;
    }
    const url = part.type === "image_url" ? part.image_url?.url : "";
    if (typeof url !== "string" || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) || url.length > 2_100_000) {
      return false;
    }
    imageCount += 1;
    totalSize += url.length;
  }
  return imageCount > 0 && imageCount <= 4 && totalSize <= 9_000_000;
}

export async function createPocketPalChatCompletion(baseUrl, apiKey, messages, options = {}, fetchImpl = fetch, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 40 || messages.some(message =>
    !message || !["system", "user", "assistant"].includes(message.role) || !isValidPocketPalContent(message.content))) {
    throw new Error("PocketPal chat messages are invalid or exceed the local text/image attachment limits.");
  }
  const base = normalizePocketPalBaseUrl(baseUrl);
  const models = await fetchPocketPalModels(base, apiKey, fetchImpl, timeoutMs, options.signal);
  const data = await requestJson(base + "/v1/chat/completions", {
    method: "POST",
    headers: { ...headers(apiKey), "Content-Type": "application/json" },
    signal: options.signal,
    body: JSON.stringify({
      model: models.models[0].id,
      messages,
      temperature: Number.isFinite(options.temperature) ? options.temperature : 0.7,
      max_tokens: Number.isInteger(options.max_tokens) ? Math.max(1, Math.min(2048, options.max_tokens)) : 450,
      stream: false
    })
  }, fetchImpl, timeoutMs);
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("PocketPal returned no assistant message.");
  return { content, model: data.model || models.models[0].id };
}
