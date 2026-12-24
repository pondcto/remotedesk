import { and, desc, eq, ilike, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { formatDuration } from "@remotemorrow/protocol";
import { requireAuth } from "../auth.ts";
import type { Ctx } from "../context.ts";
import { schema } from "../db/index.ts";
import { parse } from "../lib/http.ts";

const { auditEvents, remoteSessions } = schema;
type Event = typeof auditEvents.$inferSelect;
const PAGE = 50;
const EXPORT_LIMIT = 10_000;
const PDF_LIMIT = 2_000;

const Query = z.object({ page: z.coerce.number().int().min(0).max(10_000).default(0), q: z.string().trim().max(100).default("") });
const COLUMNS = ["Timestamp (UTC)", "Device", "User", "Action", "Detail", "Duration", "IP Address", "Status"];
const toRow = (e: Event) => [
  e.createdAt.toISOString().slice(0, 19).replace("T", " "), e.deviceName ?? "", e.actorName, e.action, e.detail,
  e.durationMs === null ? "" : formatDuration(e.durationMs), e.ip, e.status,
];

/** Quotes every cell, and defuses text a spreadsheet would run as a formula. */
export function toCsv(rows: string[][]): string {
  const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;
  return `\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

export async function toPdf(rows: string[][], title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const widths = [100, 95, 85, 115, 180, 50, 85, 60];
  const known = new Set(font.getCharacterSet());
  const fit = (raw: string, width: number) => {
    // The built-in PDF fonts only cover Latin text.
    let text = [...raw].map((c) => (known.has(c.codePointAt(0)!) ? c : "?")).join("");
    while (text && font.widthOfTextAtSize(text, 8) > width - 6) text = text.slice(0, -1);
    return text;
  };
  let page = pdf.addPage([842, 595]);
  let y = 0;
  const line = (cells: string[], face = font) => {
    let x = 36;
    cells.forEach((c, i) => {
      page.drawText(fit(c, widths[i]!), { x, y, size: 8, font: face, color: rgb(0.12, 0.16, 0.23) });
      x += widths[i]!;
    });
    y -= 15;
  };
  const header = () => {
    page.drawText(fit(title, 770 * 0.7), { x: 36, y: 555, size: 14, font: bold });
    y = 530;
    line(COLUMNS, bold);
  };
  header();
  for (const row of rows) {
    if (y < 36) {
      page = pdf.addPage([842, 595]);
      header();
    }
    line(row);
  }
  return pdf.save();
}

export function activityRoutes(app: FastifyInstance, ctx: Ctx): void {
  const { db } = ctx;

  app.get("/api/audit", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const { page, q } = parse(Query, req.query);
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.ownerId, user.id), q ? or(ilike(auditEvents.action, like), ilike(auditEvents.deviceName, like), ilike(auditEvents.actorName, like), ilike(auditEvents.detail, like), ilike(auditEvents.ip, like)) : undefined))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.seq)).limit(PAGE + 1).offset(page * PAGE);
    return { events: rows.slice(0, PAGE).map(({ ownerId: _, seq: __, ...e }) => e), more: rows.length > PAGE };
  });

  app.get("/api/audit/export", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { user } = await requireAuth(ctx, req);
    const { format } = parse(z.object({ format: z.enum(["csv", "pdf"]) }), req.query);
    const limit = format === "pdf" ? PDF_LIMIT : EXPORT_LIMIT;
    const events = await db.select().from(auditEvents).where(eq(auditEvents.ownerId, user.id)).orderBy(desc(auditEvents.createdAt), desc(auditEvents.seq)).limit(limit);
    const rows = events.map(toRow);
    reply.header("content-disposition", `attachment; filename="remotemorrow-audit-${new Date().toISOString().slice(0, 10)}.${format}"`);
    if (format === "csv") return reply.type("text/csv; charset=utf-8").send(toCsv([COLUMNS, ...rows]));
    return reply.type("application/pdf").send(Buffer.from(await toPdf(rows, `RemoteMorrow audit log - ${user.username}`)));
  });

  app.get("/api/sessions", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const { page } = parse(Query, req.query);
    const rows = await db.select().from(remoteSessions).where(or(eq(remoteSessions.ownerId, user.id), eq(remoteSessions.userId, user.id)))
      .orderBy(desc(remoteSessions.createdAt), desc(remoteSessions.id)).limit(PAGE + 1).offset(page * PAGE);
    return {
      sessions: rows.slice(0, PAGE).map((s) => ({
        id: s.id, deviceName: s.deviceName, actorName: s.actorName, kind: s.kind, ip: s.ip, status: s.status, endReason: s.endReason,
        bytes: s.bytes, createdAt: s.createdAt, startedAt: s.startedAt, endedAt: s.endedAt,
      })),
      more: rows.length > PAGE,
    };
  });

  app.post("/api/sessions/:id/end", async (req) => {
    const { user } = await requireAuth(ctx, req);
    const { id } = parse(z.object({ id: z.uuid() }), req.params);
    if (await db.$count(remoteSessions, and(eq(remoteSessions.id, id), or(eq(remoteSessions.ownerId, user.id), eq(remoteSessions.userId, user.id))))) {
      await ctx.hub.endSessions({ sessionId: id }, `Ended by ${user.name} from the website`);
    }
    return { ok: true };
  });
}
