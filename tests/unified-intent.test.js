import test from "node:test";
import assert from "node:assert/strict";
import { classifyUnifiedRequest } from "../unified-intent.js";

test("routes common image creation phrasing", () => {
  for (const request of [
    "Generate an image of a red sports car",
    "Can you make me a picture of a mountain cabin?",
    "Design a logo for Project Freedom",
    "Draw a dragon flying over a castle",
    "Paint a sunset over the ocean",
    "Illustrate a futuristic city"
  ]) assert.equal(classifyUnifiedRequest(request), "image", request);
});

test("routes video creation and animation phrasing", () => {
  for (const request of [
    "Create a video about space exploration",
    "Make a short film of a robot walking",
    "Animate a 10 second clip of a flower opening",
    "Turn this story into a video"
  ]) assert.equal(classifyUnifiedRequest(request), "video", request);
});

test("routes video editing and compilation separately from generation", () => {
  for (const request of [
    "Combine these video clips",
    "Stitch the footage into one MP4",
    "Trim this video and merge the clips",
    "Compile a reel from these files"
  ]) assert.equal(classifyUnifiedRequest(request), "compile", request);
});

test("keeps ordinary questions and ambiguous requests in chat", () => {
  for (const request of [
    "Explain how image compression works",
    "What makes a good video?",
    "Design a plan for my business",
    "Can you help me with this?",
    ""
  ]) assert.equal(classifyUnifiedRequest(request), "chat", request);
});
