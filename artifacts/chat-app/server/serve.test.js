const { resolveStaticPath, createStaticServer } = require("./serve");
const net = require("node:net");
const fs = require("fs");
const path = require("path");

function sendRawRequest(port, request) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(port, "127.0.0.1");
    let response = "";
    socket.setTimeout(3000, () => {
      socket.destroy();
      reject(new Error("request timed out"));
    });
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      response += chunk.toString();
    });
    socket.on("close", () => resolve(response));
    socket.on("connect", () => socket.write(request));
  });
}

describe("static file path resolution", () => {
  it("keeps normal asset paths inside the static build directory", () => {
    const result = resolveStaticPath("/assets/app.js");

    expect(result).toEqual({ pathKey: "/assets/app.js" });
  });

  it.each([
    "/../app.json",
    "/%2e%2e/app.json",
    "/assets/../../server/serve.js",
  ])("rejects traversal path %s", (candidate) => {
    expect(resolveStaticPath(candidate)).toEqual({ error: 403 });
  });

  it("rejects malformed URL encoding", () => {
    expect(resolveStaticPath("/%E0%A4%A")).toEqual({ error: 400 });
  });

  it("keeps the owner copyright footer dynamic", () => {
    const template = fs.readFileSync(
      path.join(__dirname, "templates", "landing-page.html"),
      "utf8",
    );

    expect(template).toContain("© <span id=\"copyright-year\"></span> Lisa M Gorewit-Decker");
    expect(template).toContain("new Date().getFullYear()");
  });
});

describe("static server request handling", () => {
  it("returns 400 for a malformed Host and remains healthy", async () => {
    const server = createStaticServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
      const malformedResponse = await sendRawRequest(
        port,
        "GET /status HTTP/1.1\r\nHost: [bad\r\nConnection: close\r\n\r\n",
      );
      expect(malformedResponse).toMatch(/^HTTP\/1\.1 400\b/);

      const healthyResponse = await sendRawRequest(
        port,
        "GET /status HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
      );
      expect(healthyResponse).toMatch(/^HTTP\/1\.1 200\b/);
      expect(healthyResponse).toContain('{"status":"ok"}');
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });
});

describe("the images the landing page asks this server for", () => {
  // The server hands out whatever scripts/build.js wrote, and the build writes
  // the root of that output from public/. So an image the page names is only
  // ever answered if it is a file in there: anything else is a 404 in a
  // browser — a missing favicon, a missing touch icon, or a social card that
  // does not render when the page is shared.
  const template = fs.readFileSync(
    path.join(__dirname, "templates", "landing-page.html"),
    "utf8",
  );
  const referenced = [
    ...new Set(
      [
        ...template.matchAll(
          /BASE_URL_PLACEHOLDER\/([\w.-]+\.(?:png|ico|svg|jpe?g|webp))/g,
        ),
      ].map((match) => match[1]),
    ),
  ].sort();

  it("names images at all, so the checks below measure something", () => {
    expect(referenced.length).toBeGreaterThan(0);
  });

  it.each(referenced)("publishes %s", (file) => {
    expect(fs.existsSync(path.join(__dirname, "..", "public", file))).toBe(true);
  });
});