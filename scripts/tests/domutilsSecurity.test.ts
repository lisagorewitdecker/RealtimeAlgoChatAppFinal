import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import test from "node:test";

type DomNode = {
  parent: DomNode | null;
  children: DomNode[];
  name?: string;
};
type ElementConstructor = new (
  name: string,
  attribs: Record<string, string>,
  children?: DomNode[],
) => DomNode;
type TextConstructor = new (data: string) => DomNode;

const chatAppRequire = createRequire(
  resolve(process.cwd(), "artifacts/chat-app/package.json"),
);
const svgRequire = createRequire(chatAppRequire.resolve("react-native-svg"));
const cssSelectRequire = createRequire(svgRequire.resolve("css-select"));
const domutilsRequire = createRequire(cssSelectRequire.resolve("domutils"));
const domhandlerRequire = createRequire(cssSelectRequire.resolve("domhandler"));
const cssSelect = cssSelectRequire("css-select") as {
  default: (query: string, nodes: DomNode[]) => DomNode[];
};
const domutils = domutilsRequire("domutils") as {
  textContent: (node: DomNode | DomNode[]) => string;
  getText: (node: DomNode | DomNode[]) => string;
  innerText: (node: DomNode | DomNode[]) => string;
  findOne: (
    test: (node: DomNode) => boolean,
    nodes: DomNode[],
  ) => DomNode | null;
  existsOne: (test: (node: DomNode) => boolean, nodes: DomNode[]) => boolean;
  getElementById: (id: string, nodes: DomNode[]) => DomNode | null;
  removeSubsets: (nodes: DomNode[]) => DomNode[];
  compareDocumentPosition: (a: DomNode, b: DomNode) => number;
  uniqueSort: (nodes: DomNode[]) => DomNode[];
  getFeed: (nodes: DomNode[]) => { items: { media: unknown[] }[] } | null;
};
const { Element, Text } = domhandlerRequire("domhandler") as {
  Element: ElementConstructor;
  Text: TextConstructor;
};

const DEPTH = 100_000;

function append(parent: DomNode, child: DomNode): DomNode {
  child.parent = parent;
  parent.children.push(child);
  return child;
}

function deepChain(depth: number): { root: DomNode; leaf: DomNode } {
  const root = new Element("div", {}, []);
  let leaf = root;
  for (let level = 0; level < depth; level += 1) {
    leaf = append(leaf, new Element("div", {}, []));
  }
  return { root, leaf };
}

test("react-native-svg resolves css-select 7 and domutils 4.1 or later", () => {
  const cssSelectPackagePath = resolve(
    dirname(cssSelectRequire.resolve("css-select")),
    "..",
    "package.json",
  );
  const { version: cssSelectVersion } = JSON.parse(
    readFileSync(cssSelectPackagePath, "utf8"),
  ) as { version: string };
  assert.match(cssSelectVersion, /^7\./);

  const packageJsonPath = resolve(
    dirname(domutilsRequire.resolve("domutils")),
    "..",
    "package.json",
  );
  const { version } = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    version: string;
  };

  const [major, minor] = version.split(".").map(Number);
  assert.ok(
    major > 4 || (major === 4 && minor! >= 1),
    `domutils ${version} is vulnerable`,
  );
});

test("css-select's default export works through CommonJS require(esm)", () => {
  const target = new Element("span", { class: "target" }, [new Text("ok")]);
  const root = new Element("div", {}, [target]);

  assert.equal(typeof cssSelect.default, "function");
  assert.deepEqual(cssSelect.default(".target", [root]), [target]);
});

test("text extraction does not overflow on deeply nested documents (GHSA-f3vc-4w2g-4762)", () => {
  const { root, leaf } = deepChain(DEPTH);
  append(leaf, new Text("deep"));

  assert.equal(domutils.textContent(root), "deep");
  assert.equal(domutils.getText(root), "deep");
  assert.equal(domutils.innerText(root), "deep");
});

test("findOne, existsOne and getElementById do not overflow (GHSA-5pwf-qwq7-cwxj)", () => {
  const { root, leaf } = deepChain(DEPTH);
  const target = append(leaf, new Element("p", { id: "target" }, []));

  assert.equal(domutils.findOne((node) => node === target, [root]), target);
  assert.equal(domutils.existsOne((node) => node === target, [root]), true);
  assert.equal(domutils.getElementById("target", [root]), target);
  assert.equal(domutils.findOne(() => false, [root]), null);
});

test("find and findAll keep document order with a constant-time stack (GHSA-qx47-vpjg-465w)", () => {
  const first = new Element("a", {}, []);
  const nested = new Element("b", {}, []);
  const wrapper = new Element("div", {}, []);
  append(wrapper, nested);
  const last = new Element("c", {}, []);
  const root = new Element("root", {}, []);
  append(root, first);
  append(root, wrapper);
  append(root, last);

  assert.deepEqual(
    cssSelect.default("a, b, c", [root]).map((node) => node.name),
    ["a", "b", "c"],
  );
});

test("removeSubsets handles wide and deep inputs in linear time (GHSA-42h4-gpjh-8xhf)", () => {
  const { root, leaf } = deepChain(DEPTH);
  const siblings: DomNode[] = [];
  for (let index = 0; index < 20_000; index += 1) {
    siblings.push(append(leaf, new Element("span", {}, [])));
  }
  const started = Date.now();
  const kept = domutils.removeSubsets([...siblings, root, ...siblings]);

  assert.deepEqual(kept, [root]);
  assert.ok(Date.now() - started < 5_000);
});

test("compareDocumentPosition and uniqueSort handle deep nodes (GHSA-pvqx-4ghw-x6gp)", () => {
  const { root, leaf } = deepChain(DEPTH);
  const before = append(leaf, new Element("i", {}, []));
  const after = append(leaf, new Element("b", {}, []));

  assert.equal(domutils.compareDocumentPosition(before, after), 2);
  assert.equal(domutils.compareDocumentPosition(root, before), 2 | 8);
  assert.deepEqual(domutils.uniqueSort([after, before, after]), [before, after]);
});

test("getFeed ignores items nested inside other items (GHSA-67qx-9g9r-35qr)", () => {
  const media = () => new Element("media:content", { url: "x" }, []);
  const outer = new Element("item", {}, []);
  append(outer, media());
  const inner = append(outer, new Element("item", {}, []));
  append(inner, media());
  const channel = new Element("channel", {}, []);
  append(channel, outer);
  const rss = new Element("rss", {}, []);
  append(rss, channel);

  const feed = domutils.getFeed([rss]);

  assert.equal(feed?.items.length, 1);
});
