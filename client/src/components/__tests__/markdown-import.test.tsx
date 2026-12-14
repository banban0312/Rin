import "../../test/setup";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, mock } from "bun:test";
import React from "react";

const editorState: { instance: any | null } = { instance: null };

mock.module("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

mock.module("monaco-editor", () => ({
  Range: class Range {},
  Selection: class Selection {},
}));

mock.module("@monaco-editor/react", () => ({
  default: (props: any) => {
    React.useEffect(() => {
      props.onMount?.(editorState.instance);
    }, []);
    return React.createElement("div", { "data-testid": "monaco-mock" });
  },
}));

mock.module("../dialog", () => ({
  useAlert: () => ({ showAlert: mock(), AlertUI: () => null }),
}));

mock.module("../utils/darkModeUtils", () => ({
  useColorMode: () => "light",
}));

mock.module("../utils/image-upload", () => ({
  buildMarkdownImage: () => "",
  uploadImageFile: mock(async () => ({ url: "/x.png", blurhash: "", width: 0, height: 0 })),
}));

mock.module("../markdown", () => ({
  Markdown: () => null,
}));

const { MarkdownEditor, isMarkdownFile, normalizeImportedMarkdown } = await import("../markdown_editor");

afterEach(() => {
  cleanup();
  editorState.instance = null;
});

function createFakeEditor(initialValue: string) {
  let value = initialValue;
  return {
    getSelection: () => ({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 1,
      isEmpty: () => true,
    }),
    getModel: () => ({ getValue: () => value }),
    executeEdits: (_source: string, edits: Array<{ range: any; text: string }>) => {
      for (const edit of edits) {
        const collapsedAtDocumentStart =
          edit.range.startLineNumber === 1 &&
          edit.range.startColumn === 1 &&
          edit.range.endLineNumber === 1 &&
          edit.range.endColumn === 1;
        value = collapsedAtDocumentStart ? edit.text + value : edit.text;
      }
    },
    getValue: () => value,
    setValue: (next: string) => {
      value = next;
    },
    setPosition: mock(),
    focus: mock(),
    onDidCompositionStart: mock(),
    onDidCompositionEnd: mock(),
    onDidChangeModelContent: mock(),
    onDidBlurEditorText: mock(),
  };
}

function makeMarkdownFile(name: string, text: string) {
  return {
    name,
    type: "text/markdown",
    text: async () => text,
  };
}

function dropFileOntoEditor(container: HTMLElement, file: ReturnType<typeof makeMarkdownFile>) {
  const monaco = container.querySelector('[data-testid="monaco-mock"]');
  if (!monaco?.parentElement) {
    throw new Error("drop target not found");
  }
  const target = monaco.parentElement;
  const jsdomWindow = target.ownerDocument!.defaultView!;
  // Use the jsdom window's Event class: the global Event in this runtime is
  // Node's, which jsdom's dispatchEvent rejects.
  const event = new jsdomWindow.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files: [file] } });
  target.dispatchEvent(event);
}

describe("isMarkdownFile", () => {
  it("detects markdown files by extension (case-insensitive)", () => {
    expect(isMarkdownFile({ name: "notes.md" })).toBe(true);
    expect(isMarkdownFile({ name: "NOTES.MD" })).toBe(true);
    expect(isMarkdownFile({ name: "notes.markdown" })).toBe(true);
    expect(isMarkdownFile({ name: "notes.mdown" })).toBe(true);
    expect(isMarkdownFile({ name: "notes.mkd" })).toBe(true);
    expect(isMarkdownFile({ name: "notes.mdx" })).toBe(true);
  });

  it("detects markdown files by MIME type when the name has no hint", () => {
    expect(isMarkdownFile({ name: "clipboard", type: "text/markdown" })).toBe(true);
    expect(isMarkdownFile({ name: "clipboard", type: "TEXT/X-MARKDOWN" })).toBe(true);
  });

  it("rejects non-markdown files", () => {
    expect(isMarkdownFile({ name: "photo.png", type: "image/png" })).toBe(false);
    expect(isMarkdownFile({ name: "readme.txt", type: "text/plain" })).toBe(false);
    expect(isMarkdownFile({ name: "notes.md.txt" })).toBe(false);
    expect(isMarkdownFile({})).toBe(false);
  });
});

describe("normalizeImportedMarkdown", () => {
  it("normalizes CRLF line endings", () => {
    expect(normalizeImportedMarkdown("# A\r\n# B\r\n")).toBe("# A\n# B");
  });

  it("collapses trailing blank lines", () => {
    expect(normalizeImportedMarkdown("# A\n\n\n")).toBe("# A");
    expect(normalizeImportedMarkdown("")).toBe("");
    expect(normalizeImportedMarkdown("# A")).toBe("# A");
  });
});

describe("MarkdownEditor markdown drop import", () => {
  it("inserts file content into an empty document", async () => {
    editorState.instance = createFakeEditor("");
    const setContent = mock();

    const { container } = render(<MarkdownEditor content="" setContent={setContent} />);
    dropFileOntoEditor(container, makeMarkdownFile("notes.md", "# Hello\n\nWorld\n\n\n"));

    await waitFor(() => {
      expect(setContent).toHaveBeenCalledWith("# Hello\n\nWorld");
    });
  });

  it("inserts into a non-empty document with a separating newline", async () => {
    editorState.instance = createFakeEditor("Old content");
    const setContent = mock();

    const { container } = render(<MarkdownEditor content="Old content" setContent={setContent} />);
    dropFileOntoEditor(container, makeMarkdownFile("notes.md", "# Title\r\nBody\r\n"));

    await waitFor(() => {
      expect(setContent).toHaveBeenCalledWith("# Title\nBody\nOld content");
    });
  });
});
