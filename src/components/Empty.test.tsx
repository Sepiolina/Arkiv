import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Empty } from "./Empty";

describe("Empty", () => {
  it("shows default copy and no action", () => {
    render(<Empty />);
    expect(screen.getByText("No files found")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders custom text and fires the action", async () => {
    const onClick = vi.fn();
    render(<Empty title="Nothing here" description="Add a folder" action={{ label: "Add folder", onClick }} />);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
