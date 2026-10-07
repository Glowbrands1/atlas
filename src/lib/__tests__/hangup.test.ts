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
    // the shorter things people actually say (the Owner said "Hang up." on 2026-10-06)
    "Hang up.",
    "hang up please",
    "Okay, hang up",
    "Hey Atlas, hang up",
    "hangup",
    "Goodbye",
    "Goodbye, Atlas.",
    "Bye",
    "bye bye",
    "good bye",
    "Okay, thanks, goodbye",
    "That's all, goodbye",
    "End call",
    "End the call.",
    "end conversation",
  ])("hangs up on %j", (said) => {
    expect(isHangUpPhrase(said)).toBe(true);
  });

  it.each([
    "",
    "   ",
    "that's all",
    "that's all for today",
    "can you hang up the phone for me",
    "tell her that's all, hang up the phone is the old way",
    "that's all hang up on that email and draft a reply",
    "I said that's all, hang up, but then I changed my mind and wanted to keep going",
    "stop",
    // the words appear, but inside a real request
    "hang up on that vendor email and draft a reply",
    "say goodbye to the team for me",
    "tell him bye and move his meeting",
    "end the call at five",
    "I will hang up now and call you back",
    "goodbye gifts for the staff are on the list",
    "what is the best way to end a call with a client",
  ])("keeps the call going for %j", (said) => {
    expect(isHangUpPhrase(said)).toBe(false);
  });
});
