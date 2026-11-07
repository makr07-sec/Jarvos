import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import DocViewer from "./DocViewer";

describe("DocViewer", () => {
  it("shows the title once, closes on Escape and keeps Tab inside the panel", () => {
    const onClose = vi.fn();
    render(<DocViewer doc="guide" onClose={onClose} openLink={vi.fn()} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const close = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    const panel = screen.getByRole("dialog");
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(close);
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows a link that could not be opened inside the panel", async () => {
    const openLink = vi.fn().mockResolvedValue({ ok: false, error: "No browser" });
    render(<DocViewer doc="notice" onClose={vi.fn()} openLink={openLink} />);
    const web = screen
      .getAllByRole("button")
      .find((b) => b.classList.contains("doc-link") && b.textContent && !b.textContent.includes("model"));
    expect(web).toBeDefined();
    await act(async () => {
      fireEvent.click(web!);
    });
    expect(openLink).toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("No browser");
  });
});
