import { describe, it, expect } from "vitest";
import { isWakePhrase } from "../wake";

describe("isWakePhrase", () => {
  it.each([
    "Hey Atlas",
    "hey atlas",
    "Hey, Atlas.",
    "Hey ATLAS!",
    "hi atlas",
    "okay atlas, what's on today",
    "OK Atlas",
    "Atlas",
    "atlas what time is it",
    // how Chrome's recognizer often writes the name
    "hey at last",
    "Hey atlus",
    "hey at less",
    "hey at las",
    "hay atlas",
    "hey adlas",
    "so I was thinking, hey atlas, are you there",
  ])("wakes on %j", (said) => {
    expect(isWakePhrase(said)).toBe(true);
  });

  it.each([
    "",
    "hey",
    "hello there",
    "we got there at last",
    "at last, it's done",
    "at less than ten dollars",
    "the atlas of the world is on the shelf",
    "I looked at the atlas yesterday",
    "hey there, how are you",
    "Alice",
  ])("stays asleep for %j", (said) => {
    expect(isWakePhrase(said)).toBe(false);
  });
});
