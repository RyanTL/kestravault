import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Markdown } from "./Markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} onNavigate={() => {}} />);

it("keeps a link, code and emphasis inside bold text", () => {
  expect(html("**About [Plan](/p/1), in order**")).toContain('<strong>About <a href="/p/1" class="md-pagelink">Plan</a>, in order</strong>');
  expect(html("**run `x` now**")).toContain('<strong>run <code class="md-code-inline">x</code> now</strong>');
  expect(html("*see [Plan](https://a.b)*")).toContain("<em>see <a");
});

it("never makes a script link, bold or not", () => {
  expect(html("**[x](javascript:alert(1))**")).not.toContain("href");
});

it("shows a mention of an outside page as a link, and a person's as their name", () => {
  expect(html("See @[Mercury](https://a.b/Mercury_(planet)) with @[Max](user:1)")).toContain(
    'See <a href="https://a.b/Mercury_(planet)" target="_blank" rel="noreferrer noopener">Mercury</a> with <span>@Max</span>',
  );
});
