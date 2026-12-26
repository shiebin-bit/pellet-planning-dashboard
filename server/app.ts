import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from "express";
import { parseCommand } from "../src/domain/commands";
import { ApiError, badRequest } from "./errors";
import type { WorkspaceStore } from "./store";
import type { InventoryDraftRequest } from "../src/domain/inventoryTypes";
import type { SourceImportInput, SourceImportPreviewContext } from "../src/domain/sourceTypes";
import { parseProductionProgressJobIds } from "./productionProgress";
import type { AutomaticBackupStatus } from "../src/domain/automaticBackup";
import { parseDailyPreviewRequest } from "../src/domain/dailyImport";
import { clearSessionCookie, parseChangePassword, parseLogin, parseNewUser, parsePassword, parsePatch, parseSetup, readSessionCookie, requireAdmin, requirePasswordChanged, requireSession, sessionCookie, sessionResponse, type AuthenticatedRequest, type AuthService } from "./auth";

export interface AppOptions {
  store: WorkspaceStore;
  hostPorts: ReadonlySet<number>;
  distDir: string;
  allowedOrigins: ReadonlySet<string>;
  automaticBackupStatus?: () => AutomaticBackupStatus;
  auth: AuthService;
}

export function createApp(options: AppOptions): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use((request, response, next) => {
    const requestId = randomUUID();
    response.locals.requestId = requestId;
    response.setHeader("X-Request-Id", requestId);
    if (!allowedHost(request.headers.host, options.hostPorts)) {
      next(new ApiError(400, "INVALID_HOST", "The request Host is not allowed."));
      return;
    }
    if (request.path.startsWith("/api/")) response.setHeader("Cache-Control", "no-store");
    next();
  });

  app.get("/api/health", asyncRoute(async (_request, response) => {
    await options.store.health();
    response.json({ status: "ok" });
  }));

  app.get("/api/auth/session", asyncRoute(async (request, response) => {
    const user = await options.auth.session(readSessionCookie(request));
    response.json(sessionResponse(user, await options.auth.setupRequired()));
  }));
  app.post("/api/auth/login", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), asyncRoute(async (request, response) => {
    const input = parseLogin(request.body);
    const result = await options.auth.login(input.username, input.password, request.ip ?? request.socket.remoteAddress ?? "unknown");
    response.setHeader("Set-Cookie", sessionCookie(request, result.token));
    response.json(sessionResponse(result.user, false));
  }));
  app.post("/api/auth/setup", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), asyncRoute(async (request, response) => {
    const parsed = parseSetup(request.body);
    const result = await options.auth.setup(parsed.token, parsed.input);
    response.setHeader("Set-Cookie", sessionCookie(request, result.token));
    response.json(sessionResponse(result.user, false));
  }));
  app.post("/api/auth/logout", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "1kb", strict: true }), requireSession(options.auth), asyncRoute(async (request: AuthenticatedRequest, response) => {
    if (!plainObject(request.body) || Object.keys(request.body).length) throw badRequest("Logout body must be an empty JSON object.");
    await options.auth.logout(readSessionCookie(request), request.authUser!.id);
    response.setHeader("Set-Cookie", clearSessionCookie(request));
    response.json(sessionResponse(null, false));
  }));
  app.post("/api/auth/change-password", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), requireSession(options.auth), asyncRoute(async (request: AuthenticatedRequest, response) => {
    const input = parseChangePassword(request.body);
    const user = await options.auth.changePassword(request.authUser!.id, input.currentPassword, input.newPassword);
    response.setHeader("Set-Cookie", clearSessionCookie(request));
    response.json({ user, signedOut: true });
  }));
  app.get("/api/admin/users", requireSession(options.auth), requireAdmin, asyncRoute(async (_request, response) => {
    response.json({ users: await options.auth.listUsers() });
  }));
  app.post("/api/admin/users", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), requireSession(options.auth), requireAdmin, asyncRoute(async (request: AuthenticatedRequest, response) => {
    response.status(201).json({ user: await options.auth.createUser(request.authUser!.id, parseNewUser(request.body)) });
  }));
  app.patch("/api/admin/users/:id", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), requireSession(options.auth), requireAdmin, asyncRoute(async (request: AuthenticatedRequest, response) => {
    response.json({ user: await options.auth.updateUser(request.authUser!.id, String(request.params.id), parsePatch(request.body)) });
  }));
  app.post("/api/admin/users/:id/reset-password", mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "16kb", strict: true }), requireSession(options.auth), requireAdmin, asyncRoute(async (request: AuthenticatedRequest, response) => {
    response.json({ user: await options.auth.resetPassword(request.authUser!.id, String(request.params.id), parsePassword(request.body)) });
  }));
  app.use("/api/auth", (_request, _response, next) => next(new ApiError(404, "NOT_FOUND", "Authentication endpoint not found.")));
  app.use("/api/admin", (_request, _response, next) => next(new ApiError(404, "NOT_FOUND", "Administration endpoint not found.")));
  app.use("/api", requireSession(options.auth), requirePasswordChanged);

  app.get("/api/workspace", asyncRoute(async (request: AuthenticatedRequest, response) => {
    const workspace = await options.store.getWorkspace();
    response.json(request.authUser?.role === "viewer"
      ? { ...workspace, previousBackup: null, canUndo: false }
      : workspace);
  }));

  app.get('/api/attention',asyncRoute(async(_request,response)=>{
    response.set('Cache-Control','no-store').json(await options.store.getAttention());
  }));
  app.get("/api/operations-summary", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    for (const [name] of query) throw badRequest(`Operations summary filter ${name} is not supported.`);
    response.json(await options.store.getOperationsSummary());
  }));

  app.get("/api/data", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    response.json(await options.store.listSourceOrders(query));
  }));

  app.get("/api/data/selection", asyncRoute(async (request,response)=>{
    response.json(await options.store.selectOrderIds(new URL(request.originalUrl,"http://localhost").searchParams));
  }));

  app.get("/api/data/imports", asyncRoute(async (_request, response) => {
    response.json(await options.store.listSourceImports());
  }));

  app.get("/api/data/:id/observations", asyncRoute(async (request, response) => {
    const id=request.params.id;
    if(typeof id!=="string"||!id||id.length>200)throw badRequest("Source order id is invalid.");
    response.json(await options.store.getSourceOrderObservations(id));
  }));

  app.get("/api/inventory", asyncRoute(async (_request, response) => {
    response.json(await options.store.getInventory());
  }));
  app.get("/api/inventory/production-summary", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    for (const [name] of query) if (name !== "date") throw badRequest(`Production summary filter ${name} is not supported.`);
    if (query.getAll("date").length !== 1) throw badRequest("Production summary date must be supplied exactly once.");
    const date = query.get("date")!;
    if (!validDate(date)) throw badRequest("Production summary date must be a valid YYYY-MM-DD date.");
    response.json(await options.store.getInventoryProductionSummary(date));
  }));
  app.get("/api/inventory/production-progress", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    response.json(await options.store.getProductionProgress(parseProductionProgressJobIds(query)));
  }));
  app.get("/api/inventory/jobs/:id/production", asyncRoute(async (request,response)=>{
    const id=request.params.id;if(typeof id!=="string"||!id||id.length>200)throw badRequest("Invalid production card id.");
    response.json(await options.store.getJobProduction(id));
  }));

  app.get('/api/performance/readiness',asyncRoute(async(request,response)=>{
    const {from,to}=request.query;
    if(typeof from!=='string'||typeof to!=='string'||!validDate(from)||!validDate(to)||from>to)throw badRequest('Select a valid date range.');
    response.set('Cache-Control','no-store').json(await options.store.readinessHistory(from,to));
  }));
  app.get("/api/inventory/order-index", asyncRoute(async (_request, response) => {
    response.set("Cache-Control","no-store").json(await options.store.getOrderIndex());
  }));

  app.get('/api/inventory/collections',asyncRoute(async(request,response)=>{
    const {from,to}=request.query;
    if(typeof from!=='string'||typeof to!=='string'||!validDate(from)||!validDate(to)||from>to)throw badRequest('Select a valid date range.');
    response.set('Cache-Control','no-store').json(await options.store.collectionReport(from,to));
  }));
  app.get("/api/inventory/orders", asyncRoute(async (_request, response) => {
    response.json(await options.store.getInventoryOrders());
  }));

  app.get("/api/inventory/daily", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    for (const [name] of query) if (name !== "date") throw badRequest(`Inventory daily filter ${name} is not supported.`);
    if (query.getAll("date").length > 1) throw badRequest("Inventory daily date may only be supplied once.");
    const date = query.get("date") ?? undefined;
    if (date && !validDate(date)) throw badRequest("Inventory daily date must be a valid YYYY-MM-DD date.");
    response.json(await options.store.getInventoryDaily(date));
  }));

  app.get("/api/inventory/ledger", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    for (const [name] of query) if (name !== "limit" && name !== "itemId") throw badRequest(`Inventory ledger filter ${name} is not supported.`);
    const value = query.get("limit");
    const limit = value === null ? undefined : Number(value);
    if (value !== null && (!/^\d+$/.test(value) || !Number.isSafeInteger(limit))) throw badRequest("Inventory ledger limit must be an integer.");
    const itemId = query.get("itemId") ?? undefined;
    if (itemId !== undefined && (!itemId.trim() || itemId.length > 200)) throw badRequest("Inventory ledger itemId is invalid.");
    response.json(await options.store.getInventoryLedger(limit, itemId));
  }));

  app.get("/api/inventory/orders/:id/journal", asyncRoute(async (request, response) => {
    const id = request.params.id;
    if (typeof id !== "string" || !id || id.length > 200) throw badRequest("Inventory order id is invalid.");
    response.json(await options.store.getInventoryOrderJournal(id));
  }));

  app.get('/api/handover/transfers',asyncRoute(async(request,response)=>{
    const day=request.query.date;
    if(typeof day!=='string'||!validDate(day))throw badRequest('Select a valid handover date.');
    response.set('Cache-Control','no-store').json(await options.store.shiftReview(day));
  }));
  app.get("/api/handover", asyncRoute(async (request, response) => {
    const query=new URL(request.originalUrl,"http://localhost").searchParams;
    for(const [name] of query)if(!["shiftDate","status","lineId","page","search"].includes(name))throw badRequest(`Handover filter ${name} is not supported.`);
    for(const name of ["shiftDate","status","lineId","page","search"])if(query.getAll(name).length>1)throw badRequest(`Handover filter ${name} may only be supplied once.`);
    const shiftDate=query.get("shiftDate")??undefined;if(shiftDate&&!validDate(shiftDate))throw badRequest("Handover shiftDate must be a valid YYYY-MM-DD date.");
    const status=query.get("status")??"open";if(status!=="open"&&status!=="resolved"&&status!=="all")throw badRequest("Handover status must be open, resolved, or all.");
    if(!shiftDate&&status!=="open")throw badRequest("Handover resolved/all history requires shiftDate.");
    const lineValue=query.get("lineId")??undefined;if(lineValue&&lineValue!=="PM1"&&lineValue!=="PM2"&&lineValue!=="PM3"&&lineValue!=="PM4")throw badRequest("Handover lineId must be PM1, PM2, PM3, or PM4.");
    const lineId=lineValue as "PM1"|"PM2"|"PM3"|"PM4"|undefined;
    const pageText=query.get("page")??"1",page=Number(pageText);if(!/^\d+$/.test(pageText)||!Number.isSafeInteger(page)||page<1||page>2_000_000)throw badRequest("Handover page must be an integer from 1 to 2,000,000.");
    const search=query.get("search")?.trim()||undefined;if(search&&search.length>200)throw badRequest("Handover search must be 200 characters or fewer.");
    response.json(await options.store.listHandoverNotes({shiftDate,status,lineId,page,search}));
  }));

  app.get("/api/backup", requireAdmin, asyncRoute(async (_request, response) => {
    const backup=await options.store.getPortableBackup();
    response.setHeader("Content-Disposition", `attachment; filename="millplan-backup-v${backup.schemaVersion}.json"`);
    response.json(backup);
  }));

  app.get("/api/backup/status", requireAdmin, asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    for (const [name] of query) throw badRequest(`Automatic backup status query ${name} is not supported.`);
    response.json(options.automaticBackupStatus?.() ?? disabledAutomaticBackupStatus());
  }));

  app.get("/api/backup/previous", requireAdmin, asyncRoute(async (_request, response) => {
    const backup = await options.store.getPreviousPortableBackup();
    if (!backup) throw new ApiError(404, "PREVIOUS_BACKUP_NOT_FOUND", "No recovery backup is available.");
    response.setHeader("Content-Disposition", `attachment; filename="millplan-previous-backup-v${backup.schemaVersion}.json"`);
    response.json(backup);
  }));

  app.get("/api/data/reviews", asyncRoute(async (request, response) => {
    const query = new URL(request.originalUrl, "http://localhost").searchParams;
    response.json(await options.store.listSourceImportReviews(query));
  }));

  app.get("/api/data/reviews/:id", asyncRoute(async (request, response) => {
    const id = request.params.id;
    if (typeof id !== "string" || !id || id.length > 200) throw badRequest("Source review id is invalid.");
    const review = await options.store.getSourceImportReview(id);
    if (!review) throw new ApiError(404, "SOURCE_REVIEW_NOT_FOUND", "Import review item not found.");
    response.json(review);
  }));

  app.get('/api/data/import-context',asyncRoute(async(_request,response)=>{
    response.json(await options.store.getSapImportContext());
  }));

  app.get("/api/data/:id", asyncRoute(async (request, response) => {
    const id = request.params.id;
    if (typeof id !== "string" || !id || id.length > 200) throw badRequest("Source order id is invalid.");
    const order = await options.store.getSourceOrder(id);
    if (!order) throw new ApiError(404, "SOURCE_NOT_FOUND", "Source order not found.");
    response.json(order);
  }));

  // Everything below this point can calculate or persist business changes.
  app.use("/api", requireAdmin);
  app.get('/api/planning/versions',asyncRoute(async(request,response)=>{
    const day=request.query.date;
    if(typeof day!=='string'||!validDate(day))throw badRequest('Select a valid planning date.');
    function rev(n:unknown){
      if(n===undefined)return;
      if(typeof n!=='string'||!/^\d+$/.test(n)||!Number.isSafeInteger(Number(n)))throw badRequest('Invalid revision.');
      return Number(n);
    }
    response.set('Cache-Control','no-store').json(await options.store.shiftReview(day,true,rev(request.query.target),rev(request.query.base)));
  }));
  app.get('/api/planning/reoptimise',asyncRoute(async(request,response)=>{
    const date=request.query.date;
    if(typeof date!=='string'||!validDate(date))throw badRequest('Select a valid planning date.');
    response.set('Cache-Control','no-store').json(await options.store.previewReoptimisation(date));
  }));
  app.get("/api/orders/recent-manual", asyncRoute(async (request: AuthenticatedRequest, response) => {
    response.set("Cache-Control", "no-store").json(await options.store.recentManualOrders(request.authUser!.username));
  }));

  app.post(
    "/api/data/preview",
    mutationBoundary(options.allowedOrigins),
    requireJson,
    express.json({ limit: "10mb", strict: true }),
    asyncRoute(async (request: AuthenticatedRequest, response) => {
      const parsed = sourcePreviewRequest(request.body);
      response.json(await options.store.previewSourceImport(parsed.input, parsed.context));
    }),
  );

  app.post(
    "/api/inventory/daily-import/preview",
    mutationBoundary(options.allowedOrigins), requireJson, express.json({ limit: "66mb", strict: true }),
    asyncRoute(async (request,response)=>{const parsed=parseDailyPreviewRequest(request.body);response.json(await options.store.previewDailyReports(parsed.reports));}),
  );

  app.post(
    ["/api/inventory/draft", "/api/inventory/draft/compare"],
    mutationBoundary(options.allowedOrigins),
    requireJson,
    express.json({ limit: "1mb", strict: true }),
    asyncRoute(async (request, response) => {
      const input = inventoryDraftRequest(request.body);
      if (request.path.endsWith("/compare") && !input.issueDates) throw badRequest("Select Goods Issue Dates before comparing plans.");
      response.json(await options.store.previewInventoryDraft(input, request.path.endsWith("/compare")));
    }),
  );

  app.post(
    "/api/commands",
    mutationBoundary(options.allowedOrigins),
    requireJson,
    express.json({ limit: "66mb", strict: true }),
    asyncRoute(async (request: AuthenticatedRequest, response) => {
      const body = commandRequest(request.body);
      const command = parseApiCommand(body.command);
      response.json(await options.store.execute(body.expectedRevision, body.commandId, command, request.authUser));
    }),
  );

  app.use("/api", (_request, _response, next) => next(new ApiError(404, "NOT_FOUND", "API endpoint not found.")));

  if (existsSync(options.distDir)) {
    app.use(express.static(options.distDir, { index: false, fallthrough: true }));
    app.get("/{*path}", (_request, response, next) => {
      response.sendFile(path.join(options.distDir, "index.html"), error => { if (error) next(error); });
    });
  }

  app.use(errorHandler);
  return app;
}

function disabledAutomaticBackupStatus(): AutomaticBackupStatus {
  return {
    enabled: false,
    format: "portable-v10",
    intervalHours: 24,
    retentionCount: 14,
    state: "disabled",
    lastAttempt: null,
    lastSuccess: null,
    nextAttemptAt: null,
  };
}

function mutationBoundary(allowedOrigins: ReadonlySet<string>) {
  return (request: Request, _response: Response, next: NextFunction): void => {
    const fetchSite = request.get("Sec-Fetch-Site")?.toLowerCase();
    if (fetchSite === "cross-site") {
      next(new ApiError(403, "CROSS_SITE_REQUEST", "Cross-site mutations are not allowed."));
      return;
    }
    const origin = request.get("Origin");
    if (origin) {
      let normalized: string;
      try { normalized = new URL(origin).origin; } catch {
        next(new ApiError(403, "INVALID_ORIGIN", "The request Origin is not allowed."));
        return;
      }
      if (normalized !== origin || !allowedOrigins.has(normalized)) {
        next(new ApiError(403, "INVALID_ORIGIN", "The request Origin is not allowed."));
        return;
      }
    }
    next();
  };
}

function requireJson(request: Request, _response: Response, next: NextFunction): void {
  if (!request.is("application/json")) {
    next(new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json."));
    return;
  }
  next();
}

function commandRequest(value: unknown): { expectedRevision: number; commandId: string; command: unknown } {
  if (!plainObject(value)) throw badRequest("Request body must be a JSON object.");
  const allowed = new Set(["expectedRevision", "commandId", "command"]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw badRequest(`Request field ${key} is not supported.`);
  for (const key of allowed) if (!Object.prototype.hasOwnProperty.call(value, key)) throw badRequest(`Request field ${key} is required.`);
  if (!Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0) {
    throw badRequest("expectedRevision must be a non-negative safe integer.");
  }
  if (typeof value.commandId !== "string" || !value.commandId.trim() || value.commandId.length > 200) {
    throw badRequest("commandId must be nonblank text of 200 characters or fewer.");
  }
  return { expectedRevision: value.expectedRevision as number, commandId: value.commandId, command: value.command };
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sourcePreviewRequest(value: unknown): { input: SourceImportInput; context?: SourceImportPreviewContext } {
  let inputValue = value;
  let context: SourceImportPreviewContext | undefined;
  if (plainObject(value) && (Object.prototype.hasOwnProperty.call(value, "input") || Object.prototype.hasOwnProperty.call(value, "context"))) {
    const keys = Object.keys(value);
    if (keys.length !== 2 || !keys.includes("input") || !keys.includes("context")) throw badRequest("Import preview wrapper requires only input and context.");
    inputValue = value.input;
    context = sourcePreviewContext(value.context);
  }
  const parsed = parseApiCommand({ type: "data.import", input: inputValue });
  if (parsed.type !== "data.import") throw badRequest("Import preview is invalid.");
  return { input: parsed.input, ...(context ? { context } : {}) };
}

function sourcePreviewContext(value: unknown): SourceImportPreviewContext {
  if (!plainObject(value)) throw badRequest("Import preview context must be an object.");
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("includeBaseline") || !keys.includes("annotations")) throw badRequest("Import preview context requires only includeBaseline and annotations.");
  if (typeof value.includeBaseline !== "boolean") throw badRequest("Import preview includeBaseline must be boolean.");
  if (!Array.isArray(value.annotations) || value.annotations.length > 10_000) throw badRequest("Import preview annotations must contain at most 10000 rows.");
  const seen = new Set<string>();
  const annotations = value.annotations.map((entry, index) => {
    if (!plainObject(entry)) throw badRequest(`Import preview annotation ${index + 1} must be an object.`);
    const expected = ["doNo", "materialCode", "remark", "medication", "fmrOmed"];
    if (Object.keys(entry).length !== expected.length || expected.some(key => !Object.prototype.hasOwnProperty.call(entry, key))) throw badRequest(`Import preview annotation ${index + 1} has unsupported fields.`);
    const text = (name: string, max: number, required = false): string => {
      const raw = entry[name];
      if (typeof raw !== "string" || raw.length > max || (required && !raw.trim())) throw badRequest(`Import preview annotation ${index + 1} ${name} is invalid.`);
      return required ? raw.trim() : raw;
    };
    const annotation = { doNo: text("doNo", 120, true), materialCode: text("materialCode", 120, true), remark: text("remark", 1_000), medication: text("medication", 200), fmrOmed: text("fmrOmed", 200) };
    const key = `${annotation.doNo.toLocaleUpperCase("en-US")}\u0000${annotation.materialCode.toLocaleUpperCase("en-US")}`;
    if (seen.has(key)) throw badRequest(`Import preview annotation ${index + 1} duplicates an order.`);
    seen.add(key);
    return annotation;
  });
  return { includeBaseline: value.includeBaseline, annotations };
}

function inventoryDraftRequest(value: unknown): InventoryDraftRequest {
  if (!plainObject(value)) throw badRequest("Inventory draft request must be a JSON object.");
  const allowed = new Set(["fromDate", "toDate", "sourceOrderIds", "demandThrough", "issueDates", "planningMode", "includeStockReplenishment", "combineSameProduct"]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw badRequest(`Inventory draft field ${key} is not supported.`);
  if (!validDate(value.fromDate) || !validDate(value.toDate)) throw badRequest("Inventory draft dates must be valid YYYY-MM-DD dates.");
  if ((value.fromDate as string) > (value.toDate as string)) throw badRequest("Inventory draft fromDate cannot be after toDate.");
  const days = Math.round((Date.parse(`${value.toDate}T12:00:00Z`) - Date.parse(`${value.fromDate}T12:00:00Z`)) / 86_400_000) + 1;
  if (days > 31) throw badRequest("Inventory drafts may span at most 31 days.");
  const result: InventoryDraftRequest = { fromDate: value.fromDate as string, toDate: value.toDate as string };
  if(value.demandThrough!==undefined){if(!validDate(value.demandThrough))throw badRequest("Order demand cutoff must be a valid date.");result.demandThrough=value.demandThrough as string;}
  if (Object.prototype.hasOwnProperty.call(value, "issueDates")) {
    if (!Array.isArray(value.issueDates) || value.issueDates.length > 366) throw badRequest("issueDates must be an array of 366 dates or fewer.");
    const issueDates = value.issueDates.map((date, index) => {
      if (!validDate(date)) throw badRequest(`issueDates[${index}] must be a valid YYYY-MM-DD date.`);
      return date;
    });
    if (new Set(issueDates).size !== issueDates.length) throw badRequest("issueDates cannot contain duplicates.");
    result.issueDates = issueDates;
  }
  if (value.planningMode !== undefined) {
    if (value.planningMode !== "preference" && value.planningMode !== "balanced" && value.planningMode !== "orders-first") throw badRequest("planningMode must be preference, balanced, or orders-first.");
    result.planningMode = value.planningMode;
  }
  if (result.planningMode === "orders-first" && !Object.prototype.hasOwnProperty.call(value, "issueDates")) throw badRequest("issueDates is required for orders-first planning.");
  if (value.includeStockReplenishment !== undefined) {
    if (typeof value.includeStockReplenishment !== "boolean") throw badRequest("includeStockReplenishment must be true or false.");
    result.includeStockReplenishment = value.includeStockReplenishment;
  }
  if (value.combineSameProduct !== undefined) {
    if (typeof value.combineSameProduct !== "boolean") throw badRequest("combineSameProduct must be true or false.");
    result.combineSameProduct = value.combineSameProduct;
  }
  if (Object.prototype.hasOwnProperty.call(value, "sourceOrderIds")) {
    if (!Array.isArray(value.sourceOrderIds) || value.sourceOrderIds.length > 2_000) throw badRequest("sourceOrderIds must be an array of 2000 items or fewer.");
    const ids = value.sourceOrderIds.map((id, index) => {
      if (typeof id !== "string" || !id.trim() || id.length > 200) throw badRequest(`sourceOrderIds[${index}] is invalid.`);
      return id;
    });
    if (new Set(ids).size !== ids.length) throw badRequest("sourceOrderIds cannot contain duplicates.");
    result.sourceOrderIds = ids;
  }
  return result;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function allowedHost(hostHeader: string | undefined, ports: ReadonlySet<number>): boolean {
  if (!hostHeader) return false;
  const value = hostHeader.toLowerCase();
  return [...ports].some(port => value === `localhost:${port}` || value === `127.0.0.1:${port}` || value === `[::1]:${port}`);
}

function parseApiCommand(value: unknown) {
  try { return parseCommand(value); }
  catch (error) {
    throw badRequest(error instanceof Error ? error.message : "Command is invalid.", "INVALID_COMMAND");
  }
}

function asyncRoute(handler: (request: Request, response: Response) => Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    handler(request, response).catch(next);
  };
}

const errorHandler: ErrorRequestHandler = (error, request, response, _next) => {
  const requestId = String(response.locals.requestId ?? "unknown");
  let apiError: ApiError;
  if (error instanceof ApiError) {
    apiError = error;
  } else if (error instanceof SyntaxError && "status" in error && error.status === 400) {
    apiError = badRequest("Request body contains malformed JSON.", "MALFORMED_JSON");
  } else if (error && typeof error === "object" && "type" in error && error.type === "entity.too.large") {
    const limit = request.path === "/api/commands" ? "66 MB" : "10 MB";
    apiError = new ApiError(413, "PAYLOAD_TOO_LARGE", `Request body exceeds the ${limit} limit.`);
  } else if (isDatabaseUnavailable(error)) {
    apiError = new ApiError(503, "DATABASE_UNAVAILABLE", "The database is temporarily unavailable.");
  } else {
    process.stderr.write(`[${requestId}] Internal server error.\n`);
    apiError = new ApiError(500, "INTERNAL_ERROR", "The server could not complete the request.");
  }
  response.status(apiError.status).json({
    error: { code: apiError.code, message: apiError.message, requestId },
    ...(apiError.workspace ? { workspace: apiError.workspace } : {}),
  });
};

function isDatabaseUnavailable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error && typeof error.code === "string" ? error.code : "";
  if (code.startsWith("08") || code.startsWith("57P0") || [
    "ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EPIPE", "57014",
  ].includes(code)) return true;
  return error instanceof Error && /timeout exceeded when trying to connect|connection terminated (unexpectedly|due to connection timeout)/i.test(error.message);
}
