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

describe("Empty (primary call to action)", () => {
  it("renders a primary, disable-able action with a note", () => {
    render(
      <Empty
        title="Add your first folder"
        action={{ label: "Adding…", onClick: () => {}, primary: true, disabled: true }}
        note="Nothing is moved."
      />,
    );
    const btn = screen.getByRole("button", { name: "Adding…" });
    expect(btn).toBeDisabled();
    expect(btn.className).toContain("bg-emerald-600");
    expect(screen.getByText("Nothing is moved.")).toBeInTheDocument();
  });
});
