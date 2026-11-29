import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TagInput } from "./TagInput";
import type { Tag } from "../types";

const tags: Tag[] = [
  { id: 1, name: "Family", category: "People", color: null, count: 5 },
  { id: 2, name: "Family Trip", category: "Events", color: null, count: 2 },
  { id: 3, name: "Work", category: null, color: null, count: 9 },
];

const setup = (over: Partial<React.ComponentProps<typeof TagInput>> = {}) => {
  const onPick = vi.fn();
  const onCreate = vi.fn(async (name: string, category: string | null) => ({
    id: 99,
    name,
    category,
    color: null,
  }));
  render(<TagInput tags={tags} onPick={onPick} onCreate={onCreate} {...over} />);
  return { onPick, onCreate, input: screen.getByRole("combobox") };
};

describe("TagInput", () => {
  it("suggests the most used tags before anything is typed", async () => {
    const { input } = setup();
    await userEvent.click(input);
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options[0]).toContain("Work");
  });

  it("Enter applies an exact (case-insensitive) match instead of creating", async () => {
    const { input, onPick, onCreate } = setup();
    await userEvent.type(input, "family{Enter}");
    expect(onPick).toHaveBeenCalledWith(tags[0]);
    expect(onCreate).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
  });

  it("Enter creates a new tag when nothing matches, and applies it", async () => {
    const { input, onPick, onCreate } = setup();
    await userEvent.type(input, "Holiday{Enter}");
    expect(onCreate).toHaveBeenCalledWith("Holiday", null);
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 99, name: "Holiday" }));
  });

  it("parses Category/Name when creating", async () => {
    const { input, onCreate } = setup();
    await userEvent.type(input, "Places/Paris{Enter}");
    expect(onCreate).toHaveBeenCalledWith("Paris", "Places");
  });

  it("leaves out tags that are already on every target file", async () => {
    const { input } = setup({ exclude: new Set([3]) });
    await userEvent.click(input);
    expect(screen.queryByText("Work")).toBeNull();
  });

  it("arrow keys move the highlight and Enter picks it", async () => {
    const { input, onPick } = setup();
    await userEvent.type(input, "fam");
    await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("Escape clears the text first", async () => {
    const { input } = setup();
    await userEvent.type(input, "abc");
    await userEvent.keyboard("{Escape}");
    expect(input).toHaveValue("");
  });
});
