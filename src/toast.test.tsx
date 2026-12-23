import React from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider, useToast, useToastHistory } from "./toast";

const Harness: React.FC = () => {
  const toast = useToast();
  const history = useToastHistory();
  return (
    <div>
      <button type="button" onClick={() => toast.error("Boom")}>
        Err
      </button>
      <button type="button" onClick={() => toast.success("Saved")}>
        Ok
      </button>
      <button type="button" onClick={() => history.markAllRead()}>
        Read
      </button>
      <div data-testid="history-len">{history.entries.length}</div>
      <div data-testid="unread">{history.unreadErrors}</div>
    </div>
  );
};

describe("ToastProvider", () => {
  it("deduplicates identical visible error toasts with a count", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>
    );

    await user.click(screen.getByRole("button", { name: "Err" }));
    await user.click(screen.getByRole("button", { name: "Err" }));

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("Boom");
    expect(alerts[0]).toHaveTextContent("×2");
  });

  it("tracks history entries and unread error count", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>
    );

    await user.click(screen.getByRole("button", { name: "Ok" }));
    await user.click(screen.getByRole("button", { name: "Err" }));

    expect(screen.getByTestId("history-len")).toHaveTextContent("2");
    expect(screen.getByTestId("unread")).toHaveTextContent("1");

    await user.click(screen.getByRole("button", { name: "Read" }));
    expect(screen.getByTestId("unread")).toHaveTextContent("0");
  });
});
