import { describe, expect, it } from "vitest";
import { claudeLabel } from "./ai.ts";

describe("Claude model names", () => {
  it("takes the version from the display name (newer Claude Code)", () => {
    expect(claudeLabel({ displayName: "Opus 5.5", description: "Best for everyday, complex tasks" }, "Claude Opus")).toBe(
      "Claude Opus 5.5",
    );
    expect(claudeLabel({ displayName: "Fable 5.1", description: "Most capable" }, "Claude Fable")).toBe(
      "Claude Fable 5.1",
    );
  });

  it("takes the version from the description (older Claude Code)", () => {
    expect(
      claudeLabel({ displayName: "Opus", description: "Opus 4.8 · Best for everyday, complex tasks" }, "Claude Opus"),
    ).toBe("Claude Opus 4.8");
  });

  it("keeps the plain name when neither has a version", () => {
    expect(claudeLabel({}, "Claude Sonnet")).toBe("Claude Sonnet");
    expect(claudeLabel({ displayName: "Sonnet", description: "Efficient for routine tasks" }, "Claude Sonnet")).toBe(
      "Claude Sonnet",
    );
  });
});
