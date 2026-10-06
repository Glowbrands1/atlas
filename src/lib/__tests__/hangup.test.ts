import { describe, it, expect } from "vitest";
import { isHangUpPhrase } from "../hangup";

describe("isHangUpPhrase", () => {
  it.each([
    "That's all, hang up",
    "That's all, hang up.",
    "thats all hang up",
    "That is all, hang up.",
    "that’s all, hang up", // curly apostrophe, as a transcriber may write it
    "That's all. Hang up!",
    "That's all, hangup",
    "Okay, that's all, hang up",
    "Alright that's all hang up please",
    "Hey Atlas, that's all, hang up",
    "That's all, hang up, Atlas",
    "THAT'S ALL, HANG UP",
  ])("hangs up on %j", (said) => {
    expect(isHangUpPhrase(said)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "hang up",
    "that's all",
    "that's all for today",
    "can you hang up the phone for me",
    "tell her that's all, hang up the phone is the old way",
    "that's all hang up on that email and draft a reply",
    "I said that's all, hang up, but then I changed my mind and wanted to keep going",
    "stop",
    "goodbye",
  ])("keeps the call going for %j", (said) => {
    expect(isHangUpPhrase(said)).toBe(false);
  });
});
