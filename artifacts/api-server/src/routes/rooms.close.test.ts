import { createServer } from "node:http";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  userId: "member" as string | null,
  room: { createdBy: "owner" } as { createdBy: string } | null,
  isAdmin: false,
  failDb: false,
  closeResult: "ok" as string,
  closeRoom: vi.fn(),
  isAdminCheck: vi.fn(),
  requireAuthorizedUser: vi.fn(),
}));

vi.mock("@workspace/db", () => {
  const roomsTable = { id: { name: "id" }, createdBy: { name: "createdBy" } };
  const db = {
    select: vi.fn(() => {
      const query = {
        from: () => query,
        where: () => query,
        limit: async () => {
          if (routeMocks.failDb) throw new Error("database unavailable");
          return routeMocks.room ? [routeMocks.room] : [];
        },
      };
      return query;
    }),
  };
  return { db, roomsTable };
});

vi.mock("drizzle-orm", () => ({ eq: vi.fn((column, value) => ({ column, value })) }));
vi.mock("../lib/requireAccountAccess", () => ({
  requireAuthorizedUser: routeMocks.requireAuthorizedUser,
}));
vi.mock("../lib/accountAccess", () => ({ isAdmin: routeMocks.isAdminCheck }));
vi.mock("../lib/accountProfile", () => ({ getAccountProfile: vi.fn() }));
vi.mock("../lib/roomAccess", () => ({ createRoomAccessCapability: vi.fn() }));
vi.mock("../socket", () => ({
  closeRoom: routeMocks.closeRoom,
  getRooms: vi.fn(),
}));
vi.mock("./roomDocuments", () => ({
  buildCallHtml: vi.fn(),
  buildSandboxHtmlWithAssistant: vi.fn(),
}));

import router from "./rooms.js";

const app = express();
app.use("/rooms", router);
const server = createServer(app);
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("server did not bind");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  routeMocks.userId = "member";
  routeMocks.room = { createdBy: "owner" };
  routeMocks.isAdmin = false;
  routeMocks.failDb = false;
  routeMocks.closeResult = "ok";
  routeMocks.requireAuthorizedUser.mockImplementation(async () => routeMocks.userId);
  routeMocks.isAdminCheck.mockImplementation(async () => routeMocks.isAdmin);
  routeMocks.closeRoom.mockImplementation(async () => routeMocks.closeResult);
});

async function postClose(roomId: string) {
  const response = await fetch(`${baseUrl}/rooms/${roomId}/close`, { method: "POST" });
  const body = (await response.json()) as { error?: string; ok?: boolean };
  return { response, body };
}

describe("POST /rooms/:roomId/close", () => {
  it("rejects a non-creator who is not an administrator", async () => {
    const { response, body } = await postClose("room-123");

    expect(response.status).toBe(403);
    expect(body.error).toContain("creator or administrator");
    expect(routeMocks.closeRoom).not.toHaveBeenCalled();
  });

  it("allows the room creator to close the room", async () => {
    routeMocks.userId = "owner";

    const { response, body } = await postClose("room-123");

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(routeMocks.closeRoom).toHaveBeenCalledWith("room-123", "owner");
  });

  it("allows an administrator who is not the creator", async () => {
    routeMocks.isAdmin = true;

    const { response, body } = await postClose("room-123");

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(routeMocks.closeRoom).toHaveBeenCalledWith("room-123", "member");
  });

  it("returns 400 for an invalid room id", async () => {
    const { response } = await postClose("bad!");

    expect(response.status).toBe(400);
    expect(routeMocks.closeRoom).not.toHaveBeenCalled();
  });

  it("returns 404 when the room does not exist", async () => {
    routeMocks.room = null;

    const { response } = await postClose("room-123");

    expect(response.status).toBe(404);
    expect(routeMocks.closeRoom).not.toHaveBeenCalled();
  });

  it("returns 409 when the room is already closed", async () => {
    routeMocks.userId = "owner";
    routeMocks.closeResult = "already-closed";

    const { response } = await postClose("room-123");

    expect(response.status).toBe(409);
  });

  it("returns a generic 500 when the room lookup fails", async () => {
    routeMocks.failDb = true;

    const { response, body } = await postClose("room-123");

    expect(response.status).toBe(500);
    expect(body).toEqual({ error: "Unable to close room." });
  });
});