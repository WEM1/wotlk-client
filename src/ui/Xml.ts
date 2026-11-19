// A small XML parser for the client's interface files (GlueXML/FrameXML). It runs the same in the
// browser and in Node, keeps line numbers for error messages, and handles exactly what those files
// use: elements, attributes, text, comments, CDATA, the predefined and numeric entities, and the
// `<?xml?>` prolog. Namespace prefixes are kept as part of the name.

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: readonly XmlElement[];
  /** The element's own text (CDATA included), concatenated; script bodies live here. */
  readonly text: string;
  /** 1-based line of the opening tag. */
  readonly line: number;
}

export class XmlError extends Error {
  override name = "XmlError";
}

const NAME = /[A-Za-z_:][-A-Za-z0-9_:.]*/y;
const SPACE = /\s*/y;

function decodeEntities(text: string, line: number, file: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z]+);/g, (whole, entity: string) => {
    if (entity.startsWith("#x")) return String.fromCodePoint(parseInt(entity.slice(2), 16));
    if (entity.startsWith("#")) return String.fromCodePoint(parseInt(entity.slice(1), 10));
    switch (entity) {
      case "lt": return "<";
      case "gt": return ">";
      case "amp": return "&";
      case "quot": return "\"";
      case "apos": return "'";
      default: throw new XmlError(`${file}:${line}: unknown entity ${whole}`);
    }
  });
}

interface Building {
  name: string;
  attributes: Map<string, string>;
  children: XmlElement[];
  text: string;
  line: number;
}

/** Parses one document and answers its root element. `file` names it in error messages. */
export function parseXml(source: string, file = "<xml>"): XmlElement {
  let at = 0;
  let line = 1;
  const stack: Building[] = [];
  let root: XmlElement | undefined;
  const fail = (message: string): never => { throw new XmlError(`${file}:${line}: ${message}`); };
  const advance = (to: number) => {
    for (let index = at; index < to; index++) if (source.charCodeAt(index) === 10) line++;
    at = to;
  };
  const skipSpace = () => {
    SPACE.lastIndex = at;
    SPACE.exec(source);
    advance(SPACE.lastIndex);
  };
  const readName = (): string => {
    NAME.lastIndex = at;
    const match = NAME.exec(source);
    if (!match) fail(`expected a name at "${source.slice(at, at + 12)}"`);
    advance(NAME.lastIndex);
    return match![0];
  };

  // A byte order mark is not content.
  if (source.charCodeAt(0) === 0xfeff) at = 1;
  while (at < source.length) {
    const lt = source.indexOf("<", at);
    const textEnd = lt < 0 ? source.length : lt;
    if (textEnd > at) {
      const text = source.slice(at, textEnd);
      const parent = stack.at(-1);
      if (parent) parent.text += decodeEntities(text, line, file);
      else if (text.trim()) fail("text outside the root element");
      advance(textEnd);
    }
    if (lt < 0) break;

    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      if (end < 0) fail("unterminated comment");
      advance(end + 3);
    } else if (source.startsWith("<![CDATA[", at)) {
      const end = source.indexOf("]]>", at + 9);
      if (end < 0) fail("unterminated CDATA section");
      const parent = stack.at(-1) ?? fail("CDATA outside the root element");
      parent.text += source.slice(at + 9, end);
      advance(end + 3);
    } else if (source.startsWith("<?", at)) {
      const end = source.indexOf("?>", at + 2);
      if (end < 0) fail("unterminated processing instruction");
      advance(end + 2);
    } else if (source.startsWith("<!", at)) {
      const end = source.indexOf(">", at + 2);
      if (end < 0) fail("unterminated declaration");
      advance(end + 1);
    } else if (source.startsWith("</", at)) {
      advance(at + 2);
      const name = readName();
      skipSpace();
      if (source[at] !== ">") fail(`expected ">" after </${name}`);
      advance(at + 1);
      const open = stack.pop() ?? fail(`unexpected </${name}>`);
      if (open.name !== name) fail(`</${name}> closes <${open.name}> from line ${open.line}`);
      const element: XmlElement = { name: open.name, attributes: open.attributes, children: open.children, text: open.text, line: open.line };
      const parent = stack.at(-1);
      if (parent) parent.children.push(element);
      else if (root) fail("a second root element");
      else root = element;
    } else {
      const startLine = line;
      advance(at + 1);
      const name = readName();
      const attributes = new Map<string, string>();
      while (true) {
        skipSpace();
        if (source.startsWith("/>", at) || source[at] === ">") break;
        if (at >= source.length) fail(`unterminated <${name}>`);
        const attribute = readName();
        skipSpace();
        if (source[at] !== "=") fail(`attribute ${attribute} of <${name}> has no value`);
        advance(at + 1);
        skipSpace();
        const quote = source[at];
        if (quote !== "\"" && quote !== "'") fail(`attribute ${attribute} of <${name}> is not quoted`);
        const end = source.indexOf(quote!, at + 1);
        if (end < 0) fail(`unterminated value of ${attribute}`);
        const valueLine = line;
        const value = source.slice(at + 1, end);
        advance(end + 1);
        if (attributes.has(attribute)) fail(`duplicate attribute ${attribute} on <${name}>`);
        attributes.set(attribute, decodeEntities(value, valueLine, file));
      }
      const selfClosing = source.startsWith("/>", at);
      advance(at + (selfClosing ? 2 : 1));
      const building: Building = { name, attributes, children: [], text: "", line: startLine };
      if (selfClosing) {
        const element: XmlElement = { name, attributes, children: [], text: "", line: startLine };
        const parent = stack.at(-1);
        if (parent) parent.children.push(element);
        else if (root) fail("a second root element");
        else root = element;
      } else stack.push(building);
    }
  }
  if (stack.length > 0) fail(`<${stack.at(-1)!.name}> from line ${stack.at(-1)!.line} is not closed`);
  return root ?? fail("no root element");
}

/** The element and attribute names the client's schema (Interface\FrameXML\UI.xsd) defines, by lower case. */
export interface XmlSchemaNames {
  readonly elements: ReadonlyMap<string, string>;
  readonly attributes: ReadonlyMap<string, string>;
}

export function parseSchemaNames(xsd: string): XmlSchemaNames {
  const collect = (kind: string) => {
    const names = new Map<string, string>();
    for (const match of xsd.matchAll(new RegExp(`<xs:${kind}\\s+name="([^"]+)"`, "g"))) names.set(match[1]!.toLowerCase(), match[1]!);
    return names;
  };
  return { elements: collect("element"), attributes: collect("attribute") };
}

/**
 * The tree with the schema's spelling of every element and attribute name. The client reads its
 * XML without regard to case (FrameXML writes `<Fontstring>` in places); names the schema does not
 * know stay as written.
 */
export function withSchemaNames(element: XmlElement, schema: XmlSchemaNames): XmlElement {
  const attributes = new Map<string, string>();
  for (const [name, value] of element.attributes) attributes.set(schema.attributes.get(name.toLowerCase()) ?? name, value);
  return {
    name: schema.elements.get(element.name.toLowerCase()) ?? element.name,
    attributes,
    children: element.children.map((child) => withSchemaNames(child, schema)),
    text: element.text,
    line: element.line,
  };
}
