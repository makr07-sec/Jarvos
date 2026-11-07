import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DOCS } from "./docs";
import { renderMarkdown } from "./markdown";

const show = (md: string, openLink = vi.fn()) => render(<div>{renderMarkdown(md, openLink)}</div>);

describe("renderMarkdown", () => {
  it("renders headings, lists, tables, quotes and code", () => {
    const md = [
      "# Title",
      "## Part",
      "Some **bold** and `code` and *soft*.",
      "",
      "- one",
      "- two",
      "",
      "1. first",
      "",
      "| A | B |",
      "| --- | --- |",
      "| x | y |",
      "",
      "> quoted",
      "",
      "```",
      "let a = 1;",
      "```",
    ].join("\r\n");
    const { container } = show(md);
    expect(screen.getByRole("heading", { name: "Title" })).not.toBeNull();
    expect(container.querySelector("strong")?.textContent).toBe("bold");
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(1);
    expect(container.querySelectorAll("td")).toHaveLength(2);
    expect(container.querySelector("blockquote")?.textContent).toBe("quoted");
    expect(container.querySelector("pre")?.textContent).toBe("let a = 1;");
  });

  it("opens web links through the app and shows repository links as text", () => {
    const openLink = vi.fn();
    show("See [the site](https://example.com) and [the policy](../PRIVACY.md).", openLink);
    fireEvent.click(screen.getByRole("button", { name: "the site" }));
    expect(openLink).toHaveBeenCalledWith("https://example.com");
    expect(screen.queryByRole("button", { name: "the policy" })).toBeNull();
    expect(screen.getByText("the policy")).not.toBeNull();
  });

  it("never turns markup in a document into elements", () => {
    const { container } = show('<img src=x onerror="alert(1)"> and <script>x</script>');
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.textContent).toContain("<img");
  });

  it("renders every bundled doc", () => {
    for (const { source } of Object.values(DOCS)) {
      expect(source.length).toBeGreaterThan(100);
      const { container, unmount } = show(source);
      expect(container.querySelector("h2")).not.toBeNull();
      unmount();
    }
  });
});
