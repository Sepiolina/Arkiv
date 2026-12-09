import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { Browse } from "./Browse";
import { ToastProvider } from "../toast";

describe("Browse first run", () => {
  it("offers to add a folder when nothing is cataloged yet", async () => {
    render(
      <ToastProvider>
        <Browse />
      </ToastProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Add your first folder" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add a folder" })).toBeEnabled();
    expect(screen.queryByText(/Settings › Roots/)).toBeNull();
    // No jargon in the location bar.
    expect(screen.queryByText("root")).toBeNull();
  });
});
