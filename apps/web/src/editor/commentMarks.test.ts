import { Schema } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { initProseMirrorDoc, relativePositionToAbsolutePosition, ySyncPlugin, ySyncPluginKey } from "y-prosemirror";
import * as Y from "yjs";
import { anchorFor, findQuote, quoteOf } from "./commentMarks";

const schema = new Schema({
  nodes: {
    doc: { content: "blockContainer+" },
    blockContainer: { content: "paragraph blockContainer*", attrs: { id: { default: "" } } },
    paragraph: { content: "text*" },
    text: {},
  },
  marks: { bold: {} },
});
const block = (id: string, text: string, ...inside: ReturnType<typeof schema.node>[]) =>
  schema.node("blockContainer", { id }, [schema.node("paragraph", null, text ? [schema.text(text)] : []), ...inside]);

describe("finding a comment's text again", () => {
  const doc = schema.node("doc", null, [block("a", "The budget is due", block("b", "On Friday at noon")), block("c", "Then we rest, due or not")]);
  const at = (id: string) => {
    let found = -1;
    doc.descendants((n, pos) => void (n.attrs.id === id && (found = pos)));
    return found;
  };
  const found = (id: string, quote: string) => {
    const r = findQuote(doc, at(id), quote);
    return r && doc.textBetween(r.from, r.to, "\n");
  };

  it("looks in the block it was in, whatever the spacing and case", () => {
    expect(found("a", "budget is")).toBe("budget is");
    expect(found("c", "DUE\nor")).toBe("due or");
    expect(found("a", "gone")).toBeNull();
    expect(found("a", "")).toBeNull();
  });

  it("follows a quote into the next blocks, but doesn't start there", () => {
    expect(found("a", "is due\nOn Friday")).toBe("is due\nOn Friday");
    expect(found("a", "Friday")).toBeNull();
    expect(quoteOf(doc, at("a") + 6, at("b") + 11)).toBe("budget is due\nOn Friday");
  });
});

describe("anchors", () => {
  it("stay on the same letters while the text around them changes, typed at the edges or not", () => {
    const y = new Y.Doc();
    const fragment = y.getXmlFragment("document-store");
    const container = new Y.XmlElement("blockContainer");
    container.setAttribute("id", "a");
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText("The budget is due");
    paragraph.insert(0, [text]);
    container.insert(0, [paragraph]);
    fragment.insert(0, [container]);

    const { doc, mapping } = initProseMirrorDoc(fragment, schema);
    const state = EditorState.create({ doc, plugins: [ySyncPlugin(fragment, { mapping })] });
    const binding = ySyncPluginKey.getState(state).binding as { type: Y.XmlFragment; doc: Y.Doc; mapping: Map<unknown, unknown> };
    // "budget": two in for the container and the paragraph, then its letters.
    const anchor = anchorFor(state, 2 + 4, 2 + 10)!;
    expect(anchor).toBeTruthy();
    const now = () => {
      const [from, to] = (JSON.parse(anchor) as unknown[]).map(
        (j) => relativePositionToAbsolutePosition(y, binding.type, Y.createRelativePositionFromJSON(j), binding.mapping as never)! - 2,
      );
      return text.toString().slice(from, to);
    };
    expect(now()).toBe("budget");
    text.insert(0, "Well: ");
    text.insert(text.toString().indexOf("budget"), "big ");
    text.insert(text.toString().indexOf(" is"), "s");
    expect(text.toString()).toBe("Well: The big budgets is due");
    expect(now()).toBe("budget");
    text.delete(text.toString().indexOf("dget"), 4);
    expect(now()).toBe("bu");
    expect(anchorFor(state, 5, 5)).toBeNull();
  });
});
