import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CatalogStatus } from "../types";

vi.mock("../api", () => ({
  CATALOG_LOCK_EVENT: "arkiv-catalog-locked",
  getCatalogStatus: vi.fn(),
  unlockCatalog: vi.fn(),
  lockAllSecurity: vi.fn(),
  reopenCatalog: vi.fn(),
  errorMessage: (e: unknown) => String(e),
}));

import { getCatalogStatus, unlockCatalog } from "../api";
import { CatalogGate } from "./CatalogGate";

const status = (over: Partial<CatalogStatus>): CatalogStatus => ({
  path: "/p/arkiv_catalog.db",
  exists: true,
  encrypted: false,
  locked: false,
  plaintextLeftovers: [],
  error: null,
  ...over,
});

const getStatus = vi.mocked(getCatalogStatus);

describe("CatalogGate", () => {
  beforeEach(() => {
    getStatus.mockReset();
    vi.mocked(unlockCatalog).mockReset();
  });

  it("never mounts the app while the catalog is locked", async () => {
    getStatus.mockResolvedValue(status({ encrypted: true, locked: true }));
    const mounted = vi.fn();
    const Child = () => {
      mounted();
      return <div>the app</div>;
    };
    render(
      <CatalogGate>
        <Child />
      </CatalogGate>
    );
    expect(await screen.findByText("Catalog locked")).toBeInTheDocument();
    expect(mounted).not.toHaveBeenCalled();
    expect(screen.queryByText("the app")).toBeNull();
  });

  it("shows the app straight away when nothing is locked", async () => {
    getStatus.mockResolvedValue(status({}));
    render(
      <CatalogGate>
        <div>the app</div>
      </CatalogGate>
    );
    expect(await screen.findByText("the app")).toBeInTheDocument();
  });

  it("opens the app after a successful unlock, and remounts it for fresh data", async () => {
    getStatus.mockResolvedValueOnce(status({ encrypted: true, locked: true }));
    getStatus.mockResolvedValue(status({ encrypted: true, locked: false }));
    vi.mocked(unlockCatalog).mockResolvedValue(undefined);
    let mounts = 0;
    const Child = () => {
      mounts += 1;
      return <div>the app</div>;
    };
    render(
      <CatalogGate>
        <Child />
      </CatalogGate>
    );
    await userEvent.type(await screen.findByLabelText("Passphrase"), "right-passphrase{Enter}");
    expect(await screen.findByText("the app")).toBeInTheDocument();
    expect(mounts).toBe(1);
  });

  it("returns to the lock screen when the catalog is locked again", async () => {
    getStatus.mockResolvedValueOnce(status({ encrypted: true }));
    render(
      <CatalogGate>
        <div>the app</div>
      </CatalogGate>
    );
    expect(await screen.findByText("the app")).toBeInTheDocument();
    getStatus.mockResolvedValue(status({ encrypted: true, locked: true }));
    await act(async () => {
      window.dispatchEvent(new Event("arkiv-catalog-locked"));
    });
    await waitFor(() => expect(screen.getByText("Catalog locked")).toBeInTheDocument());
    expect(screen.queryByText("the app")).toBeNull();
  });
});
