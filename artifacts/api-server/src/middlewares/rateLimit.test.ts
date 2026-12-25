import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { aiRateLimit, apiRateLimit, webhookRateLimit } from "./rateLimit";

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (!server) return resolve();
    server.close(() => resolve());
  });
  server = undefined;
});

async function start(limiter: express.RequestHandler): Promise<string> {
  const app = express();
  app.use(limiter);
  app.get("/", (_req, res) => {
    res.json({ ok: true });
  });
  server = createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/`;
}

describe("route rate limits", () => {
  it("lets requests through up to the AI limit, then answers 429 with JSON", async () => {
    const url = await start(aiRateLimit);

    for (let request = 0; request < 20; request += 1) {
      const response = await fetch(url);
      expect(response.status).toBe(200);
    }

    const limited = await fetch(url);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("ratelimit-policy")).toContain("20");
    expect(await limited.json()).toEqual({
      error: "Too many requests. Please try again shortly.",
    });
  });

  it("advertises the general API and webhook limits", async () => {
    const apiUrl = await start(apiRateLimit);
    const apiResponse = await fetch(apiUrl);
    expect(apiResponse.status).toBe(200);
    expect(apiResponse.headers.get("ratelimit-policy")).toContain("300");
    await new Promise<void>((resolve) => server!.close(() => resolve()));

    const webhookUrl = await start(webhookRateLimit);
    const webhookResponse = await fetch(webhookUrl);
    expect(webhookResponse.status).toBe(200);
    expect(webhookResponse.headers.get("ratelimit-policy")).toContain("600");
  });
});
