import { describe, expect, it } from "vitest";
import { matchedParts, matchesQuery, nearMatch, parseQuery, rankMatch } from "./find";

const hit = (q: string, rel: string) => matchesQuery(parseQuery(q), rel.split("/").pop()!, rel);
const marked = (q: string, text: string) => matchedParts(parseQuery(q), text).map(([a, b]) => text.slice(a, b));

// The same cases as in crates/arkiv-core/src/find.rs: both sides must agree.
describe("search rules", () => {
  it.each([
    ["beach 2024", "2024/Summer/beach_01.jpg", true],
    ["beach 2023", "2024/Summer/beach_01.jpg", false],
    ["summer\\beach", "2024/Summer/beach_01.jpg", true],
    ["cafe", "Café.txt", true],
    ["café", "cafe\u0301.txt", true],
    ["strasse", "Straße.txt", true],
    ["smorrebrod", "Smørrebrød.txt", true],
    ["istanbul", "İstanbul.txt", true],
    ['"new york"', "Trips/New York 1.jpg", true],
    ['"york new"', "Trips/New York 1.jpg", false],
    ["“new york”", "Trips/New York 1.jpg", true],
    ['"new yo', "Trips/New York 1.jpg", true],
    ["trip -york", "Trips/New York 1.jpg", false],
    ["trip -paris", "Trips/New York 1.jpg", true],
    ['-"new york"', "Trips/New York 1.jpg", false],
    ["new - york", "Trips/New York 1.jpg", true],
    ["wi-fi", "wi-fi password.txt", true],
    ["*.PDF", "a/b.pdf", true],
    ["*.pdf", "a/b.pdf.txt", false],
    ["img_??.jpg", "IMG_01.jpg", true],
    ["img_??.jpg", "IMG_001.jpg", false],
    ["what's up?", "What's up 1.txt", true],
  ])("%s in %s: %s", (q, rel, want) => expect(hit(q, rel)).toBe(want));

  it("odd input is harmless", () => {
    for (const odd of ['"', "-", "--", '""', '-"', "*", "?", "(", "[a", "\\"]) expect(() => hit(odd, "a")).not.toThrow();
  });

  it("ranks like the engine", () => {
    const names = ["notes.txt", "notes 2024.txt", "my notes.txt", "footnotes.txt", "other.txt"];
    expect(names.map((n) => rankMatch(parseQuery("notes"), n))).toEqual([0, 1, 2, 3, 5]);
    expect(rankMatch(parseQuery("trip notes"), "notes.txt")).toBe(4);
    expect(rankMatch(parseQuery("2024"), "img2024.jpg")).toBe(2);
  });

  it("forgives typing mistakes, but not in numbers or short words", () => {
    const near = (q: string, rel: string) => nearMatch(parseQuery(q), rel.split("/").pop()!, rel);
    for (const q of ["holliday", "holday", "hoilday", "holidau"]) expect(near(q, "Pictures/Holiday 1.jpg")).not.toBeNull();
    expect(near("2023", "2024/a.txt")).toBeNull();
    expect(near("cat", "cut.txt")).toBeNull();
    expect(near("holliday", "Holiday.jpg")!).toBeLessThan(near("holliday", "Holiday/a.jpg")!);
  });
});

describe("marking what matched", () => {
  it("marks the letters as they are written", () => {
    expect(marked("cafe", "My Café menu")).toEqual(["Café"]);
    expect(marked("strasse", "Große Straße 5")).toEqual(["Straße"]);
    expect(marked("ab bc", "xabcx")).toEqual(["abc"]);
    expect(marked("a", "banana")).toEqual(["a", "a", "a"]);
    expect(marked("*.jpg -x", "a.jpg")).toEqual([]);
  });
});
