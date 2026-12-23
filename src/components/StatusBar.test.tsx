import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { CatalogStatus } from "../types";

vi.mock("../api", () => ({
  isTauri: () => false,
  cancelScan: vi.fn(),
  undoBatch: vi.fn(),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getCatalogStatus: vi.fn(),
}));

import { getCatalogStatus } from "../api";
import { __resetHealthForTests } from "../health";
import { ToastProvider } from "../toast";
import { StatusBar } from "./StatusBar";

const mockStatus = vi.mocked(getCatalogStatus);

const baseStatus = (over: Partial<CatalogStatus> = {}): CatalogStatus => ({
  path: "",
  exists: false,
  encrypted: false,
  locked: false,
  plaintextLeftovers: [],
  error: null,
  saveError: null,
  browserPreview: true,
  ...over,
});

describe("StatusBar", () => {
  beforeEach(() => {
    __resetHealthForTests();
    mockStatus.mockReset();
  });

  it("shows browser preview health when ok", async () => {
    mockStatus.mockResolvedValue(baseStatus());
    render(
      <ToastProvider>
        <StatusBar onSelectPage={vi.fn()} />
      </ToastProvider>
    );

    expect(await screen.findByText("Preview — saved in this browser")).toBeInTheDocument();
  });

  it("shows saving error when catalog reports saveError", async () => {
    mockStatus.mockResolvedValue(baseStatus({ saveError: "disk full" }));
    render(
      <ToastProvider>
        <StatusBar onSelectPage={vi.fn()} />
      </ToastProvider>
    );

    expect(await screen.findByText("Catalog isn't saving")).toBeInTheDocument();
  });
});
