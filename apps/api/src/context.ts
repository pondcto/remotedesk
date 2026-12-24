import type { FastifyBaseLogger } from "fastify";
import type { Config } from "./config.ts";
import type { Db } from "./db/index.ts";
import type { Audit } from "./audit.ts";
import type { Hub } from "./hub.ts";
import type { Secrets } from "./lib/crypto.ts";
import type { Webhooks } from "./webhooks.ts";

export interface Ctx {
  config: Config;
  db: Db;
  log: FastifyBaseLogger;
  secrets: Secrets;
  audit: Audit;
  webhooks: Webhooks;
  hub: Hub;
}
