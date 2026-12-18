import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AssistantReplyText } from "./AssistantReplyText";

const render = (message: string) => renderToStaticMarkup(createElement(AssistantReplyText, { message }));

it("renders links inline without changing the surrounding text", () => {
  const html = render("Referencia: [Primfort](https://primfort.com/es/producto).\nOtra: [Ficha](http://example.test/tubo(50)?a=1&b=2).");
  expect(html).toContain('Referencia: <a href="https://primfort.com/es/producto" target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('>Primfort</a>.\nOtra: <a href="http://example.test/tubo(50)?a=1&amp;b=2"');
  expect(html).toContain('>Ficha</a>.</p>');
});

it("keeps HTML, non-web URLs and malformed links as plain text", () => {
  const html = render('<img src=x> [Uno](javascript:alert(1)) [Dos](//example.test) [Tres](https://user@example.test) [Cuatro](https://)');
  expect(html).not.toContain("<a ");
  expect(html).toContain("&lt;img src=x&gt;");
  expect(html).toContain("[Uno](javascript:alert(1))");
});
