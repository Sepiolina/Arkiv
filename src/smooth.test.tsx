import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React, { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { bumpCatalogVersion, catalogVersion, noteCommand } from "./catalogVersion";
import { KeepAlive } from "./components/KeepAlive";
import { lazyWithRetry } from "./lazyWithRetry";
import { notifyCatalogChanged, useCatalogChanged } from "./toast";

const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));
/** The app is drawn and listens for keys (it starts listening just after it is first seen). */
const ready = async () => {
  await screen.findByLabelText("Main");
  await act(async () => {});
};
const current = () => document.querySelector("[aria-current='page']")?.id;

describe("pages stay as they were left", () => {
  beforeEach(() => localStorage.clear());

  it("keeps what was typed when going to another page and back", async () => {
    render(<App />);
    await ready();
    key("2");
    const box = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement>("#page-search [data-page-filter]");
      if (!el) throw new Error("no search box");
      return el;
    });
    fireEvent.change(box, { target: { value: "holiday" } });
    key("1");
    expect(current()).toBe("nav-item-browse");
    // Hidden, but still there, and out of reach.
    const hidden = box.closest<HTMLElement>("[data-page-hidden]");
    expect(hidden).not.toBeNull();
    expect(hidden!.style.visibility).toBe("hidden");
    key("2");
    expect(box.isConnected).toBe(true);
    expect(box.value).toBe("holiday");
    expect(box.closest("[data-page-hidden]")).toBeNull();
  });

  it("starts secure folders and settings fresh each time", async () => {
    render(<App />);
    await ready();
    key("8");
    await waitFor(() => expect(document.querySelector("#page-vault")).not.toBeNull());
    key("1");
    expect(document.querySelector("#page-vault")).toBeNull();
  });

  it("doesn't change pages behind an open window", async () => {
    render(<App />);
    await ready();
    key("?");
    expect(screen.getByRole("dialog")).toBeTruthy();
    key("4");
    expect(current()).toBe("nav-item-browse");
    key("Escape");
    expect(screen.queryByRole("dialog")).toBeNull();
    key("4");
    expect(current()).toBe("nav-item-cleanup");
  });
});

describe("pages in the background", () => {
  const setup = () => {
    const reload = vi.fn();
    let show: (v: boolean) => void = () => {};
    const Child = () => {
      useCatalogChanged(reload);
      return null;
    };
    const Host = () => {
      const [on, setOn] = useState(true);
      show = setOn;
      return (
        <KeepAlive active={on}>
          <Child />
        </KeepAlive>
      );
    };
    render(<Host />);
    return { reload, show: (v: boolean) => act(() => show(v)) };
  };

  it("reload at once when on screen", () => {
    const { reload } = setup();
    act(() => notifyCatalogChanged());
    expect(reload.mock.calls).toEqual([[false]]);
  });

  it("wait while hidden, then reload once", () => {
    const { reload, show } = setup();
    show(false);
    act(() => notifyCatalogChanged());
    act(() => notifyCatalogChanged());
    expect(reload).not.toHaveBeenCalled();
    show(true);
    expect(reload.mock.calls).toEqual([[true]]);
  });

  it("notice changes nobody announced, and leave it alone when nothing changed", () => {
    const { reload, show } = setup();
    show(false);
    show(true);
    expect(reload).not.toHaveBeenCalled();
    show(false);
    bumpCatalogVersion();
    show(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

it("counts commands that change something, and unknown ones, but not looking", () => {
  const v = catalogVersion();
  for (const c of ["browse", "search", "get_stats", "get_thumb", "set_config"]) noteCommand(c);
  expect(catalogVersion()).toBe(v);
  for (const c of ["trash_files", "tag_files", "undo_batch", "something_new"]) noteCommand(c);
  expect(catalogVersion()).toBe(v + 4);
});

it("a preloaded page draws at once, without its placeholder", async () => {
  const Page = lazyWithRetry(
    async () => ({ P: (({ n }) => <p>page {n}</p>) as React.FC<{ n: number }> }),
    (m) => m.P,
  );
  await Page.preload();
  render(
    <React.Suspense fallback={<p>wait</p>}>
      <Page n={1} />
    </React.Suspense>,
  );
  expect(screen.getByText("page 1")).toBeTruthy();
  expect(screen.queryByText("wait")).toBeNull();
});
