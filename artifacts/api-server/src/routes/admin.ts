/**
 * Admin-only routes for room management.
 *
 * All routes require the caller to be a moderator: either listed in the
 * ADMIN_USER_IDS environment variable (comma-separated Clerk IDs) or
 * granted access from the moderation panel.
 */
import { Router } from "express";
import type { Request, Response } from "express";
import { requireAuth, type AuthRequest } from "../middlewares/requireAuth";
import { apiRateLimit } from "../middlewares/rateLimit";
import { isAdmin } from "../lib/accountAccess";
import { db } from "@workspace/db";
import { roomsTable, roomMembersTable, messagesTable, sandboxStatesTable, roomKeyEnvelopesTable, roomBansTable } from "@workspace/db";
import { eq, and, isNull, or, gt, count, max } from "drizzle-orm";
import { closeRoom } from "../socket";

const router = Router();
router.use(apiRateLimit);

async function requireAdmin(req: Request, res: Response): Promise<boolean> {
  const userId = (req as AuthRequest).userId;
  if (!(await isAdmin(userId))) {
    res.status(403).json({ error: "Admin access required" });
    return false;
  }
  return true;
}

/**
 * GET /api/admin/rooms
 * List all rooms with member counts and last-activity timestamps.
 */
router.get("/rooms", requireAuth, async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  const rooms = await db.select().from(roomsTable).orderBy(roomsTable.createdAt);

  // Batch: member counts and last message timestamps
  const memberCounts = await db
    .select({
      roomId: roomMembersTable.roomId,
      count: count(roomMembersTable.userId),
    })
    .from(roomMembersTable)
    .groupBy(roomMembersTable.roomId);

  const lastActivity = await db
    .select({
      roomId: messagesTable.roomId,
      lastAt: max(messagesTable.timestampMs),
    })
    .from(messagesTable)
    .where(isNull(messagesTable.deletedAt))
    .groupBy(messagesTable.roomId);

  const memberMap = new Map(memberCounts.map((r) => [r.roomId, Number(r.count)]));
  const activityMap = new Map(lastActivity.map((r) => [r.roomId, r.lastAt]));

  const result = rooms.map((r) => ({
    id: r.id,
    name: r.name,
    createdBy: r.createdBy,
    createdAt: r.createdAt.getTime(),
    isActive: r.isActive,
    memberCount: memberMap.get(r.id) ?? 0,
    lastActivityAt: activityMap.get(r.id) ?? null,
  }));

  res.json({ rooms: result });
});

/**
 * DELETE /api/admin/rooms/:roomId
 * Permanently deletes a room and all its messages, keys, and bans.
 * CASCADE on the DB schema handles child rows automatically.
 */
router.delete("/rooms/:roomId", requireAuth, async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  const { roomId } = req.params as { roomId: string };

  const [room] = await db
    .select({ id: roomsTable.id, name: roomsTable.name })
    .from(roomsTable)
    .where(eq(roomsTable.id, roomId));

  if (!room) {
    res.status(404).json({ error: "Room not found" });
    return;
  }

  await db.delete(roomsTable).where(eq(roomsTable.id, roomId));

  res.json({ ok: true, deleted: { id: room.id, name: room.name } });
});

/**
 * PATCH /api/admin/rooms/:roomId/close
 * Permanently closes a room without deleting its encrypted history.
 */
router.patch("/rooms/:roomId/close", requireAuth, async (req: Request, res: Response) => {
  if (!(await requireAdmin(req, res))) return;

  const { roomId } = req.params as { roomId: string };
  const result = await closeRoom(roomId, (req as AuthRequest).userId);
  if (result === "room-not-found") {
    res.status(404).json({ error: "Room not found" });
    return;
  }
  if (result === "already-closed") {
    res.status(409).json({ error: "Room is already closed" });
    return;
  }
  if (result !== "ok") {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  res.json({ ok: true });
});

export default router;
