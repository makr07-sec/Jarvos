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

  it("keeps escaped pipes inside their table cell", () => {
    const { container } = show(["| Field | Type |", "| --- | --- |", '| kind | `"a" \\| "b"` |'].join("\n"));
    const cells = container.querySelectorAll("td");
    expect(cells).toHaveLength(2);
    expect(cells[1].textContent).toBe('"a" | "b"');
  });

  it("renders nested emphasis, escapes and links with parentheses", () => {
    const openLink = vi.fn();
    const { container } = show(
      'Asks *"Go ahead — `<name>`?"* and **a *b* c**, a \\* star, [wiki](https://x.org/A_(b)).',
      openLink,
    );
    expect(container.querySelector("em code")?.textContent).toBe("<name>");
    expect(container.querySelector("strong em")?.textContent).toBe("b");
    expect(container.textContent).toContain("a * star");
    expect(container.textContent).not.toContain("\\");
    fireEvent.click(screen.getByRole("button", { name: "wiki" }));
    expect(openLink).toHaveBeenCalledWith("https://x.org/A_(b)");
  });

  it("links to a heading of the same document and can leave out the title", () => {
    const { container } = render(
      <div>{renderMarkdown("# Doc\n\nSee [models](#bundled-models).\n\n## Bundled models", vi.fn(), { dropTitle: true })}</div>,
    );
    expect(screen.queryByRole("heading", { name: "Doc" })).toBeNull();
    const target = container.querySelector("#doc-bundled-models") as HTMLElement;
    target.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "models" }));
    expect(target.scrollIntoView).toHaveBeenCalled();
  });

  it("renders every bundled doc without leftover Markdown", () => {
    for (const { source } of Object.values(DOCS)) {
      expect(source.length).toBeGreaterThan(100);
      const { container, unmount } = show(source);
      expect(container.querySelector("h2")).not.toBeNull();
      const text = container.textContent ?? "";
      for (const leftover of ["**", "\\|", "](", "```"]) expect(text).not.toContain(leftover);
      unmount();
    }
  });
});
