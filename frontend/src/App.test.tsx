import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("App", () => {
  it("renders the heading and a counter button", () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toBeDefined();
    expect(screen.getByRole("button")).toBeDefined();
  });
});
