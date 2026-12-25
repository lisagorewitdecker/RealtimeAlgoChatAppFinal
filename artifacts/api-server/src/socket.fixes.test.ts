import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { io as connectSocket, type Socket as ClientSocket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const socketState = vi.hoisted(() => {
  function makeTable(name: string, columns: string[]) {
    const table: Record<string, any> = { __table: name };
    for (const column of columns) {
      table[column] = { __table: name, __column: column };
    }
    return table;
  }

  const tables = {
    messagesTable: makeTable("messages", [
      "id", "roomId", "userId", "username", "ciphertext", "nonce", "type",
      "systemContent", "timestampMs", "deletedAt",
    ]),
    roomBansTable: makeTable("roomBans", ["id", "roomId", "userId", "expiresAt"]),
    roomKickCooldownsTable: makeTable("roomKickCooldowns", ["roomId", "userId", "expiresAt"]),
    roomKeyEnvelopesTable: makeTable("roomKeyEnvelopes", [
      "roomId", "userId", "ciphertext", "nonce", "senderPublicKey",
    ]),
    roomMembersTable: makeTable("roomMembers", ["roomId", "userId"]),
    roomsTable: makeTable("rooms", ["id", "name", "createdBy", "createdAt", "isActive"]),
    userProfilesTable: makeTable("userProfiles", ["userId", "publicKey"]),
  };
  const records: Record<string, Array<Record<string, any>>> = {
    messages: [],
    roomBans: [],
    roomKickCooldowns: [],
    roomKeyEnvelopes: [],
    roomMembers: [],
    rooms: [],
    userProfiles: [],
  };
  const state: any = {
    tables,
    records,
    admins: new Set<string>(),
    failMessageType: null as string | null,
    failRoomUpdate: false,
    report: vi.fn(),
  };

  function matches(row: Record<string, any>, condition: any): boolean {
    if (!condition) return true;
    if (condition.kind === "and") return condition.conditions.every((part: any) => matches(row, part));
    if (condition.kind === "or") return condition.conditions.some((part: any) => matches(row, part));
    const value = row[condition.column?.__column];
    if (condition.kind === "eq") return value === condition.value;
    if (condition.kind === "isNull") return value == null;
    if (condition.kind === "gt") return value > condition.value;
    return true;
  }

  function project(row: Record<string, any>, selection: Record<string, any> | undefined) {
    if (!selection) return row;
    return Object.fromEntries(
      Object.entries(selection).map(([key, column]) => [key, row[column?.__column]]),
    );
  }

  const db = {
    select(selection?: Record<string, any>) {
      let tableName = "";
      let condition: any;
      let maxRows: number | undefined;
      const read = () => {
        const selected = records[tableName].filter((row) => matches(row, condition));
        return selected.slice(0, maxRows).map((row) => project(row, selection));
      };
      const query: any = {
        from(table: { __table: string }) {
          tableName = table.__table;
          return query;
        },
        where(value: any) {
          condition = value;
          return query;
        },
        orderBy() {
          return query;
        },
        limit(count: number) {
          maxRows = count;
          return Promise.resolve(read());
        },
        then(resolve: (value: any) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve(read()).then(resolve, reject);
        },
      };
      return query;
    },
    insert(table: { __table: string }) {
      let value: Record<string, any>;
      let executed = false;
      const execute = () => {
        if (executed) return;
        executed = true;
        if (table.__table === "messages" && state.failMessageType === value.type) {
          throw new Error("message insert failed");
        }
        const row = { ...value };
        if (table.__table === "rooms") {
          row.createdAt ??= new Date();
          row.isActive ??= true;
        }
        records[table.__table].push(row);
      };
      const mutation: any = {
        values(nextValue: Record<string, any>) {
          value = nextValue;
          return mutation;
        },
        onConflictDoNothing() {
          return mutation;
        },
        onConflictDoUpdate() {
          return mutation;
        },
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve().then(execute).then(resolve, reject);
        },
      };
      return mutation;
    },
    update(table: { __table: string }) {
      let changes: Record<string, any>;
      return {
        set(nextChanges: Record<string, any>) {
          changes = nextChanges;
          return this;
        },
        where(condition: any) {
          return Promise.resolve().then(() => {
            if (table.__table === "rooms" && state.failRoomUpdate) {
              throw new Error("room update failed");
            }
            for (const row of records[table.__table]) {
              if (matches(row, condition)) Object.assign(row, changes);
            }
          });
        },
      };
    },
  };

  state.db = db;
  return state;
});

vi.mock("@workspace/db", () => ({ db: socketState.db, ...socketState.tables }));
vi.mock("drizzle-orm", () => ({
  and: (...conditions: unknown[]) => ({ kind: "and", conditions }),
  asc: vi.fn(),
  desc: vi.fn(),
  eq: (column: unknown, value: unknown) => ({ kind: "eq", column, value }),
  gt: (column: unknown, value: unknown) => ({ kind: "gt", column, value }),
  isNull: (column: unknown) => ({ kind: "isNull", column }),
  or: (...conditions: unknown[]) => ({ kind: "or", conditions }),
}));
vi.mock("@clerk/express", () => ({
  verifyToken: vi.fn(async (token: string) => ({ sub: token })),
}));
vi.mock("./lib/accountAccess", () => ({
  getAccountAccess: vi.fn(async () => ({ allowed: true })),
  isAdmin: vi.fn(async (userId: string) => socketState.admins.has(userId)),
}));
vi.mock("./lib/accountProfile", () => ({
  getAccountProfile: vi.fn(async (userId: string) => ({ username: userId, avatarEmoji: "🧑‍💻" })),
}));
vi.mock("./lib/origins", () => ({ isAllowedOrigin: vi.fn(() => true) }));
vi.mock("./lib/roomAccess", () => ({ verifyRoomAccessCapability: vi.fn(() => null) }));
vi.mock("./lib/sandboxAssistant", () => ({ streamSandboxAssistant: vi.fn() }));
vi.mock("./lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("./lib/socketMonitoring", () => ({
  recordSocketAuthFailure: vi.fn(),
  recordSocketDisconnect: vi.fn(),
  reportSocketHandlerError: socketState.report,
}));

import { closeRoom, setupSocketIO } from "./socket.js";

let httpServer: ReturnType<typeof createServer>;
let socketServer: ReturnType<typeof setupSocketIO>;
let clients: ClientSocket[];
let socketUrl: string;

beforeEach(async () => {
  for (const rows of Object.values(socketState.records) as any[][]) rows.length = 0;
  socketState.admins.clear();
  socketState.failMessageType = null;
  socketState.failRoomUpdate = false;
  socketState.report.mockClear();
  clients = [];
  httpServer = createServer();
  socketServer = setupSocketIO(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address() as AddressInfo;
  socketUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  for (const client of clients) client.disconnect();
  await new Promise<void>((resolve) => socketServer.close(() => resolve()));
});

function waitForEvent(socket: ClientSocket, event: string, timeoutMs = 3000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    (socket as any).once(event, (value: unknown) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

async function connectUser(userId: string): Promise<ClientSocket> {
  const client = connectSocket(socketUrl, {
    auth: { token: userId },
    path: "/api/socket.io",
    reconnection: false,
    transports: ["websocket"],
  });
  clients.push(client);
  await waitForEvent(client, "connect");
  return client;
}

async function joinRoom(client: ClientSocket, roomId: string) {
  const joined = waitForEvent(client, "room-joined");
  client.emit("join-room", { roomId, roomName: roomId });
  return joined;
}

async function waitUntil(check: () => boolean) {
  const deadline = Date.now() + 1000;
  while (!check() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(check()).toBe(true);
}

describe("socket message persistence failures", () => {
  it("persists before broadcasting, rejects failed writes without phantom history, and keeps serving", async () => {
    const sender = await connectUser("sender");
    await joinRoom(sender, "msg-room");
    const recipient = await connectUser("recipient");
    await joinRoom(recipient, "msg-room");

    let receivedMessages = 0;
    recipient.on("message", () => receivedMessages++);
    const failedCiphertext = Buffer.alloc(17, 1).toString("base64");
    const nonce = Buffer.alloc(24, 2).toString("base64");
    socketState.failMessageType = "text";
    const failure = waitForEvent(sender, "error");
    sender.emit("message", { roomId: "msg-room", ciphertext: failedCiphertext, nonce });
    await expect(failure).resolves.toMatchObject({ code: "MESSAGE_SEND_FAILED" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(receivedMessages).toBe(0);
    expect(socketState.records.messages.some((message: any) => message.ciphertext === failedCiphertext)).toBe(false);
    expect(socketState.report).toHaveBeenCalledWith(
      "message",
      expect.any(Error),
      expect.objectContaining({ userId: "sender" }),
    );

    socketState.failMessageType = null;
    const lateJoiner = await connectUser("late-joiner");
    const history = await joinRoom(lateJoiner, "msg-room");
    expect(history.messages.some((message: any) => message.ciphertext === failedCiphertext)).toBe(false);

    const delivered = waitForEvent(recipient, "message");
    sender.emit("message", {
      roomId: "msg-room",
      ciphertext: Buffer.alloc(17, 3).toString("base64"),
      nonce,
    });
    const message = await delivered;
    expect(socketState.records.messages.some((row: any) => row.id === message.id)).toBe(true);
  });

  it("reports system-message persistence failures without rejecting the join handler", async () => {
    socketState.failMessageType = "system";
    const client = await connectUser("system-user");

    await expect(joinRoom(client, "system-room")).resolves.toMatchObject({
      roomId: "system-room",
    });
    await waitUntil(() =>
      socketState.report.mock.calls.some((call: any[]) => call[0] === "system-message-persist"),
    );
    expect(socketState.report).toHaveBeenCalledWith(
      "system-message-persist",
      expect.any(Error),
    );
    socketState.failMessageType = null;
  });
});

describe("socket room closure authorization and failure handling", () => {
  it("reports canClose accurately, denies participants, and permits admins and creators", async () => {
    const creator = await connectUser("creator");
    await expect(joinRoom(creator, "creator-room")).resolves.toMatchObject({
      isRoomCreator: true,
      canClose: true,
    });

    const participant = await connectUser("participant");
    await expect(joinRoom(participant, "creator-room")).resolves.toMatchObject({
      isRoomCreator: false,
      canClose: false,
    });
    const denied = waitForEvent(participant, "error");
    participant.emit("close-room", { roomId: "creator-room" });
    await expect(denied).resolves.toMatchObject({ code: "ROOM_CLOSE_FORBIDDEN" });
    expect(socketState.records.rooms.find((room: any) => room.id === "creator-room")?.isActive).toBe(true);

    socketState.admins.add("moderator");
    const moderator = await connectUser("moderator");
    await expect(joinRoom(moderator, "creator-room")).resolves.toMatchObject({
      isRoomCreator: false,
      canClose: true,
    });

    socketState.failRoomUpdate = true;
    const closeFailure = waitForEvent(moderator, "error");
    moderator.emit("close-room", { roomId: "creator-room" });
    await expect(closeFailure).resolves.toMatchObject({ code: "ROOM_CLOSE_FAILED" });
    expect(socketState.report).toHaveBeenCalledWith(
      "close-room",
      expect.any(Error),
      expect.objectContaining({ userId: "moderator" }),
    );
    socketState.failRoomUpdate = false;

    const closed = waitForEvent(moderator, "room-closed");
    moderator.emit("close-room", { roomId: "creator-room" });
    await expect(closed).resolves.toMatchObject({ roomId: "creator-room" });
    expect(socketState.records.rooms.find((room: any) => room.id === "creator-room")?.isActive).toBe(false);

    const secondCreator = await connectUser("second-creator");
    await expect(joinRoom(secondCreator, "owner-room")).resolves.toMatchObject({ canClose: true });
    const ownerClosed = waitForEvent(secondCreator, "room-closed");
    secondCreator.emit("close-room", { roomId: "owner-room" });
    await expect(ownerClosed).resolves.toMatchObject({ roomId: "owner-room" });
  });

  it("returns forbidden, room-not-found, and already-closed from closeRoom", async () => {
    socketState.records.rooms.push(
      { id: "direct-open", createdBy: "owner", isActive: true },
      { id: "direct-closed", createdBy: "owner", isActive: false },
    );

    await expect(closeRoom("missing-room", "owner")).resolves.toBe("room-not-found");
    await expect(closeRoom("direct-closed", "owner")).resolves.toBe("already-closed");
    await expect(closeRoom("direct-open", "former-participant")).resolves.toBe("forbidden");
    expect(socketState.records.rooms.find((room: any) => room.id === "direct-open")?.isActive).toBe(true);
  });
});