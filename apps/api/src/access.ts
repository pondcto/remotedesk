import { and, eq, isNull } from "drizzle-orm";
import { FULL_PERMISSIONS, type Permissions } from "@remotemorrow/protocol";
import { schema, type Db } from "./db/index.ts";

export type User = typeof schema.users.$inferSelect;
export type Device = typeof schema.devices.$inferSelect;
export interface DeviceAccess { device: Device; relation: "owner" | "admin" | "shared"; permissions: Permissions; ownerName: string }

/** The single answer to "which computers may this user reach?": their own, plus those shared with them. Admins reach all. */
export async function accessibleDevices(db: Db, user: User, deviceId?: string): Promise<DeviceAccess[]> {
  const only = deviceId ? eq(schema.devices.id, deviceId) : undefined;
  const own = await db.select().from(schema.devices).where(and(eq(schema.devices.ownerId, user.id), only));
  const ownIds = new Set(own.map((d) => d.id));
  const result: DeviceAccess[] = own.map((device) => ({ device, relation: "owner", permissions: FULL_PERMISSIONS, ownerName: user.name }));
  if (user.role === "admin") {
    const others = await db.select({ device: schema.devices, ownerName: schema.users.name })
      .from(schema.devices)
      .innerJoin(schema.users, eq(schema.users.id, schema.devices.ownerId))
      .where(and(isNull(schema.users.disabledAt), only));
    for (const row of others) if (!ownIds.has(row.device.id)) result.push({ ...row, relation: "admin", permissions: FULL_PERMISSIONS, ownerName: row.ownerName });
  }
  const shared = await db.select({ device: schema.devices, permissions: schema.shares.permissions, ownerName: schema.users.name })
    .from(schema.shares)
    .innerJoin(schema.devices, eq(schema.devices.id, schema.shares.deviceId))
    .innerJoin(schema.users, eq(schema.users.id, schema.devices.ownerId))
    .where(and(eq(schema.shares.userId, user.id), isNull(schema.users.disabledAt), only));
  result.push(...shared.filter((s) => !ownIds.has(s.device.id)).map((s) => ({ ...s, relation: "shared" as const })));
  return result.sort((a, b) => a.device.name.localeCompare(b.device.name));
}

/** Everyone who should see this device's status change. */
export async function deviceAudience(db: Db, deviceId: string): Promise<Set<string>> {
  const owner = db.select({ id: schema.devices.ownerId }).from(schema.devices).where(eq(schema.devices.id, deviceId));
  const shared = db.select({ id: schema.shares.userId }).from(schema.shares).where(eq(schema.shares.deviceId, deviceId));
  const admins = db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.role, "admin"), isNull(schema.users.disabledAt)));
  return new Set([...(await owner), ...(await shared), ...(await admins)].map((r) => r.id));
}
