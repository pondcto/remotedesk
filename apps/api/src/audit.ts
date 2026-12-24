import { and, eq } from "drizzle-orm";
import { schema, type Db } from "./db/index.ts";

type NewEvent = typeof schema.auditEvents.$inferInsert;

export class Audit {
  #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  async record(event: NewEvent): Promise<void> {
    await this.#db.insert(schema.auditEvents).values(event);
  }

  async setSessionDuration(sessionId: string, durationMs: number): Promise<void> {
    await this.#db.update(schema.auditEvents).set({ durationMs })
      .where(and(eq(schema.auditEvents.sessionId, sessionId), eq(schema.auditEvents.action, "Remote Control Started")));
  }
}
