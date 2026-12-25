import { createExtension, createStyleSpec } from "@blocknote/core";
import { Extension } from "@tiptap/core";
import { readFormat } from "../../shared/suggestions.ts";

// How a suggested edit is kept in the editor: three styles on text, and a
// `suggest` attribute on blocks, mentions, equations and line breaks
// (shared/suggestions.ts has what they hold).

/** The class a thread's text has, to find it in the page. */
export const markClass = (id: string) => `kv-c-${id}`;

const span = (tag: string, className: string, id: string) => {
  const dom = document.createElement(tag);
  dom.className = `${className} ${markClass(id)}`;
  dom.dataset.sg = id;
  return { dom, contentDOM: dom };
};
const style = <const T extends string>(type: T, className: string, idOf: (value: string) => string, outside: string) => {
  const spec = createStyleSpec(
    { type, propSchema: "string" },
    {
      render: (value) => span("span", className, idOf(value ?? "")),
      // Copied out of the app, a deleted word still looks deleted.
      toExternalHTML: () => {
        const dom = document.createElement(outside);
        return { dom, contentDOM: dom };
      },
    },
  );
  // Typing after it isn't part of it; and it can sit on code, which takes no other style.
  const mark = spec.implementation.mark.extend({ inclusive: false, keepOnSplit: false, group: "annotation" });
  return { ...spec, implementation: { ...spec.implementation, mark } } as typeof spec;
};

export const suggestStyles = {
  suggestAdd: style("suggestAdd", "kv-sg kv-sg-add", (v) => v, "span"),
  suggestDel: style("suggestDel", "kv-sg kv-sg-del", (v) => v, "del"),
  suggestFormat: style("suggestFormat", "kv-sg kv-sg-format", (v) => readFormat(v)?.id ?? "", "span"),
};

/** The `suggest` attribute. */
export const SuggestAttribute = createExtension(() => ({
  key: "kvSuggestAttribute",
  tiptapExtensions: [
    Extension.create({
      name: "kvSuggestAttribute",
      addGlobalAttributes: () => [
        {
          types: ["blockContainer", "mention", "linkMention", "inlineEquation", "hardBreak"],
          attributes: { suggest: { default: null, keepOnSplit: false, rendered: false } },
        },
      ],
    }),
  ],
}));
