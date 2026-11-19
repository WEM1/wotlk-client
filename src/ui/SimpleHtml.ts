// The HTML subset a SimpleHTML widget shows: <html><body> with <p>, <h1>-<h3> blocks (align
// attribute), <a href> links and <br/>, plus character entities. Text that does not start with <html>
// is shown as one plain paragraph, as the client does.

export type HtmlBlockType = "P" | "H1" | "H2" | "H3";

export interface HtmlBlock {
  readonly type: HtmlBlockType;
  /** LEFT, CENTER or RIGHT; undefined leaves the font's own justification. */
  readonly align: string | undefined;
  /** The block's text in the client's text markup (links through the hyperlink format, |n for <br/>). */
  readonly text: string;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** `%s` in order, or `%N$s` by position, as the client's hyperlink format uses them. */
export function formatHyperlink(format: string, link: string, text: string): string {
  const args = [link, text];
  let next = 0;
  return format.replace(/%(?:(\d)\$)?s/g, (_whole, position: string | undefined) => args[position ? Number(position) - 1 : next++] ?? "");
}

function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attributes);
  return match ? decodeEntities(match[2] ?? match[3] ?? match[4] ?? "") : undefined;
}

export function isHtml(text: string): boolean {
  return /^\s*<html/i.test(text);
}

/** The blocks of `text`; `hyperlinkFormat` turns each link into the client's link markup. */
export function parseSimpleHtml(text: string, hyperlinkFormat: string | undefined): HtmlBlock[] {
  if (!isHtml(text)) return [{ type: "P", align: undefined, text }];
  const blocks: HtmlBlock[] = [];
  let current: { type: HtmlBlockType; align: string | undefined; text: string } | undefined;
  let link: { href: string; text: string } | undefined;
  const append = (value: string) => {
    if (link) { link.text += value; return; }
    current ??= { type: "P", align: undefined, text: "" };
    current.text += value;
  };
  const close = () => {
    if (current && current.text.trim()) blocks.push({ ...current, text: current.text.trim() });
    current = undefined;
  };

  const tag = /<\s*(\/?)\s*([a-z0-9]+)([^>]*)>/gi;
  let last = 0;
  for (let match = tag.exec(text); match; match = tag.exec(text)) {
    // Line breaks in the source are spaces; whitespace runs are one space, as in HTML.
    const between = decodeEntities(text.slice(last, match.index).replace(/\s+/g, " "));
    if (between.trim() || (current && between)) append(between);
    last = tag.lastIndex;
    const closing = match[1] === "/";
    const name = match[2]!.toUpperCase();
    const attributes = match[3] ?? "";
    if (name === "P" || name === "H1" || name === "H2" || name === "H3") {
      close();
      if (!closing) current = { type: name, align: attribute(attributes, "align")?.toUpperCase(), text: "" };
    } else if (name === "BR") {
      append("|n");
    } else if (name === "A") {
      if (!closing) link = { href: attribute(attributes, "href") ?? "", text: "" };
      else if (link) {
        const done = link;
        link = undefined;
        append(hyperlinkFormat ? formatHyperlink(hyperlinkFormat, done.href, done.text) : done.text);
      }
    } else if (name === "BODY" || name === "HTML") {
      if (closing) close();
    }
    // Other tags (img and anything unknown) show nothing.
  }
  const rest = decodeEntities(text.slice(last).replace(/\s+/g, " "));
  if (rest.trim()) append(rest);
  close();
  return blocks;
}
