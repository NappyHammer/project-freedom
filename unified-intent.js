const IMAGE_TERMS = /\\b(image|picture|photo|art|artwork|illustration|logo|portrait|wallpaper|sticker|thumbnail|cover|drawing|painting)\\b/i;
const VIDEO_TERMS = /\\b(video|movie|film|animation|reel|short|clip|footage|mp4|webm)\\b/i;
const IMAGE_ACTIONS = /\\b(generate|create|make|draw|design|render|paint|illustrate|show me|give me)\\b/i;
const VIDEO_ACTIONS = /\\b(generate|create|make|produce|render|animate|turn|convert)\\b/i;
const COMPILE_ACTIONS = /\\b(stitch|compile|combine|merge|join|trim|concatenate)\\b/i;

/**
 * Classify a plain-language request for the existing unified assistant tools.
 * This is intentionally a lightweight router: ambiguous requests stay in chat
 * rather than being sent to a specialist based on a single keyword.
 */
export function classifyUnifiedRequest(value) {
  const request = String(value || "").trim();
  if (!request) return "chat";
  const lower = request.toLowerCase();
  const hasVideo = VIDEO_TERMS.test(lower);
  const hasImage = IMAGE_TERMS.test(lower);
  if (hasVideo && COMPILE_ACTIONS.test(lower)) return "compile";
  if (hasVideo && VIDEO_ACTIONS.test(lower)) return "video";
  if (hasImage && IMAGE_ACTIONS.test(lower)) return "image";
  if (/\\b(draw|paint|illustrate)\\b/i.test(lower)) return "image";
  return "chat";
}
