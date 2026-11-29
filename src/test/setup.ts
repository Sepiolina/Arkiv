import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach } from "vitest";
import { cleanup } from "@testing-library/react";

// Browser-mode storage (api.ts) lives in localStorage: start every test clean.
beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});
