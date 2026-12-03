import { HelloCashError, createHelloCashClient, helloCashErrorMessage, type HelloCashClient, type HelloCashDailyReport } from '@koefteman/integrations/hellocash';
import { ZReportRejected, collectZReports, zReportFailure, zReportRunDate, zReportSkipped, type ZReportOutcome, type ZReportRun, type ZReportTenant } from '@koefteman/integrations/hellocash-z-reports';
import {
  articleCreate, articleState, autoLinks, categoriesNamed, missingTaxRates, proposeArticleMatches, proposeCategoryMatches, type CatalogProduct,
} from '@koefteman/integrations/hellocash-catalog';
import {
  HELLOCASH, StoreRefusal, checkDeviations, helloCashHandlers, reconcileCatalog, snapshotItems, type DueMapping, type HelloCashSyncStore, type ReconcileStore,
} from '@koefteman/integrations/hellocash-sync';
import { helloCashReceiptHandlers, type ReceiptGate, type ReceiptStore } from '@koefteman/integrations/hellocash-receipts';
import { runOutbox, type JobHandler, type JobResult, type OutboxStore } from '@koefteman/integrations/outbox';
import { createSumUpRoutes } from './sumupApi';
import { KIOSK_CHECKOUT_PATHS, createKioskRoutes, type KioskCheckoutPath } from './kioskApi';
import { createUstaAppRoutes } from './ustaAppApi';
import { createUstaMailRoutes } from './ustaMailApi';
import { createUstaLetterRoutes } from './ustaLettersApi';
import { forwardTarget } from './ustaMailModel';
import { USTA_MANIFEST_PATH, ustaManifestBody } from './ustaAppModel';
import { createBannerPhotoRoutes } from './bannerPhotoApi';
import { createStaffRoutes } from './staffApi';
import { createHaccpSensorRoutes, runHaccpSensors, type HaccpSensorDeps } from './haccpSensorApi';
import {
  KITCHEN_LOGIN_PATH, KITCHEN_SUMUP_PATHS, adminAsset, createKitchenLogin, customerDisplayManifest, isKitchenHost, kitchenAsset, kioskManifest, kitchenNotFound, menuBoardManifest, kitchenRouteOf, type KitchenRoute,
  type KitchenSumUpPath,
} from './kitchenHost';
import { CUSTOMER_DISPLAY_MANIFEST_PATH } from './customerDisplayModel';
import { KIOSK_MANIFEST_PATH } from './kioskModel';
import { MENU_BOARD_MANIFEST_PATH } from './menuBoardPaths';
import { parseEInvoice } from '@koefteman/documents/einvoice';
import { iconResponse, type IconConfig } from '@koefteman/branding/icons';
import { renderMessage } from '@koefteman/messages/render';
import { mailHtml } from '@koefteman/messages/mail';
import { EXTRACT_BUDGET_MS, ExtractionError, categoriesFor, type ExtractionProvider, type ExtractionResult, type ExtractionUsage } from '@koefteman/documents/extraction';
import {
  budgetRetrySeconds, createReceiptExtractor, documentAiConfig as receiptAiConfig, documentAiDescription, receiptGate as receiptAiGate, type ReceiptMeter,
} from '@koefteman/documents/receipt-ai';
import { DOCUMENT_EXTENSIONS, FILE_REFUSALS, MAX_DOCUMENT_BYTES, safeFileName, sha256Hex, sniffDocument, toBase64, type DocumentMime } from '@koefteman/documents/files';
import { INBOUND_REJECTIONS, MAX_INBOUND_MAIL_BYTES, authorizeSender, parseInboundMail, readUploadedMsg, type InboundAttachment, type InboundMail } from '@koefteman/documents/inbound';
import { MAIL_UPLOAD_REFUSALS, type MailContent } from '@koefteman/documents/message';
import { MsgError, isCompoundFile } from '@koefteman/documents/msg';
import { docxText, isZip } from '@koefteman/documents/docx';
import { MAIL_FAILURE_MESSAGES, documentMailText, sendDocumentMail } from '@koefteman/documents/mail';
import { buildZReportPdf, toCents, zReportFileName, zReportText } from '@koefteman/documents/z-report';
import { looksSensitive } from '@koefteman/documents/sensitive';
import { buildReceiptHtml } from '@koefteman/documents/receipt-print';
import { buildFiscalReceiptEpos, buildKitchenTicketEpos, buildTestPrintEpos, parseSdpResponse, sdpPrintRequest } from '@koefteman/documents/epos-print';
import { answerKnowledgeQuestion, type ChatFailureCode } from '@koefteman/knowledge/chat';
import { createVertexChatModel, vertexChatConfig, type ChatModel, type VertexChatConfig } from '@koefteman/knowledge/claude-vertex';
import { knowledgeRpcSearch } from '@koefteman/knowledge/search';
import { aiRpcMeter, meteredUsage } from '@koefteman/knowledge/metering';
import { agentAiConfig, agentImportConfig, type AgentAiConfig } from '@koefteman/agents/config';
import { createAgentModel } from '@koefteman/agents/provider';
import { answerKitchenQuestion, KitchenReadError, type KitchenDayOverviewRead, type KitchenDayRead, type KitchenFailureCode, type KitchenOrdersRead } from '@koefteman/agents/kitchen';
import { answerSortimentQuestion, COST_BASIS_REPLIES, MAX_SORTIMENT_QUESTION_LENGTH, proposalItem, SORTIMENT_TIMEOUT_MS, SortimentReadError, withoutCalculation, type PriceBasisRead, type SortimentFailureCode, type SortimentProposal, type SortimentRead, type SortimentResult } from '@koefteman/agents/sortiment';
import { allergenSummary, DEFAULT_LEGEND_REPLY } from '@koefteman/agents/allergen-list';
import { answerBelegeQuestion, BelegeReadError, type BelegeFailureCode } from '@koefteman/agents/belege';
import { answerHoursQuestion, HoursReadError, type HoursFailureCode, type HoursReadFailure } from '@koefteman/agents/hours';
import { answerStatsQuestion, StatsReadError, type StatsFailureCode, type StatsReadFailure } from '@koefteman/agents/stats';
import { answerStaffQuestion, StaffReadError, type StaffFailureCode, type StaffReadFailure } from '@koefteman/agents/staff-time';
import { answerHaccpQuestion, HaccpReadError, type HaccpFailureCode, type HaccpOverview, type HaccpReadFailure, type HaccpReadings } from '@koefteman/agents/haccp';
import { ChangeReadError, type ChangeFailureCode } from '@koefteman/agents/usta-change';
import { answerPromotionsQuestion } from '@koefteman/agents/promotions';
import { answerLoyaltyQuestion } from '@koefteman/agents/loyalty';
import { answerDeliveryQuestion } from '@koefteman/agents/delivery';
import { importMenu, IMPORT_TIMEOUT_MS, MAX_IMPORT_NOTE_LENGTH, MAX_IMPORT_PAGES, wordMenuQuestion, type MenuImportFailureCode } from '@koefteman/agents/menu-import';
import type { AnswerPreviewSink } from '@koefteman/agents/answer-stream';
import { TECHNICAL_FAILURE_CODES, USTA_TECHNICAL_ERROR, type AgentAttachment, type AgentUsage, type ProviderFailure, type TechnicalFailureCode } from '@koefteman/agents/model';
import { evalCandidateOf, type CandidateArea } from '@koefteman/agents/eval-candidate';
import { ustaAccess, type UstaAccess } from './ustaAreas';
import { staffViewOf } from './staffAgentData';
import { CREDENTIAL_ASK, CREDENTIAL_NOTE, CREDENTIAL_ROTATE, credentialIn, GUIDE_OTHER_ROLE, GUIDE_ROLES, GUIDES, guideAnswer, guideForQuestion, guideTopic } from './ustaGuides';
import { IMAGE_BYTES } from '@koefteman/documents/anthropic';
import { pdfPageCount, scanPageImages } from '@koefteman/documents/pages';
import { createVertexEmbedder, vertexEmbeddingConfig, type VertexEmbeddingConfig } from '@koefteman/knowledge/vertex';
import type { EmbeddingProvider } from '@koefteman/knowledge/embeddings';
import { receiptContext, type ReceiptJobContext } from './receiptContext';
import { ACCENTS, composeCustomerMail, mailSender, sampleOrder, unknownPlaceholders, type MailBusiness, type SenderSettings } from '../../../supabase/functions/_shared/customer-mail';
import { CUSTOMER_MAIL_KEYS } from './notificationsModel';
import { briefingEmail, briefingRetryable, parseBriefing } from './ownerBriefingModel';
import {
  SDP_ID, SDP_PATH, SDP_REALM, checkNonce, digestChallenge, digestMatches, eposErrorMessage, issueNonce, kitchenTicket, parseDigest, type KitchenContext,
} from './serverDirectPrint';

interface Env {
  ASSETS: { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
  STRIPE_SECRET_KEY: string;
  PAYPAL_CLIENT_ID: string;
  PAYPAL_CLIENT_SECRET: string;
  PAYPAL_PARTNER_ID: string;
  PAYPAL_PARTNER_ATTRIBUTION_ID: string;
  VITE_SUPABASE_URL: string;
  VITE_SUPABASE_ANON_KEY: string;
  PAYMENT_MODE?: string;
  // Writes tenant_integrations through save_tenant_integration_v1 (service role only). Cloudflare secret.
  SUPABASE_SERVICE_ROLE_KEY: string;
  // Team invitations: Resend key (secret) and the platform sender ("Name <address>") for tenants without
  // a sender address on their own verified e-mail domain.
  RESEND_API_KEY?: string;
  INVITATION_FROM?: string;
  // "true" switches on the cron run of the integration outbox (HelloCash pushes and deviation checks).
  INTEGRATION_SYNC_ENABLED?: string;
  // "true" switches on the server purchase events of the ad channels (Meta Conversions API, TikTok Events API,
  // docs/WERBE_TRACKING.md). Anything else is the emergency stop: nothing is sent, the jobs wait and expire after 7 days.
  ADS_EVENTS_ENABLED?: string;
  // Funk-Thermometer (docs/HACCP_TEMPERATUREN.md): the cron polls SwitchBot only when exactly "true" (a var in wrangler.jsonc).
  HACCP_SENSORS_ENABLED?: string;
  // Which receipts may go to a cash register (docs/BELEGE_KASSE.md): "test" books test receipts only, "live" test and
  // live receipts; anything else (default) books none. A refused receipt nothing was sent for is skipped, never booked
  // later. Live only after TSE and tax adviser.
  HELLOCASH_RECEIPTS?: string;
  // Belege (docs/BELEGE.md). Platform sender ("Name <address>") of document mails for tenants without a verified
  // sender of their own; falls back to INVITATION_FROM. Mails go out through RESEND_API_KEY.
  DOCUMENTS_FROM?: string;
  // Domain of the inbound receipt addresses (e.g. belege.koefteman.example, Cloudflare Email Routing to this Worker). Unset:
  // inbound mail is refused and the admin shows no address.
  DOCUMENT_INBOUND_DOMAIN?: string;
  // AI extraction of receipts (docs/BELEGE.md "KI-Auslesen"): off unless DOCUMENT_AI_PROVIDER is "anthropic" (Claude
  // through the Anthropic API, receipts only, switched on only on the owner's word) with the secret ANTHROPIC_API_KEY
  // (set by the owner with wrangler, never in a file) and optionally DOCUMENT_AI_MODEL (default: the current Claude
  // Sonnet). "vertex" is planned and stays off for now. Off or incomplete: no extraction runs; the device recognizes the
  // text and documents are filled in by hand.
  DOCUMENT_AI_PROVIDER?: string;
  DOCUMENT_AI_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  // Wissenskern (docs/WISSENSKERN.md). Embeddings: off unless KNOWLEDGE_EMBEDDINGS_ENABLED is "true" with project,
  // location "eu", model and the service account key (secret). Admin chat: off unless KNOWLEDGE_CHAT_ENABLED is "true"
  // with a Claude model id (KNOWLEDGE_CHAT_MODEL) and the same project, location and key, and only while embeddings are
  // on as well (the chat searches by embedding only).
  KNOWLEDGE_EMBEDDINGS_ENABLED?: string;
  KNOWLEDGE_VERTEX_PROJECT?: string;
  KNOWLEDGE_VERTEX_LOCATION?: string;
  KNOWLEDGE_VERTEX_MODEL?: string;
  KNOWLEDGE_VERTEX_CREDENTIALS?: string;
  KNOWLEDGE_CHAT_ENABLED?: string;
  KNOWLEDGE_CHAT_MODEL?: string;
  // Usta, the agent of the admin panel (docs/KUECHEN_AGENT.md): the model behind it, only through the pseudonymisation
  // of @koefteman/privacy. Off unless AGENT_AI_PROVIDER (a secret) is "vertex" (Claude on Vertex AI in the EU, with the
  // Wissenskern's KNOWLEDGE_VERTEX_PROJECT, KNOWLEDGE_VERTEX_LOCATION "eu" and KNOWLEDGE_VERTEX_CREDENTIALS) or
  // "anthropic" (Claude through the Anthropic API, the fallback, with the secret ANTHROPIC_API_KEY; both set by the owner
  // with wrangler, never in a file), with AGENT_AI_MODEL (a var in wrangler.jsonc: claude-haiku-5-5, the owner's cheaper
  // model of 02.11.2026; default the same; Vertex names it the same). Which restaurant and which role may use the agent is set in the database (kitchen_agent_access_v1), off for
  // every restaurant until the operator switches one on. AGENT_IMPORT_MODEL (a var in wrangler.jsonc, default
  // claude-sonnet-5-5): the model that reads a menu photo or PDF in Sortiment (docs/USTA_SORTIMENT.md S3), same switch and key.
  AGENT_AI_PROVIDER?: string;
  AGENT_AI_MODEL?: string;
  AGENT_IMPORT_MODEL?: string;
  // The banner image (docs/MENU_BANNER.md "KI-Bild", bannerPhotoApi.ts): OpenAI draws the image area of a menu banner from
  // the restaurant's own product photos. Off unless BANNER_AI_PROVIDER is "openai" (set only on the owner's word) with the
  // secret OPENAI_API_KEY (the owner's own key, set by the owner with wrangler, never in a file); without both no call is
  // ever made. BANNER_AI_MODEL (a var in wrangler.jsonc): the pinned snapshot gpt-image-2.5-sunburst-2026-09-08, or the
  // documented fallback gpt-image-1.5; any other model is refused.
  BANNER_AI_PROVIDER?: string;
  // The app "Usta" (docs/USTA_APP.md): Web Push only with all three (public key, private key as a secret, contact).
  USTA_PUSH_VAPID_PUBLIC_KEY?: string;
  USTA_PUSH_VAPID_PRIVATE_KEY?: string;
  USTA_PUSH_VAPID_SUBJECT?: string;
  BANNER_AI_MODEL?: string;
  OPENAI_API_KEY?: string;
  // Personalbogen (docs/PERSONALBOGEN.md, staffApi.ts): the key of the field-level encryption, "<key-id>:<base64 of 32
  // random bytes>" (several comma-separated during a rotation, the first encrypts). Secret, set by the operator with
  // wrangler, never in a file, the database or a log. Unset: the list works, nothing can be read or saved.
  STAFF_DATA_KEY?: string;
  // The kitchen host (docs/KUECHE_SUBDOMAIN.md, kitchenHost.ts): comma-separated host names of this Worker that serve the
  // kitchen board only (a var in wrangler.jsonc). Unset: every host is the admin.
  KITCHEN_HOSTS?: string;
  // Chef-Briefing (docs/CHEF_BRIEFING.md): the admin's public address for the links in the morning e-mail (a var in
  // wrangler.jsonc; unset: the e-mail has no links), and the platform sender ("Name <address>", a var or secret; falls
  // back to INVITATION_FROM). Mails go out through RESEND_API_KEY; without it or a sender no briefing is claimed.
  ADMIN_URL?: string;
  BRIEFING_FROM?: string;
  // Usta liest E-Mails (docs/USTA_MAIL.md): where the business's own mail is delivered unchanged before Usta reads a
  // copy, "<domain>=<verified destination address>" pairs separated by commas (e.g. "koefteman.de=inhaber@gmail.example").
  // Unset: mail for a business address is refused with a bounce (never lost). Set by the operator, not in a file.
  USTA_MAIL_FORWARD?: string;
}

// Cloudflare Email Routing's message for an email() handler (the parts used here).
interface InboundEmailMessage {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream;
  readonly rawSize: number;
  setReject(reason: string): void;
  // Delivers the mail unchanged to a verified destination address of Email Routing (Usta's mailbox, docs/USTA_MAIL.md).
  forward(rcptTo: string, headers?: Headers): Promise<void>;
}
type WorkerContext = { waitUntil(promise: Promise<unknown>): void };

type Role = 'owner' | 'admin' | 'staff' | 'cashier' | 'kitchen' | 'driver' | 'seller';
type Source = 'admin_ui' | 'api' | 'ai';
type Provider = 'stripe' | 'paypal' | 'hellocash' | 'sumup';
type Integration = { external_account_id: string | null; status: string; configuration?: Record<string, unknown> | null; last_error?: string | null };

// Caller of an admin endpoint after authorizeTenant: a signed-in member of an active tenant whose role
// the endpoint allows. tenantId is checked against the database, never trusted from the browser.
interface TenantAccess {
  token: string;
  tenantId: string;
  userId: string;
  role: Role;
  source: Source;
  body: Record<string, unknown>;
}

// The roles that work in the restaurant: every endpoint of this Worker is for them only. The seller (Verkäufer,
// docs/VORFUEHRMODUS.md) is a read-only account: it reads the boards straight from the database (list_orders_v1, always
// masked) and has no Worker endpoint at all (no Usta, payments, prints, mails, exports or settings). Only the team
// invitation of an owner names it (TEAM_INVITATION_ROLES; create_tenant_invitation_v1 checks owner-only again).
const ROLES: Role[] = ['owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver'];
const TEAM_INVITATION_ROLES: Role[] = [...ROLES, 'seller'];
const MANAGERS: Role[] = ['owner', 'admin'];
const SOURCES: Source[] = ['admin_ui', 'api', 'ai'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// DEV-017: one JSON log line per API request. Only allowlisted fields are written and every string must
// look like an id or a code, so no e-mail address, token, key or provider/database body reaches the log.
const LOG_FIELDS = new Set(['requestId', 'route', 'method', 'status', 'outcome', 'errorClass', 'errorName', 'reason', 'tenantId', 'ms', 'job', 'count', 'provider', 'reportId',
  // usta_sortiment_answer (sortimentAgentAnswer): counts of one answer of Usta in Sortiment, never its text.
  'area', 'draft', 'proposals', 'stored', 'open', 'dropped', 'reasons', 'products', 'described', 'descDropped', 'claimRemoved', 'tableRows', 'tableTaken',
  'parts', 'outputTokens', 'truncated', 'pinned', 'earlierTable',
  // agent_provider_error (logProviderError): what the provider said when a request of Usta failed.
  'providerStatus', 'providerType', 'providerRequestId',
  // usta_answer_time (ustaAnswer): how long the person waited for the first text and for the whole answer of Usta.
  'firstMs', 'stream',
  // haccp_sensors (haccpSensorApi.ts): restaurants polled, alarms opened, alarm mails sent in one cron run.
  'tenants', 'opened', 'mailed']);
const LOG_VALUE = /^[A-Za-z0-9_.:\/-]{1,80}$/;
const LOG_SECRET = /^(sk|rk|pk|whsec)_|^ey[A-Za-z0-9_-]{8,}|^[0-9a-f]{40,}$/i;

function logValue(key: string, value: unknown): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (key === 'tenantId') return typeof value === 'string' && UUID.test(value) ? value : '[redacted]';
  return typeof value === 'string' && LOG_VALUE.test(value) && !LOG_SECRET.test(value) ? value : '[redacted]';
}

function logEvent(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  const line: Record<string, unknown> = { event, level };
  for (const [key, value] of Object.entries(fields)) {
    if (LOG_FIELDS.has(key) && value !== undefined) line[key] = logValue(key, value);
  }
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(JSON.stringify(line));
}

// Why a response failed, for the request log line; set where the handler knows it.
const responseErrors = new WeakMap<Response, { errorClass: string; reason?: string }>();
// Tenant of the request, once authorizeTenant validated it.
const requestTenants = new WeakMap<Request, string>();

function json(body: unknown, status = 200, errorClass?: string, reason?: string) {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  if (errorClass) responseErrors.set(response, { errorClass, reason });
  return response;
}

// Stripe error code/type, PayPal error name, PostgREST code or the JS error name; never a message or body.
function upstreamCode(detail: unknown): string | undefined {
  if (detail instanceof Error) return detail.name;
  if (typeof detail === 'string') {
    try { return upstreamCode(JSON.parse(detail)); } catch { return undefined; }
  }
  if (!detail || typeof detail !== 'object') return undefined;
  const d = detail as Record<string, any>;
  const code = d.error?.code ?? d.error?.type ?? d.name ?? d.code ?? (typeof d.error === 'string' ? d.error : undefined);
  return typeof code === 'string' ? code : undefined;
}

// Provider and database errors are logged as a code only; the browser gets the German message.
function upstreamError(message: string, detail: unknown, status = 502) {
  return json({ error: message }, status, 'upstream_error', upstreamCode(detail));
}

async function supabaseRequest(env: Env, path: string, token: string, init?: RequestInit) {
  const url = env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
  const anonKey = env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anonKey) throw new Error('Supabase server configuration is missing.');

  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

// The one authorization gate of every admin endpoint: Bearer token, tenantId from the body, then the
// caller's role in that tenant from get_tenant_access_v1 (evaluated by Postgres under the caller's JWT).
// Runs before any provider call. Returns the access context or the error response to send.
async function authorizeTenant(req: Request, env: Env, roles: Role[]): Promise<TenantAccess | Response> {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not authenticated' }, 401, 'unauthorized');

  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  return authorizeTenantBody(req, env, roles, token, body);
}

// The checks of authorizeTenant once the token and the request body (JSON or form fields) are read.
async function authorizeTenantBody(req: Request, env: Env, roles: Role[], token: string, body: Record<string, unknown> | null): Promise<TenantAccess | Response> {
  const tenantId = body?.tenantId;
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return json({ error: 'Tenant fehlt.' }, 400, 'invalid_input');
  requestTenants.set(req, tenantId);
  const source = (body?.source ?? 'api') as Source;
  if (!SOURCES.includes(source)) return json({ error: 'Unbekannte Quelle.' }, 400, 'invalid_input');

  let res: Response;
  try {
    res = await supabaseRequest(env, 'rpc/get_tenant_access_v1', token, {
      method: 'POST',
      body: JSON.stringify({ p_tenant_id: tenantId }),
    });
  } catch (error) {
    return upstreamError('Berechtigung konnte nicht geprüft werden.', error, 503);
  }
  if (res.status === 401 || res.status === 403) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (!res.ok) return upstreamError('Berechtigung konnte nicht geprüft werden.', await res.text(), 503);

  const access = await res.json() as { userId?: string | null; role?: Role | null; tenantActive?: boolean };
  if (!access.userId) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (!access.role || !roles.includes(access.role)) {
    return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
  }
  if (access.tenantActive !== true) {
    return json({ error: 'Dieser Betrieb ist gesperrt. Änderungen sind nicht möglich.' }, 403, 'tenant_suspended');
  }
  return { token, tenantId, userId: access.userId, role: access.role, source, body: body ?? {} };
}

// Reads the tenant's integration row under the caller's JWT (RLS: owners and admins only).
async function readIntegration(env: Env, access: TenantAccess, provider: Provider): Promise<Integration | null | Response> {
  const res = await supabaseRequest(
    env,
    `tenant_integrations?tenant_id=eq.${encodeURIComponent(access.tenantId)}&provider=eq.${provider}&select=external_account_id,status,configuration,last_error&limit=1`,
    access.token,
  );
  if (!res.ok) return upstreamError('Integration konnte nicht geladen werden.', await res.text(), 503);
  return (await res.json() as Integration[])[0] ?? null;
}

function serviceHeaders(env: Env) {
  return {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'content-type': 'application/json',
  };
}

// A service-role RPC; only for the RPCs granted to service_role, which check the acting user themselves.
async function serviceRpc(env: Env, name: string, args: Record<string, unknown>) {
  const url = env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
  return fetch(`${url}/rest/v1/rpc/${name}`, { method: 'POST', headers: serviceHeaders(env), body: JSON.stringify(args) });
}

// The only write path for tenant_integrations: save_tenant_integration_v1 with the service role. The RPC
// re-checks that the acting user is owner/admin of the active tenant and audits account and status changes.
// externalAccountId null keeps the bound account.
async function saveIntegration(
  env: Env,
  access: TenantAccess,
  provider: Provider,
  change: { externalAccountId?: string | null; status: string; configuration?: Record<string, unknown>; lastError?: string | null },
): Promise<Response | null> {
  const res = await serviceRpc(env, 'save_tenant_integration_v1', {
    p_actor_user_id: access.userId,
    p_tenant_id: access.tenantId,
    p_provider: provider,
    p_external_account_id: change.externalAccountId ?? null,
    p_status: change.status,
    p_configuration: change.configuration ?? null,
    p_last_error: change.lastError ?? null,
    p_source: access.source,
  });
  if (res.ok) return null;
  const detail = await res.text();
  if (res.status === 409) {
    return upstreamError('Dieses Zahlungskonto ist bereits mit einem anderen Betrieb verbunden.', detail, 409);
  }
  return upstreamError('Integration konnte nicht gespeichert werden.', detail, 500);
}

function missingServiceConfig(env: Env) {
  return !env.VITE_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY;
}

async function stripeApi(env: Env, path: string, init?: { method?: string; body?: URLSearchParams; headers?: Record<string, string> }) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: init?.method ?? 'GET',
    headers: {
      authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
      ...(init?.body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...(init?.headers ?? {}),
    },
    body: init?.body,
  });
  return { ok: res.ok, payload: await res.json().catch(() => ({})) as Record<string, any> };
}

async function stripeConnect(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (!env.STRIPE_SECRET_KEY || missingServiceConfig(env)) {
    return json({ error: 'Stripe ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  }

  const existing = await readIntegration(env, access, 'stripe');
  if (existing instanceof Response) return existing;

  let accountId = existing?.external_account_id ?? null;
  if (accountId) {
    // Only continue onboarding for an account the platform created for this tenant. Any other stored
    // account (bound before integrations were server-managed) is replaced by a new one below.
    const account = await stripeApi(env, `accounts/${encodeURIComponent(accountId)}`);
    if (!account.ok) return upstreamError('Stripe-Konto konnte nicht geladen werden.', account.payload);
    if (account.payload.metadata?.tenant_id !== access.tenantId) {
      logEvent('warn', 'stripe_account_replaced', { reason: 'account_not_owned_by_tenant', tenantId: access.tenantId });
      accountId = null;
    }
  }
  if (!accountId) {
    // The idempotency key makes double clicks and retries after a failed save reuse one account.
    const create = await stripeApi(env, 'accounts', {
      method: 'POST',
      headers: { 'idempotency-key': `koefteman-connect-account-${access.tenantId}` },
      body: new URLSearchParams({
        type: 'express',
        'capabilities[card_payments][requested]': 'true',
        'capabilities[transfers][requested]': 'true',
        'metadata[tenant_id]': access.tenantId,
      }),
    });
    if (!create.ok || !create.payload.id) return upstreamError('Stripe-Konto konnte nicht erstellt werden.', create.payload);
    accountId = create.payload.id as string;

    const saveError = await saveIntegration(env, access, 'stripe', { externalAccountId: accountId, status: 'pending' });
    if (saveError) return saveError;
  }

  // Existing accounts may have been created before payment capabilities were requested.
  // Request them before creating a fresh onboarding link so Stripe can collect
  // any additional requirements needed for card payments and transfers.
  const capabilityUpdate = await stripeApi(env, `accounts/${encodeURIComponent(accountId)}`, {
    method: 'POST',
    body: new URLSearchParams({
      'capabilities[card_payments][requested]': 'true',
      'capabilities[transfers][requested]': 'true',
    }),
  });
  if (!capabilityUpdate.ok) {
    return upstreamError('Stripe-Zahlungsfunktionen konnten nicht angefordert werden.', capabilityUpdate.payload);
  }

  const origin = new URL(req.url).origin;
  const link = await stripeApi(env, 'account_links', {
    method: 'POST',
    body: new URLSearchParams({
      account: accountId,
      refresh_url: `${origin}/?stripe=refresh`,
      return_url: `${origin}/?stripe=return`,
      type: 'account_onboarding',
    }),
  });
  if (!link.ok || !link.payload.url) return upstreamError('Stripe-Onboarding konnte nicht gestartet werden.', link.payload);

  return json({ url: link.payload.url });
}

async function stripeStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;

  const existing = await readIntegration(env, access, 'stripe');
  if (existing instanceof Response) return existing;
  if (!existing?.external_account_id) return json({ status: existing?.status ?? 'not_connected', connected: false });
  if (!env.STRIPE_SECRET_KEY || missingServiceConfig(env)) {
    return json({ error: 'Stripe ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  }

  const account = await stripeApi(env, `accounts/${encodeURIComponent(existing.external_account_id)}`);
  if (!account.ok) return upstreamError('Stripe-Status konnte nicht geladen werden.', account.payload);
  if (account.payload.metadata?.tenant_id !== access.tenantId) {
    // A payee this tenant does not own (e.g. bound before integrations were server-managed) stops
    // checkout until an owner reconnects.
    const saveError = await saveIntegration(env, access, 'stripe', { status: 'error', lastError: 'account_not_owned_by_tenant' });
    if (saveError) return saveError;
    return upstreamError('Das hinterlegte Stripe-Konto gehört nicht zu diesem Betrieb.', { tenantId: access.tenantId }, 409);
  }

  const detailsSubmitted = account.payload.details_submitted === true;
  const chargesEnabled = account.payload.charges_enabled === true;
  const payoutsEnabled = account.payload.payouts_enabled === true;
  const connected = detailsSubmitted && chargesEnabled;
  const status = connected ? 'connected' : 'pending';
  const saveError = await saveIntegration(env, access, 'stripe', {
    status,
    configuration: { details_submitted: detailsSubmitted, charges_enabled: chargesEnabled, payouts_enabled: payoutsEnabled },
  });
  if (saveError) return saveError;
  return json({ status, connected, detailsSubmitted, chargesEnabled, payoutsEnabled });
}

// PAYMENT_MODE (wrangler.jsonc vars) selects sandbox or live for both providers. An unset or
// unknown mode, or a Stripe key from the other mode, fails closed before any provider call.
function paymentConfigError(env:Env){
 const mode=env.PAYMENT_MODE;
 if(mode!=='test'&&mode!=='live')return 'PAYMENT_MODE must be test or live';
 if(env.STRIPE_SECRET_KEY&&!new RegExp(`^[rs]k_${mode}_`).test(env.STRIPE_SECRET_KEY))return 'STRIPE_SECRET_KEY does not match PAYMENT_MODE';
 return null;
}
const isPaymentPath=(path:string)=>path.startsWith('/api/stripe/')||path.startsWith('/api/paypal/');
const paypalBase=(env:Env)=>env.PAYMENT_MODE==='live'?'https://api-m.paypal.com':'https://api-m.sandbox.paypal.com';

function paypalConfigured(env: Env) {
  return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET && env.PAYPAL_PARTNER_ID && env.PAYPAL_PARTNER_ATTRIBUTION_ID)
    && !missingServiceConfig(env);
}

async function paypalAccessToken(env: Env) {
  const credentials = btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`);
  const r = await fetch(`${paypalBase(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  const p = await r.json().catch(() => ({})) as { access_token?: string };
  if (!r.ok || !p.access_token) throw new Error(`PayPal token request failed (${r.status})`);
  return p.access_token;
}

function base64url(value: string) {
  return btoa(value).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function paypalAssertion(env: Env) {
  return `${base64url(JSON.stringify({ alg: 'none' }))}.${base64url(JSON.stringify({ iss: env.PAYPAL_CLIENT_ID, payer_id: env.PAYPAL_PARTNER_ID }))}.`;
}

async function paypalPartnerApi(env: Env, path: string) {
  const accessToken = await paypalAccessToken(env);
  const r = await fetch(`${paypalBase(env)}/v1/customer/partners/${encodeURIComponent(env.PAYPAL_PARTNER_ID)}/${path}`, {
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      'paypal-partner-attribution-id': env.PAYPAL_PARTNER_ATTRIBUTION_ID,
      'paypal-auth-assertion': paypalAssertion(env),
    },
  });
  return { status: r.status, payload: await r.json().catch(() => ({})) as Record<string, any> };
}

type MerchantStatus = { tracking_id?: string; payments_receivable?: boolean; primary_email_confirmed?: boolean; oauth_third_party?: unknown };

// Merchant status from PayPal, but only for a merchant that was onboarded for this tenant: the partner
// referral sets tracking_id = tenantId, so PayPal's record is the proof of ownership.
async function paypalOwnedMerchantStatus(env: Env, tenantId: string, merchantId: string): Promise<MerchantStatus | Response> {
  const r = await paypalPartnerApi(env, `merchant-integrations/${encodeURIComponent(merchantId)}`);
  if (r.status !== 200) return upstreamError('PayPal-Händlerstatus konnte nicht geladen werden.', r.payload);
  if (r.payload.tracking_id !== tenantId) {
    return upstreamError('Dieses PayPal-Konto wurde nicht für diesen Betrieb angemeldet.', { merchantId, tenantId }, 409);
  }
  return r.payload as MerchantStatus;
}

function paypalState(status: MerchantStatus) {
  const connected = status.payments_receivable === true && status.primary_email_confirmed === true && Boolean(status.oauth_third_party);
  return {
    connected,
    status: connected ? 'connected' : 'pending',
    configuration: { payments_receivable: status.payments_receivable === true, primary_email_confirmed: status.primary_email_confirmed === true },
  };
}

async function paypalConnect(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (!paypalConfigured(env)) return json({ error: 'PayPal ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');

  const existing = await readIntegration(env, access, 'paypal');
  if (existing instanceof Response) return existing;
  try {
    const accessToken = await paypalAccessToken(env);
    const origin = new URL(req.url).origin;
    const r = await fetch(`${paypalBase(env)}/v2/customer/partner-referrals`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        'paypal-partner-attribution-id': env.PAYPAL_PARTNER_ATTRIBUTION_ID,
      },
      body: JSON.stringify({
        tracking_id: access.tenantId,
        operations: [{
          operation: 'API_INTEGRATION',
          api_integration_preference: {
            rest_api_integration: { integration_method: 'PAYPAL', integration_type: 'THIRD_PARTY', third_party_details: { features: ['PAYMENT', 'REFUND'] } },
          },
        }],
        products: ['PPCP'],
        legal_consents: [{ type: 'SHARE_DATA_CONSENT', granted: true }],
        partner_config_override: { return_url: `${origin}/?paypal=return`, return_url_description: 'Zurück zu Köfteman' },
      }),
    });
    const p = await r.json().catch(() => ({})) as { links?: Array<{ href: string; rel: string }> };
    const action = p.links?.find(x => x.rel === 'action_url')?.href;
    if (!r.ok || !action) return upstreamError('PayPal-Onboarding konnte nicht gestartet werden.', p);
    // A connected payee keeps taking payments while the owner revisits PayPal.
    if (existing?.status !== 'connected') {
      const saveError = await saveIntegration(env, access, 'paypal', { status: 'pending' });
      if (saveError) return saveError;
    }
    return json({ url: action });
  } catch (error) {
    return upstreamError('PayPal-Onboarding konnte nicht gestartet werden.', error);
  }
}

// Return from PayPal onboarding. The merchant is looked up by tracking_id = tenantId; a merchantIdInPayPal
// from the browser is never bound, only compared, so a crafted link cannot redirect the payee.
async function paypalComplete(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (!paypalConfigured(env)) return json({ error: 'PayPal ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');

  try {
    const lookup = await paypalPartnerApi(env, `merchant-integrations?tracking_id=${encodeURIComponent(access.tenantId)}`);
    if (lookup.status === 404) {
      return json({ error: 'Für diesen Betrieb wurde bei PayPal noch kein Händlerkonto angemeldet.' }, 409);
    }
    const merchantId = lookup.payload.merchant_id;
    if (lookup.status !== 200 || typeof merchantId !== 'string' || !merchantId || lookup.payload.tracking_id !== access.tenantId) {
      return upstreamError('PayPal-Händlerkonto konnte nicht ermittelt werden.', lookup.payload);
    }
    const hint = access.body.merchantIdInPayPal;
    if (hint !== undefined && hint !== merchantId) {
      return upstreamError('Die PayPal-Rückgabe passt nicht zu diesem Betrieb.', { hint, merchantId, tenantId: access.tenantId }, 409);
    }

    const status = await paypalOwnedMerchantStatus(env, access.tenantId, merchantId);
    if (status instanceof Response) return status;
    const state = paypalState(status);
    const saveError = await saveIntegration(env, access, 'paypal', {
      externalAccountId: merchantId,
      status: state.status,
      configuration: state.configuration,
    });
    if (saveError) return saveError;
    return json({ status: state.status, connected: state.connected });
  } catch (error) {
    return upstreamError('PayPal-Status konnte nicht geprüft werden.', error);
  }
}

async function paypalStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;

  const existing = await readIntegration(env, access, 'paypal');
  if (existing instanceof Response) return existing;
  if (existing?.configuration?.mode === 'direct') return json(paypalDirectState(env, existing));
  if (!existing?.external_account_id) return json({ status: existing?.status ?? 'not_connected', connected: false, environment: paypalEnvironment(env) });
  if (!paypalConfigured(env)) return json({ error: 'PayPal ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');

  try {
    const status = await paypalOwnedMerchantStatus(env, access.tenantId, existing.external_account_id);
    if (status instanceof Response) {
      if (status.status === 409) {
        const saveError = await saveIntegration(env, access, 'paypal', { status: 'error', lastError: 'merchant_not_onboarded_for_tenant' });
        if (saveError) return saveError;
      }
      return status;
    }
    const state = paypalState(status);
    const saveError = await saveIntegration(env, access, 'paypal', { status: state.status, configuration: state.configuration });
    if (saveError) return saveError;
    return json({ status: state.status, connected: state.connected });
  } catch (error) {
    return upstreamError('PayPal-Status konnte nicht geprüft werden.', error);
  }
}

// ---------------------------------------------------------------------------------------------
// PayPal direct mode (migration 202610191001, docs/PAYPAL_DIREKT.md): the restaurant enters the client ID,
// client secret and webhook ID of its own PayPal Business REST app; payments go straight into its own PayPal
// account. The client ID is the bound account: one PayPal app serves one restaurant. The Worker verifies the app with PayPal for the environment PAYMENT_MODE selects before
// save_paypal_direct_credentials_v1 stores the secret in Vault. The secret is never logged, never stored
// outside Vault and never returned; status answers carry the client ID, webhook ID and environment only.
// ---------------------------------------------------------------------------------------------
const PAYPAL_WEBHOOK_EVENTS = ['PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.CAPTURE.DENIED', 'PAYMENT.CAPTURE.PENDING'];
const PAYPAL_CLIENT_ID = /^[A-Za-z0-9_-]{16,128}$/;
const PAYPAL_CLIENT_SECRET = /^[A-Za-z0-9_.-]{16,512}$/;
const PAYPAL_WEBHOOK_ID = /^[A-Za-z0-9-]{6,64}$/;
const paypalEnvironment = (env: Env) => env.PAYMENT_MODE === 'live' ? 'live' : 'sandbox';

function paypalDirectState(env: Env, integration: Integration) {
  const c = integration.configuration ?? {};
  const environmentMatches = c.environment === paypalEnvironment(env);
  return {
    mode: 'direct', status: integration.status, connected: integration.status === 'connected' && environmentMatches,
    environment: paypalEnvironment(env), credentialsEnvironment: c.environment ?? null, environmentMatches,
    clientId: integration.external_account_id, webhookId: c.webhook_id ?? null, verifiedAt: c.verified_at ?? null,
  };
}

// Checks the app with PayPal, without creating anything: the OAuth token (credentials and environment) and
// the webhook (belongs to this app, points to /api/paypal/webhook, sends the capture events). Returns an error
// response, or null when both checks pass.
async function verifyPayPalDirect(env: Env, clientId: string, clientSecret: string, webhookId: string): Promise<Response | null> {
  const where = paypalEnvironment(env) === 'live' ? 'Live' : 'Sandbox';
  const tokenResponse = await fetch(`${paypalBase(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  const token = (await tokenResponse.json().catch(() => ({})) as { access_token?: string }).access_token;
  if (tokenResponse.status === 401 || tokenResponse.status === 400) {
    return json({ error: `PayPal lehnt Client-ID oder Secret ab. Bitte die Zugangsdaten einer ${where}-App eintragen.`, code: 'invalid_credentials' }, 400, 'invalid_input', 'paypal_invalid_credentials');
  }
  if (!tokenResponse.ok || !token) return upstreamError('PayPal ist gerade nicht erreichbar. Bitte später erneut prüfen.', { name: `token_${tokenResponse.status}` });

  const hook = await fetch(`${paypalBase(env)}/v1/notifications/webhooks/${encodeURIComponent(webhookId)}`, { headers: { authorization: `Bearer ${token}` } });
  const webhook = await hook.json().catch(() => ({})) as { url?: string; event_types?: Array<{ name?: string }> };
  if (hook.status === 404 || hook.status === 400) {
    return json({ error: 'Diese Webhook-ID gibt es in dieser PayPal-App nicht. Bitte die ID des Webhooks dieser App eintragen.', code: 'invalid_webhook' }, 400, 'invalid_input', 'paypal_unknown_webhook');
  }
  if (!hook.ok) return upstreamError('Der PayPal-Webhook konnte nicht geprüft werden.', { name: `webhook_${hook.status}` });
  let path = '';
  try { path = new URL(webhook.url ?? '').pathname; } catch { path = ''; }
  if (path !== '/api/paypal/webhook') {
    return json({ error: 'Die Webhook-URL muss auf /api/paypal/webhook deines Shops zeigen.', code: 'invalid_webhook' }, 400, 'invalid_input', 'paypal_webhook_url');
  }
  const events = new Set((webhook.event_types ?? []).map(e => e?.name));
  const missing = events.has('*') ? [] : PAYPAL_WEBHOOK_EVENTS.filter(e => !events.has(e));
  if (missing.length) {
    return json({ error: `Dem Webhook fehlen Ereignisse: ${missing.join(', ')}.`, code: 'invalid_webhook' }, 400, 'invalid_input', 'paypal_webhook_events');
  }
  return null;
}

// POST /api/paypal/direct {tenantId, clientId, clientSecret, webhookId, source}: owner/admin verify and save the
// restaurant's own PayPal app. The same endpoint serves the admin UI, API and AI.
async function paypalDirectSave(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: 'PayPal ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const { clientId, clientSecret, webhookId } = access.body;
  if (typeof clientId !== 'string' || !PAYPAL_CLIENT_ID.test(clientId.trim()) || typeof clientSecret !== 'string' || !PAYPAL_CLIENT_SECRET.test(clientSecret.trim())
    || typeof webhookId !== 'string' || !PAYPAL_WEBHOOK_ID.test(webhookId.trim())) {
    return json({ error: 'Bitte Client-ID, Secret und Webhook-ID vollständig aus der PayPal-App kopieren.', code: 'invalid_input' }, 400, 'invalid_input');
  }

  let failed: Response | null;
  try {
    failed = await verifyPayPalDirect(env, clientId.trim(), clientSecret.trim(), webhookId.trim());
  } catch (error) {
    return upstreamError('PayPal ist gerade nicht erreichbar. Bitte später erneut prüfen.', error);
  }
  if (failed) return failed;
  const environment = paypalEnvironment(env);

  const res = await serviceRpc(env, 'save_paypal_direct_credentials_v1', {
    p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_client_id: clientId.trim(),
    p_client_secret: clientSecret.trim(), p_webhook_id: webhookId.trim(), p_environment: environment, p_source: access.source,
  });
  if (!res.ok) {
    const detail = await res.text();
    if (res.status === 409) return upstreamError('Diese PayPal-App ist bereits mit einem anderen Betrieb verbunden.', detail, 409);
    if (res.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    return upstreamError('PayPal-Zugangsdaten konnten nicht gespeichert werden.', detail, 500);
  }
  const saved = await readIntegration(env, access, 'paypal');
  if (saved instanceof Response) return saved;
  return json({ verified: true, ...paypalDirectState(env, saved ?? { external_account_id: clientId.trim(), status: 'connected' }) });
}

// POST /api/paypal/disconnect {tenantId, source}: owner/admin remove the PayPal connection (Vault secret deleted).
async function paypalDisconnect(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: 'PayPal ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const res = await serviceRpc(env, 'clear_paypal_direct_credentials_v1', { p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_source: access.source });
  if (!res.ok) {
    if (res.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    return upstreamError('PayPal konnte nicht getrennt werden.', await res.text(), 500);
  }
  return json({ status: 'not_connected', connected: false, environment: paypalEnvironment(env) });
}

// ---------------------------------------------------------------------------------------------
// Werbe-Tracking, step 1 (migration 202610281401_ad_channels.sql, docs/WERBE_TRACKING.md): the access tokens of the Meta
// Conversions API and the TikTok Events API, and "Testereignis senden". The other settings of a channel (IDs, switches,
// test mode) go through the member RPC set_ad_channel_v1, which the admin UI, API and AI call directly. A Meta token is
// checked with the Graph API (GET of the dataset) before save_ad_channel_token_v1 stores it in Vault: a rejected token
// or an unknown dataset is refused, a token Meta allows to send events but not to read the dataset (the scope-less token
// "Zugriffstoken generieren" in the Events Manager creates) is stored as not yet verified. TikTok has no read call for an
// Events API token. An unverified token is checked by the first test event. Meta's error code and subcode go into the
// German message and the log line, never Meta's message or response body. Tokens are never logged or
// returned, and they are entered in the admin form only: a caller that declares source "ai" is refused. A test event is
// a synthetic Purchase (0.01 EUR, random event ID, no customer data) with the channel's test event code, so it shows only
// under "Ereignisse testen"; it is sent only while test mode is on. Both endpoints are owner/admin only.
// ---------------------------------------------------------------------------------------------
type AdProvider = 'meta' | 'tiktok';
type AdTestResult = 'ok' | 'token_invalid' | 'pixel_unknown' | 'rejected';
type AdChannel = { provider: string; pixelId?: string | null };
const AD_TOKEN_PROVIDERS: AdProvider[] = ['meta', 'tiktok'];
const AD_NAMES: Record<AdProvider, string> = { meta: 'Meta', tiktok: 'TikTok' };
const AD_TOKEN = /^[A-Za-z0-9._~+/=|-]{20,2048}$/;
const META_GRAPH = 'https://graph.facebook.com/v23.0';
const TIKTOK_EVENTS = 'https://business-api.tiktok.com/open_api/v1.3/event/track/';
const ADS_NOT_CONFIGURED = 'Werbe-Tracking ist serverseitig noch nicht konfiguriert.';
const AD_TEST_MESSAGES: Record<AdTestResult, string> = {
  ok: 'Testereignis angekommen. Es erscheint im Reiter „Ereignisse testen“ des Anbieters.',
  token_invalid: 'Der Anbieter lehnt den Zugriffsschlüssel ab. Bitte einen neuen Schlüssel erzeugen und speichern.',
  pixel_unknown: 'Der Anbieter kennt diese Pixel-/Dataset-ID nicht oder der Schlüssel gehört nicht dazu. Bitte die ID prüfen.',
  rejected: 'Der Anbieter hat das Testereignis abgelehnt. Bitte ID, Schlüssel und Test-Code prüfen.',
};

// A database refusal of the ad channel RPCs as German message; never a body.
function adFailure(error: unknown): Response {
  if (error instanceof RpcError) {
    if (error.code === '42501' || error.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    if (error.code === '22023') return json({ error: 'Ungültige Eingabe.', code: error.hint ?? 'invalid_input' }, 400, 'invalid_input', error.hint);
    if (error.code === 'P0002') return json({ error: 'Dieser Kanal ist noch nicht eingerichtet.', code: 'not_found' }, 404, 'invalid_input', 'not_found');
  }
  return upstreamError('Werbe-Kanal konnte nicht gespeichert werden.', error, 500);
}

// The channels as get_ad_channels_v1 returns them under the caller's JWT (owner/admin), never with a token.
async function adChannels(env: Env, access: TenantAccess): Promise<{ channels: AdChannel[] } | Response> {
  const res = await supabaseRequest(env, 'rpc/get_ad_channels_v1', access.token, {
    method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, p_source: access.source }),
  });
  if (!res.ok) return upstreamError('Werbe-Kanäle konnten nicht geladen werden.', await res.text(), 503);
  return await res.json() as { channels: AdChannel[] };
}

// A provider's answer; for Meta with its numeric error code and subcode (only these two numbers are read from a refusal).
type AdOutcome = { result: AdTestResult; code?: number; subcode?: number };
const metaNumber = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;

// Meta's answer to an event: 190 is a rejected token, 100/33 and 803 an unknown dataset or one this token cannot reach
// (10/200: no permission for it). Throws on an outage, so nothing is recorded.
async function metaOutcome(res: Response): Promise<AdOutcome> {
  if (res.ok) return { result: 'ok' };
  if (res.status >= 500) throw new Error(`meta_${res.status}`);
  const error = (await res.json().catch(() => ({})) as { error?: { code?: unknown; error_subcode?: unknown } }).error ?? {};
  const code = metaNumber(error.code), subcode = metaNumber(error.error_subcode);
  const result: AdTestResult = code === 190 ? 'token_invalid'
    : code === 803 || code === 10 || code === 200 || (code === 100 && subcode === 33) ? 'pixel_unknown' : 'rejected';
  return { result, code, subcode };
}

async function metaResult(res: Response): Promise<AdTestResult> {
  return (await metaOutcome(res)).result;
}

// " (Meta-Fehler 100, Untercode 33)" for the German message; empty without a code.
function metaCodeText({ code, subcode }: { code?: number; subcode?: number }): string {
  if (code === undefined) return '';
  return ` (Meta-Fehler ${code}${subcode === undefined ? '' : `, Untercode ${subcode}`})`;
}

// "100.33" for the log line.
function metaCodeLog({ code, subcode }: { code?: number; subcode?: number }): string | undefined {
  return code === undefined ? undefined : subcode === undefined ? `${code}` : `${code}.${subcode}`;
}

// TikTok answers 200 with its own code: 0 is success, 40001 and 401xx a missing, wrong or revoked token, and a
// parameter error naming the pixel an unknown pixel code.
async function tiktokResult(res: Response): Promise<AdTestResult> {
  if (res.status >= 500) throw new Error(`tiktok_${res.status}`);
  const body = await res.json().catch(() => ({})) as { code?: number; message?: string };
  if (res.ok && body.code === 0) return 'ok';
  if (res.status === 401 || body.code === 40001 || (typeof body.code === 'number' && body.code >= 40100 && body.code < 40200)) return 'token_invalid';
  if (/pixel|event_source_id/i.test(body.message ?? '')) return 'pixel_unknown';
  return 'rejected';
}

// The token check before saving (GET /{dataset-id}, sends no event). "ok": the token reads the dataset. "unverified": Meta
// refuses the read with a permission error (3, 10, 100 without subcode 33, 200-299), as it does for the scope-less token
// of the Events Manager, which may still send events; the first test event checks it. Refused: 190 (token_invalid),
// 100/33 and 803 (pixel_unknown: no such dataset, or one this token cannot reach) and every other code (rejected).
type MetaTokenCheck = { result: 'ok' | 'unverified' | Exclude<AdTestResult, 'ok'>; code?: number; subcode?: number };
async function metaCheckToken(token: string, pixelId: string): Promise<MetaTokenCheck> {
  const answer = await metaOutcome(await fetch(`${META_GRAPH}/${encodeURIComponent(pixelId)}?fields=id`, { headers: { authorization: `Bearer ${token}` } }));
  const { code, subcode } = answer;
  if (answer.result === 'ok' || answer.result === 'token_invalid' || code === 803 || (code === 100 && subcode === 33)) return answer;
  if (code === 3 || code === 10 || code === 100 || (code !== undefined && code >= 200 && code < 300)) return { result: 'unverified', code, subcode };
  return { result: 'rejected', code, subcode };
}
const AD_TOKEN_MESSAGES: Record<Exclude<MetaTokenCheck['result'], 'ok'>, string> = {
  unverified: 'Zugriffsschlüssel hinterlegt, aber noch nicht geprüft: Meta erlaubt diesem Schlüssel nur das Senden von Ereignissen, nicht das Lesen des Datasets{code}. Bitte mit „Testereignis senden“ prüfen.',
  token_invalid: 'Meta lehnt den Zugriffsschlüssel ab{code}. Bitte einen neuen Schlüssel erzeugen und speichern.',
  pixel_unknown: 'Meta kennt diese Dataset-ID nicht oder der Schlüssel gehört nicht dazu{code}. Bitte die ID prüfen.',
  rejected: 'Meta hat die Prüfung des Zugriffsschlüssels abgelehnt{code}. Bitte Dataset-ID und Schlüssel prüfen.',
};

async function shopUrl(env: Env, access: TenantAccess): Promise<string> {
  const res = await supabaseRequest(env, `tenants?id=eq.${encodeURIComponent(access.tenantId)}&select=domain&limit=1`, access.token);
  const domain = res.ok ? (await res.json() as Array<{ domain?: string | null }>)[0]?.domain : null;
  return domain && DOMAIN.test(domain) ? `https://${domain}/` : 'https://example.invalid/';
}

// The synthetic Purchase of "Testereignis senden": 0.01 EUR, a random event ID and, as the one identifier both
// providers require, the hash of that ID; no customer data. Always with the test event code.
async function sendAdTestEvent(provider: AdProvider, token: string, pixelId: string, testEventCode: string, url: string): Promise<AdOutcome> {
  const eventId = crypto.randomUUID();
  const externalId = await sha256Hex(new TextEncoder().encode(`test:${eventId}`));
  const eventTime = Math.floor(Date.now() / 1000);
  const userAgent = 'Mozilla/5.0 (compatible; KoeftemanAdminTest/1.0)';
  if (provider === 'meta') {
    return metaOutcome(await fetch(`${META_GRAPH}/${encodeURIComponent(pixelId)}/events`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ test_event_code: testEventCode, data: [{ event_name: 'Purchase', event_time: eventTime, event_id: eventId,
        action_source: 'website', event_source_url: url, user_data: { external_id: [externalId], client_user_agent: userAgent },
        custom_data: { currency: 'EUR', value: 0.01, order_id: eventId } }] }),
    }));
  }
  return { result: await tiktokResult(await fetch(TIKTOK_EVENTS, {
    method: 'POST', headers: { 'access-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({ event_source: 'web', event_source_id: pixelId, test_event_code: testEventCode, data: [{ event: 'CompletePayment',
      event_time: eventTime, event_id: eventId, user: { external_id: externalId, user_agent: userAgent }, page: { url },
      properties: { currency: 'EUR', value: 0.01, order_id: eventId } }] }),
  })) };
}

function adProvider(body: Record<string, unknown>): AdProvider | Response {
  const provider = body.provider;
  if (provider === 'google_ads' || provider === 'google_analytics') {
    return json({ error: 'Google Ads und Google Analytics brauchen keinen Zugriffsschlüssel und haben keinen Test-Code. Die Prüfung läuft im Browser mit dem Google Tag Assistant.', code: 'not_supported' },
      400, 'invalid_input', 'ads_not_supported');
  }
  if (!AD_TOKEN_PROVIDERS.includes(provider as AdProvider)) return json({ error: 'Unbekannter Werbe-Kanal.', code: 'invalid_input' }, 400, 'invalid_input');
  return provider as AdProvider;
}

// POST /api/ads/token {tenantId, provider: meta|tiktok, token, source}: owner/admin check and store an access token.
async function adTokenSave(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (access.source === 'ai') {
    return json({ error: 'Zugriffsschlüssel werden nur im Admin-Formular eingetragen, nicht über die KI.', code: 'ai_not_allowed' }, 403, 'forbidden', 'ads_token_ai');
  }
  if (missingServiceConfig(env)) return json({ error: ADS_NOT_CONFIGURED }, 503, 'config_missing');
  const provider = adProvider(access.body);
  if (provider instanceof Response) return provider;
  const token = typeof access.body.token === 'string' ? access.body.token.trim() : '';
  if (!AD_TOKEN.test(token)) {
    return json({ error: `Bitte den Zugriffsschlüssel vollständig aus dem ${AD_NAMES[provider]} Events Manager kopieren.`, code: 'invalid_input' }, 400, 'invalid_input');
  }
  let verified = false, message: string | undefined;
  if (provider === 'meta') {
    const current = await adChannels(env, access);
    if (current instanceof Response) return current;
    const pixelId = current.channels.find(c => c.provider === 'meta')?.pixelId;
    if (!pixelId) return json({ error: 'Bitte zuerst die Dataset-ID speichern; der Schlüssel wird damit geprüft.', code: 'pixel_id_missing' }, 409, 'invalid_input', 'pixel_id_missing');
    let check: MetaTokenCheck;
    try { check = await metaCheckToken(token, pixelId); } catch (error) { return upstreamError('Meta ist gerade nicht erreichbar. Bitte später erneut prüfen.', error); }
    const metaCode = metaCodeLog(check);
    const reason = `meta_${check.result}${metaCode ? `:${metaCode}` : ''}`;
    if (check.result !== 'ok') {
      const text = AD_TOKEN_MESSAGES[check.result].replace('{code}', metaCodeText(check));
      if (check.result !== 'unverified') {
        return json({ error: text, code: check.result }, 400, 'invalid_input', reason);
      }
      logEvent('warn', 'ads_token_check', { provider, outcome: 'unverified', reason, tenantId: access.tenantId });
      message = text;
    }
    verified = check.result === 'ok';
  }
  try {
    await serviceRpcJson(env, 'save_ad_channel_token_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_provider: provider, p_token: token, p_verified: verified, p_source: access.source,
    });
  } catch (error) { return adFailure(error); }
  const channels = await adChannels(env, access);
  if (channels instanceof Response) return channels;
  return json({ verified, ...(message ? { message } : {}), ...channels });
}

// POST /api/ads/test {tenantId, provider: meta|tiktok, source}: owner/admin (also through the AI) send a test event.
async function adTestEvent(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: ADS_NOT_CONFIGURED }, 503, 'config_missing');
  const provider = adProvider(access.body);
  if (provider instanceof Response) return provider;
  let channel: { token?: string; pixelId?: string | null; testMode?: boolean; testEventCode?: string | null } | null;
  try {
    channel = await serviceRpcJson(env, 'ad_channel_token_v1', { p_tenant_id: access.tenantId, p_provider: provider });
  } catch (error) { return adFailure(error); }
  if (!channel?.token) return json({ error: 'Es ist noch kein Zugriffsschlüssel hinterlegt.', code: 'token_missing' }, 409, 'invalid_input', 'ads_token_missing');
  if (!channel.pixelId) return json({ error: 'Bitte zuerst die Pixel-/Dataset-ID speichern.', code: 'pixel_id_missing' }, 409, 'invalid_input', 'pixel_id_missing');
  if (!channel.testMode || !channel.testEventCode) {
    return json({ error: 'Bitte zuerst den Testmodus einschalten und den Test-Code aus „Ereignisse testen“ eintragen. So landet das Testereignis nicht in der Auswertung.',
      code: 'test_mode_off' }, 409, 'invalid_input', 'ads_test_mode_off');
  }
  let outcome: AdOutcome;
  try {
    outcome = await sendAdTestEvent(provider, channel.token, channel.pixelId, channel.testEventCode, await shopUrl(env, access));
  } catch (error) { return upstreamError(`${AD_NAMES[provider]} ist gerade nicht erreichbar. Bitte später erneut versuchen.`, error); }
  const { result } = outcome;
  if (result !== 'ok') {
    const metaCode = metaCodeLog(outcome);
    logEvent('warn', 'ads_test', { provider, outcome: result, ...(metaCode ? { reason: `meta_${result}:${metaCode}` } : {}), tenantId: access.tenantId });
  }
  try {
    await serviceRpcJson(env, 'record_ad_channel_test_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_provider: provider, p_error: result === 'ok' ? null : result, p_source: access.source,
    });
  } catch (error) { return adFailure(error); }
  const channels = await adChannels(env, access);
  if (channels instanceof Response) return channels;
  const message = AD_TEST_MESSAGES[result].replace('. ', `${metaCodeText(outcome)}. `);
  return json({ ok: result === 'ok', result, message, ...channels });
}

// ---------------------------------------------------------------------------------------------
// Werbe-Tracking, step 3 (migration 202610291301_order_ad_events.sql, docs/WERBE_TRACKING.md): the purchase as server
// event. The database queues the outbox job ads.purchase (provider meta or tiktok, subject the order) at the purchase
// moment, only for a visitor who consented to that vendor; the cron sends it while ADS_EVENTS_ENABLED is "true". The
// event ID is the order ID, the same the browser pixel sends, so each provider counts the purchase once (Meta Purchase,
// TikTok CompletePayment). Before sending the handler checks again that the consent still stands, the channel is on
// with server events, the order is not cancelled and the purchase is at most 7 days old (the providers take no older
// event). Customer data only as the hashes the database computed, and only with advanced matching. The channel's test
// event code goes along in test mode. Never logged: token, hashes, IP address, user agent.
// ---------------------------------------------------------------------------------------------
const ADS_PURCHASE = 'ads.purchase';
const AD_EVENT_MAX_AGE_SECONDS = 7 * 86400;
type AdEventResult = AdTestResult | 'rate_limited';
type AdEventContext = {
  event: null | { status: string; eventId: string; queuedAt: string | null; consentGranted: boolean;
    match: { ip?: string; userAgent?: string; fbp?: string; fbc?: string; ttp?: string; ttclid?: string } };
  order?: { id: string; status: string; paymentStatus: string; totalCents: number; currency: string; contents: Array<{ id: string; quantity: number; priceCents: number | null }> };
  user?: { emailHash?: string; phoneHash?: string; phoneE164Hash?: string; externalIdHash?: string };
  channel?: { enabled: boolean; serverEvents: boolean; advancedMatching: boolean };
  shopUrl?: string | null;
};
type AdSendContext = Required<Omit<AdEventContext, 'event' | 'shopUrl'>> & { event: NonNullable<AdEventContext['event']>; shopUrl?: string | null };
const AD_SKIPS: Record<string, string> = {
  nothing_to_send: 'Für diese Bestellung ist kein Kauf-Ereignis offen.',
  consent_withdrawn: 'Die Einwilligung wurde vor dem Senden widerrufen; es wird nichts gesendet.',
  channel_off: 'Der Kanal oder seine Server-Ereignisse sind ausgeschaltet; es wird nichts gesendet.',
  cancelled: 'Die Bestellung wurde vor dem Senden storniert; es wird nichts gesendet.',
  expired: 'Der Kauf liegt mehr als 7 Tage zurück; die Anbieter nehmen ihn nicht mehr an.',
  token_missing: 'Es ist kein Zugriffsschlüssel hinterlegt; es wird nichts gesendet.',
};
const strip = <T extends Record<string, unknown>>(v: T) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== null && x !== '')) as Partial<T>;

// The Meta Conversions API event (POST /{dataset-id}/events).
function metaPurchaseEvent(ctx: AdSendContext, eventTime: number) {
  const { match } = ctx.event, user = ctx.user, contents = ctx.order.contents;
  return strip({
    event_name: 'Purchase', event_time: eventTime, event_id: ctx.event.eventId, action_source: 'website', event_source_url: ctx.shopUrl ?? undefined,
    user_data: strip({ client_ip_address: match.ip, client_user_agent: match.userAgent, fbp: match.fbp, fbc: match.fbc,
      em: user.emailHash ? [user.emailHash] : undefined, ph: user.phoneHash ? [user.phoneHash] : undefined,
      external_id: user.externalIdHash ? [user.externalIdHash] : undefined }),
    custom_data: { currency: ctx.order.currency, value: ctx.order.totalCents / 100, order_id: ctx.order.id, content_type: 'product',
      content_ids: contents.map(c => c.id), num_items: contents.reduce((sum, c) => sum + c.quantity, 0),
      contents: contents.map(c => strip({ id: c.id, quantity: c.quantity, item_price: c.priceCents === null ? undefined : c.priceCents / 100 })) },
  });
}

// The TikTok Events API event (POST /event/track/, event_source web).
function tiktokPurchaseEvent(ctx: AdSendContext, eventTime: number) {
  const { match } = ctx.event, user = ctx.user;
  return strip({
    event: 'CompletePayment', event_time: eventTime, event_id: ctx.event.eventId,
    user: strip({ email: user.emailHash, phone: user.phoneE164Hash, external_id: user.externalIdHash, ttp: match.ttp, ttclid: match.ttclid,
      ip: match.ip, user_agent: match.userAgent }),
    page: ctx.shopUrl ? { url: ctx.shopUrl } : undefined,
    properties: { currency: ctx.order.currency, value: ctx.order.totalCents / 100, order_id: ctx.order.id, content_type: 'product',
      contents: ctx.order.contents.map(c => strip({ content_id: c.id, content_type: 'product', quantity: c.quantity, price: c.priceCents === null ? undefined : c.priceCents / 100 })) },
  });
}

// Sends one purchase. A rate limit (HTTP 429; Meta codes 4, 17, 32, 613, 80004; TikTok 40100) waits; the rest is read as
// for a test event, and an outage throws.
async function sendAdPurchase(provider: AdProvider, token: string, pixelId: string, testEventCode: string | null, ctx: AdSendContext, eventTime: number): Promise<AdEventResult> {
  const res = provider === 'meta'
    ? await fetch(`${META_GRAPH}/${encodeURIComponent(pixelId)}/events`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(strip({ data: [metaPurchaseEvent(ctx, eventTime)], test_event_code: testEventCode ?? undefined })),
    })
    : await fetch(TIKTOK_EVENTS, {
      method: 'POST', headers: { 'access-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(strip({ event_source: 'web', event_source_id: pixelId, test_event_code: testEventCode ?? undefined, data: [tiktokPurchaseEvent(ctx, eventTime)] })),
    });
  if (res.status === 429) return 'rate_limited';
  const body = await res.clone().json().catch(() => ({})) as { code?: number; error?: { code?: number } };
  if (provider === 'meta' && [4, 17, 32, 613, 80004].includes(body.error?.code ?? -1)) return 'rate_limited';
  if (provider === 'tiktok' && body.code === 40100) return 'rate_limited';
  return provider === 'meta' ? metaResult(res) : tiktokResult(res);
}

function adPurchaseHandler(env: Env, provider: AdProvider): JobHandler {
  return async job => {
    const orderId = job.subjectId;
    const log = (outcome: string, errorClass?: string) => logEvent(outcome === 'sent' || outcome === 'skipped' ? 'info' : 'warn', 'ads_event',
      { provider, outcome, ...(errorClass ? { errorClass } : {}), tenantId: job.tenantId });
    const finish = (status: 'sent' | 'skipped' | 'failed', errorCode: string | null, test = false) => serviceRpcJson<boolean>(env, 'finish_order_ad_event_v1', {
      p_tenant_id: job.tenantId, p_provider: provider, p_order_id: orderId, p_status: status, p_error_code: errorCode, p_test: test });
    const skip = async (code: string): Promise<JobResult> => {
      await finish('skipped', code);
      log('skipped', code);
      return { outcome: 'skipped', errorCode: code, message: AD_SKIPS[code], detail: { action: 'skipped' } };
    };
    if (!orderId) return { outcome: 'failed', errorCode: 'no_subject', message: 'Dem Auftrag fehlt die Bestellung.' };
    const ctx = await serviceRpcJson<AdEventContext>(env, 'order_ad_event_context_v1', { p_tenant_id: job.tenantId, p_provider: provider, p_order_id: orderId });
    if (!ctx?.event || ctx.event.status !== 'queued' || !ctx.order || !ctx.channel) {
      return { outcome: 'skipped', errorCode: 'nothing_to_send', message: AD_SKIPS.nothing_to_send, detail: { action: 'skipped' } };
    }
    if (!ctx.event.consentGranted) return skip('consent_withdrawn');
    if (!ctx.channel.enabled || !ctx.channel.serverEvents) return skip('channel_off');
    if (ctx.order.status === 'cancelled' || ['refunded', 'failed'].includes(ctx.order.paymentStatus)) return skip('cancelled');
    const queued = Date.parse(ctx.event.queuedAt ?? '');
    const eventTime = Math.floor((Number.isFinite(queued) ? queued : Date.now()) / 1000);
    if (Math.floor(Date.now() / 1000) - eventTime > AD_EVENT_MAX_AGE_SECONDS) return skip('expired');
    const channel = await serviceRpcJson<{ token?: string; pixelId?: string | null; testMode?: boolean; testEventCode?: string | null } | null>(env,
      'ad_channel_token_v1', { p_tenant_id: job.tenantId, p_provider: provider });
    if (!channel?.token || !channel.pixelId) return skip('token_missing');
    const testCode = channel.testMode && channel.testEventCode ? channel.testEventCode : null;
    const send: AdSendContext = { event: ctx.event, order: ctx.order, user: ctx.user ?? {}, channel: ctx.channel, shopUrl: ctx.shopUrl };
    let result: AdEventResult;
    try {
      result = await sendAdPurchase(provider, channel.token, channel.pixelId, testCode, send, eventTime);
    } catch {
      log('retry', 'unavailable');
      return { outcome: 'retry', errorCode: 'provider_unavailable', message: `${AD_NAMES[provider]} ist gerade nicht erreichbar. Es wird automatisch erneut versucht.` };
    }
    if (result === 'ok') {
      await finish('sent', null, testCode !== null);
      log('sent');
      return { outcome: 'succeeded', detail: { action: testCode ? 'test_sent' : 'sent' } };
    }
    if (result === 'rate_limited') {
      log('deferred', 'rate_limited');
      return { outcome: 'deferred', errorCode: 'rate_limited', retryAfterSeconds: 300, pauseTenant: true, message: `${AD_NAMES[provider]} bittet um eine Pause; es geht gleich weiter.` };
    }
    await finish('failed', result);
    log('failed', result);
    return { outcome: 'failed', errorCode: result, message: AD_TEST_MESSAGES[result].replace('das Testereignis', 'das Kauf-Ereignis') };
  };
}

// Cron (wrangler.jsonc triggers, ADS_EVENTS_ENABLED): the due purchase events of all restaurants, one log line.
async function scheduledAdEvents(env: Env) {
  const started = Date.now();
  const deadline = started + 40000;
  try {
    let count = 0;
    for (const provider of AD_TOKEN_PROVIDERS) {
      const run = await runOutbox({ store: outboxStore(env, provider, null, 60, [ADS_PURCHASE]), handlers: { [ADS_PURCHASE]: adPurchaseHandler(env, provider) }, limit: 50, deadline });
      count += run.claimed;
    }
    logEvent('info', 'cron_job', { job: 'ad_events', outcome: 'ok', count, ms: Date.now() - started });
  } catch (error) {
    logEvent('error', 'cron_job', { job: 'ad_events', outcome: 'failed', errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined, ms: Date.now() - started });
  }
}

// ---------------------------------------------------------------------------------------------
// HelloCash, steps 1 and 2 (migrations 202610201401/202610201402, docs/HELLOCASH.md): connection and online
// articles. The restaurant pastes the API token of its cash register; the Worker checks it with GET /company (and
// whether it may read articles, categories and tax rates) before save_hellocash_connection_v1 stores it in Vault.
// The token is never logged, never returned and leaves Vault only through hellocash_token_v1 for calls made here.
// Matching: a one-time import of HelloCash's articles and categories (stored as a snapshot), proposals by article
// number, EAN and name, and a human who links, creates or unlinks, one by one or all at once (bulk link and bulk
// create, jobs of a batch). Linked products are pushed through the integration outbox (scheduled run below and POST
// /api/hellocash/sync); deviations wait for a human. The scheduled run also reconciles each restaurant's catalog
// every 15 minutes, so the admin always shows how far HelloCash is in sync.
// Every endpoint is owner/admin only and serves the admin UI, API and AI alike.
// ---------------------------------------------------------------------------------------------
const HELLOCASH_TOKEN = /^[A-Za-z0-9._~+/=-]{20,4096}$/;
const HELLOCASH_ID = /^[0-9]{1,20}$/;
const HELLOCASH_READ_PROBES = [['/articles', 'articles:read'], ['/article-categories', 'article_categories:read'], ['/tax-rates', 'tax_rates:read']] as const;
const HELLOCASH_NOT_CONFIGURED = 'HelloCash ist serverseitig noch nicht konfiguriert.';
const HELLOCASH_NOT_CONNECTED = 'HelloCash ist nicht verbunden. Bitte zuerst den API-Token eintragen.';

type HelloCashAttention = { tokenRejected: boolean; failedJobs: number; heldJobs: number; deviations: number; failedReceipts?: number; unclearReceipts?: number };

// The Worker's own switch for receipts (HELLOCASH_RECEIPTS), the second guard behind the platform gate in the database.
const receiptGate = (env: Env): ReceiptGate => env.HELLOCASH_RECEIPTS === 'live' ? 'live' : env.HELLOCASH_RECEIPTS === 'test' ? 'test' : 'off';
const RECEIPT_GATES: ReceiptGate[] = ['off', 'test', 'live'];

// What the platform lets through: the stricter of the database gate (get_platform_receipt_gate_v1, which decides
// whether a receipt is created at all) and HELLOCASH_RECEIPTS. 'off' when the database gate cannot be read.
async function platformReceiptGate(env: Env): Promise<ReceiptGate> {
  const stored = await serviceRpcJson<string>(env, 'get_platform_receipt_gate_v1', {}).catch(() => 'off');
  const database = RECEIPT_GATES.indexOf(stored as ReceiptGate);
  return RECEIPT_GATES[Math.min(database < 0 ? 0 : database, RECEIPT_GATES.indexOf(receiptGate(env)))];
}

function helloCashState(integration: Integration | null, attention: HelloCashAttention, sync: unknown, background: boolean, gate: ReceiptGate) {
  const c = integration?.configuration ?? {};
  return {
    status: integration?.status ?? 'not_connected',
    connected: integration?.status === 'connected',
    companyId: integration?.external_account_id ?? null,
    companyName: typeof c.company_name === 'string' ? c.company_name : null,
    testMode: c.test_mode !== false,
    verifiedAt: typeof c.verified_at === 'string' ? c.verified_at : null,
    missingScopes: Array.isArray(c.missing_scopes) ? c.missing_scopes.filter(s => typeof s === 'string') : [],
    lastError: integration?.last_error ?? null,
    attention,
    sync,
    // Whether the scheduled run works through the jobs and reconciles without anybody on the page.
    background,
    // Receipts: switched on by the restaurant ("Belege an HelloCash"), and which the platform lets through.
    receiptsEnabled: c.receipts_enabled === true,
    receiptGate: gate,
  };
}

// The connection state with what needs a human (hellocash_attention_v1) and the sync status (hellocash_sync_status_v1),
// read under the caller's JWT; the answer of every connection route, so the integration card shows the alarm and how
// far HelloCash is in sync.
async function helloCashStatusResponse(env: Env, access: TenantAccess, extra: Record<string, unknown> = {}): Promise<Response> {
  const integration = await readIntegration(env, access, 'hellocash');
  if (integration instanceof Response) return integration;
  const body = JSON.stringify({ p_tenant_id: access.tenantId });
  const [attention, sync, gate] = await Promise.all([
    supabaseRequest(env, 'rpc/hellocash_attention_v1', access.token, { method: 'POST', body }),
    supabaseRequest(env, 'rpc/hellocash_sync_status_v1', access.token, { method: 'POST', body }),
    platformReceiptGate(env),
  ]);
  if (!attention.ok) return upstreamError('HelloCash-Status konnte nicht geladen werden.', await attention.text(), 503);
  if (!sync.ok) return upstreamError('HelloCash-Status konnte nicht geladen werden.', await sync.text(), 503);
  return json({ ...extra, ...helloCashState(integration, await attention.json() as HelloCashAttention, await sync.json(), env.INTEGRATION_SYNC_ENABLED === 'true', gate) });
}

// A service-role RPC whose JSON answer is needed; throws on failure (the caller turns that into a response).
async function serviceRpcJson<T>(env: Env, name: string, args: Record<string, unknown>): Promise<T> {
  const res = await serviceRpc(env, name, args);
  if (!res.ok) throw new RpcError(name, res.status, await res.text());
  return await res.json() as T;
}

class RpcError extends Error {
  override name = 'RpcError';
  readonly code: string | undefined;
  // The RPC's own snake_case hint (e.g. 'daily_limit'); never a message or a body.
  readonly hint: string | undefined;
  constructor(readonly rpc: string, readonly status: number, detail: string) {
    super(`${rpc} failed (${status})`);
    this.code = upstreamCode(detail);
    let hint: unknown;
    try { hint = JSON.parse(detail).hint; } catch { hint = undefined; }
    this.hint = typeof hint === 'string' && /^[a-z_]{1,40}$/.test(hint) ? hint : undefined;
  }
}

// The answer for an error of an endpoint: HelloCash's refusal in German (with the scope to check), a database
// refusal, or a generic outage. Never a provider or database body.
function helloCashFailure(error: unknown, scope?: string): Response {
  if (error instanceof HelloCashError) {
    const message = helloCashErrorMessage(error, scope);
    if (error.kind === 'rate_limited') {
      const response = json({ error: message, code: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds }, 429, 'upstream_error', 'hellocash_rate_limited');
      response.headers.set('retry-after', String(error.retryAfterSeconds ?? 60));
      return response;
    }
    if (error.kind === 'unauthorized') return json({ error: message, code: 'invalid_token' }, 400, 'invalid_input', 'hellocash_invalid_token');
    if (error.kind === 'forbidden') return json({ error: message, code: 'forbidden', scope }, 400, 'invalid_input', 'hellocash_forbidden');
    if (error.kind === 'not_found') return json({ error: message, code: 'not_found' }, 404, 'invalid_input', 'hellocash_not_found');
    if (error.kind === 'validation') return json({ error: message, code: 'rejected', fields: error.fields }, 422, 'invalid_input', `hellocash_${error.code}`);
    return upstreamError(message, { name: `hellocash_${error.code}` });
  }
  if (error instanceof RpcError) {
    if (error.code === '42501' || error.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    if (error.code === '23505') return json({ error: 'Dieser HelloCash-Eintrag ist schon mit einem anderen Eintrag dieses Betriebs verknüpft.', code: 'already_linked' }, 409, 'invalid_input', 'already_linked');
    if (error.code === 'P0002') return json({ error: 'Nicht gefunden. Bitte die Seite neu laden.', code: 'not_found' }, 404, 'invalid_input', 'not_found');
    if (error.code === '22023') return json({ error: 'Ungültige Eingabe.', code: 'invalid_input' }, 400, 'invalid_input');
    return upstreamError('HelloCash-Daten konnten nicht gespeichert werden.', error, 500);
  }
  return upstreamError('Vorübergehender Fehler bei HelloCash. Bitte erneut versuchen.', error);
}

// The tenant's HelloCash client with the token from Vault, or null when HelloCash is not connected.
async function helloCashClient(env: Env, tenantId: string): Promise<HelloCashClient | null> {
  const credentials = await serviceRpcJson<{ token?: string } | null>(env, 'hellocash_token_v1', { p_tenant_id: tenantId });
  return credentials?.token ? createHelloCashClient({ token: credentials.token }) : null;
}

// Owner/admin access plus a connected HelloCash client, or the response to send.
async function helloCashAccess(req: Request, env: Env): Promise<{ access: TenantAccess; client: HelloCashClient } | Response> {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  let client: HelloCashClient | null;
  try { client = await helloCashClient(env, access.tenantId); } catch (error) { return helloCashFailure(error); }
  if (!client) return json({ error: HELLOCASH_NOT_CONNECTED, code: 'not_connected' }, 409, 'invalid_input', 'hellocash_not_connected');
  return { access, client };
}

// The company behind a token and the read scopes it lacks (each probe is one cheap list call).
async function verifyHelloCash(client: HelloCashClient) {
  const company = await client.getCompany();
  const missingScopes: string[] = [];
  for (const [path, scope] of HELLOCASH_READ_PROBES) if (!(await client.canRead(path))) missingScopes.push(scope);
  return { company, missingScopes };
}

// POST /api/hellocash/status {tenantId}: connection state, test mode, company and what needs a human; never the token.
async function helloCashStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  return helloCashStatusResponse(env, access);
}

// POST /api/hellocash/connect {tenantId, token, testMode?}: checks the token with HelloCash and stores it in Vault.
async function helloCashConnect(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const token = typeof access.body.token === 'string' ? access.body.token.trim() : '';
  if (!HELLOCASH_TOKEN.test(token)) {
    return json({ error: 'Bitte den API-Token vollständig aus HelloCash kopieren (Einstellungen → Allgemein → helloCash API).', code: 'invalid_input' }, 400, 'invalid_input');
  }
  const testMode = access.body.testMode;
  if (testMode !== undefined && typeof testMode !== 'boolean') return json({ error: 'Ungültiger Testmodus.', code: 'invalid_input' }, 400, 'invalid_input');

  let verified: Awaited<ReturnType<typeof verifyHelloCash>>;
  try {
    verified = await verifyHelloCash(createHelloCashClient({ token }));
  } catch (error) {
    if (error instanceof HelloCashError && error.kind === 'unauthorized') {
      return json({ error: 'HelloCash lehnt diesen Token ab. Bitte den Token neu kopieren; ein neu erzeugter Token ersetzt den alten.', code: 'invalid_token' },
        400, 'invalid_input', 'hellocash_invalid_token');
    }
    return helloCashFailure(error, 'company:read');
  }
  try {
    await serviceRpcJson(env, 'save_hellocash_connection_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_token: token, p_company_id: String(verified.company.id),
      p_company_name: verified.company.name.slice(0, 200), p_test_mode: testMode ?? null, p_missing_scopes: verified.missingScopes, p_source: access.source,
    });
  } catch (error) {
    if (error instanceof RpcError && error.code === '23505') {
      return json({ error: 'Diese HelloCash-Firma ist bereits mit einem anderen Betrieb verbunden.', code: 'already_connected' }, 409, 'invalid_input', 'already_connected');
    }
    return helloCashFailure(error);
  }
  return helloCashStatusResponse(env, access, { verified: true });
}

// POST /api/hellocash/check {tenantId}: checks the stored token again and records the result.
async function helloCashCheck(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const integration = await readIntegration(env, access, 'hellocash');
  if (integration instanceof Response) return integration;
  let credentials: { token?: string } | null = null;
  try {
    // An integration marked 'error' (token rejected) has no client; the token is still in Vault until it is replaced.
    if (integration?.external_account_id) credentials = await serviceRpcJson(env, 'hellocash_token_v1', { p_tenant_id: access.tenantId, p_include_rejected: true });
  } catch (error) { return helloCashFailure(error); }
  if (!credentials?.token) return json({ error: HELLOCASH_NOT_CONNECTED, code: 'not_connected' }, 409, 'invalid_input', 'hellocash_not_connected');
  const configuration = integration?.configuration ?? {};
  try {
    const verified = await verifyHelloCash(createHelloCashClient({ token: credentials.token }));
    if (String(verified.company.id) !== integration?.external_account_id) {
      return json({ error: 'Der hinterlegte Token gehört inzwischen zu einer anderen HelloCash-Firma. Bitte den Token neu speichern.', code: 'company_changed' },
        409, 'invalid_input', 'hellocash_company_changed');
    }
    const saveError = await saveIntegration(env, access, 'hellocash', { status: 'connected', configuration: { ...configuration,
      company_name: verified.company.name.slice(0, 200), verified_at: new Date().toISOString(), missing_scopes: verified.missingScopes } });
    if (saveError) return saveError;
  } catch (error) {
    if (error instanceof HelloCashError && error.kind === 'unauthorized') {
      const saveError = await saveIntegration(env, access, 'hellocash', { status: 'error', configuration, lastError: 'token_invalid' });
      if (saveError) return saveError;
    }
    return helloCashFailure(error, 'company:read');
  }
  return helloCashStatusResponse(env, access, { verified: true });
}

// POST /api/hellocash/disconnect {tenantId}: deletes the token; links and open jobs wait for a reconnect.
async function helloCashDisconnect(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  try {
    await serviceRpcJson(env, 'clear_hellocash_connection_v1', { p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_source: access.source });
  } catch (error) { return helloCashFailure(error); }
  return helloCashStatusResponse(env, access);
}

type CatalogState = {
  products: Array<CatalogProduct & { isAvailable: boolean }>;
  categories: Array<{ id: string; name: string; isActive: boolean }>;
  productMappings: Array<{ productId: string; externalId: string; externalCode: string | null; syncStatus: string; lastSyncedAt: string | null;
    lastError: string | null; baseline: unknown; deviation: unknown; checkedAt: string | null }>;
  categoryMappings: Array<{ categoryId: string; externalId: string; externalName: string | null }>;
  remote: Array<{ type: string; id: string; data: Record<string, any> }>;
  importedAt: string | null;
  bulkJobs?: Array<{ subjectId: string; kind: string; status: string; error: string | null }>;
};

// The matching screen: our products and categories with their link or proposal (and an open or failed bulk job), the
// imported HelloCash articles and categories, the articles that stay HelloCash's own (counter or kitchen only) and
// tax rates HelloCash lacks.
function helloCashCatalog(state: CatalogState) {
  const articles = state.remote.filter(r => r.type === 'article').map(r => ({
    id: Number(r.id), name: String(r.data.name ?? ''), code: String(r.data.code ?? ''), ean: String(r.data.ean ?? ''),
    grossSellingPrice: Number(r.data.grossCents ?? 0) / 100, taxRate: Number(r.data.taxRate ?? 0), status: r.data.status === 'inactive' ? 'inactive' as const : 'active' as const,
  }));
  const remoteCategories = state.remote.filter(r => r.type === 'category').map(r => ({
    id: Number(r.id), name: String(r.data.name ?? ''), status: r.data.status === 'inactive' ? 'inactive' as const : 'active' as const,
  }));
  const taxRates = state.remote.filter(r => r.type === 'tax_rate').map(r => ({ taxRate: Number(r.data.taxRate), status: r.data.status === 'inactive' ? 'inactive' as const : 'active' as const }));
  const matches = proposeArticleMatches(state.products, articles, state.productMappings);
  const categoryMatches = proposeCategoryMatches(state.categories, remoteCategories, state.categoryMappings);
  const mappings = new Map(state.productMappings.map(m => [m.productId, m]));
  const involved = new Set<string>();
  for (const match of matches.values()) for (const id of [match.externalId, ...match.candidates.map(c => c.externalId)]) if (id) involved.add(id);
  const bulkJob = (id: string) => (state.bulkJobs ?? []).filter(j => j.subjectId === id).at(-1) ?? null;
  return {
    importedAt: state.importedAt,
    products: state.products.map(p => ({ ...p, mapping: mappings.get(p.id) ?? null, match: matches.get(p.id), bulkJob: bulkJob(p.id) })),
    categories: state.categories.map(c => ({ ...c, mapping: state.categoryMappings.find(m => m.categoryId === c.id) ?? null, match: categoryMatches.get(c.id), bulkJob: bulkJob(c.id) })),
    articles: articles.map(a => ({ ...a, linkedProductId: state.productMappings.find(m => m.externalId === String(a.id))?.productId ?? null })),
    remoteCategories,
    counterOnlyCount: articles.filter(a => !involved.has(String(a.id))).length,
    missingTaxRates: taxRates.length ? missingTaxRates(state.products, taxRates) : [],
  };
}

async function loadHelloCashCatalog(env: Env, tenantId: string) {
  return helloCashCatalog(await serviceRpcJson<CatalogState>(env, 'hellocash_catalog_state_v1', { p_tenant_id: tenantId }));
}

// POST /api/hellocash/catalog {tenantId}: the matching screen from the last import (no HelloCash call).
async function helloCashCatalogRoute(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  try { return json(await loadHelloCashCatalog(env, access.tenantId)); } catch (error) { return helloCashFailure(error); }
}

// Reads all articles, categories and tax rates of the company (read only) and replaces the snapshot. Tax rates are
// optional: without the scope the warning about missing rates is left out. stage.scope names the scope a refusal needs.
async function importHelloCashCatalog(env: Env, access: TenantAccess, client: HelloCashClient, stage: { scope: string }) {
  stage.scope = 'articles:read';
  const articles = await client.listArticles('all');
  stage.scope = 'article_categories:read';
  const categories = await client.listCategories('all');
  const taxRates = await client.listTaxRates().catch(error => {
    if (error instanceof HelloCashError && error.kind === 'forbidden') return [];
    throw error;
  });
  await serviceRpcJson(env, 'store_integration_remote_items_v1', {
    p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_provider: HELLOCASH, p_items: snapshotItems(articles, categories, taxRates), p_source: access.source,
  });
  return { articles: articles.length, categories: categories.length, taxRates: taxRates.length };
}

// POST /api/hellocash/import {tenantId}: reads the company's catalog (read only), replaces the snapshot and answers
// like /catalog.
async function helloCashImport(req: Request, env: Env) {
  const ready = await helloCashAccess(req, env);
  if (ready instanceof Response) return ready;
  const { access, client } = ready;
  const stage = { scope: 'articles:read' };
  try {
    const imported = await importHelloCashCatalog(env, access, client, stage);
    return json({ imported, ...await loadHelloCashCatalog(env, access.tenantId) });
  } catch (error) {
    return helloCashFailure(error, stage.scope);
  }
}

// POST /api/hellocash/bulk {tenantId, kind: 'link' | 'create'}: one action for the whole catalog, run as jobs of one
// batch through the outbox (POST /api/hellocash/sync works them off; the scheduled run too). Progress and result per
// item: integration_batch_v1.
//   link    reads all HelloCash articles first (as /import), then links every category with exactly one active
//           HelloCash category of the same name and queues a link for every product whose article number or EAN
//           points to exactly one free article. Differing values wait for a human; name matches stay proposals.
//   create  queues the creation of every category and product that has no HelloCash link yet. Each job looks in
//           HelloCash first and links what is already there, so nothing is created twice.
async function helloCashBulk(req: Request, env: Env) {
  const ready = await helloCashAccess(req, env);
  if (ready instanceof Response) return ready;
  const { access, client } = ready;
  const kind = access.body.kind;
  if (kind !== 'link' && kind !== 'create') return json({ error: 'Bitte die Aktion angeben (link oder create).', code: 'invalid_input' }, 400, 'invalid_input');
  const stage = { scope: 'articles:read' };
  try {
    let imported: Awaited<ReturnType<typeof importHelloCashCatalog>> | undefined;
    let links: ReturnType<typeof autoLinks> = { products: [], categories: [] };
    if (kind === 'link') {
      imported = await importHelloCashCatalog(env, access, client, stage);
      const state = await serviceRpcJson<CatalogState>(env, 'hellocash_catalog_state_v1', { p_tenant_id: access.tenantId });
      const view = helloCashCatalog(state);
      links = autoLinks(state.products, view.articles, state.productMappings, state.categories, view.remoteCategories, state.categoryMappings);
    }
    const started = await serviceRpcJson<Record<string, unknown>>(env, 'start_hellocash_batch_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_kind: kind, p_links: links.products, p_category_links: links.categories, p_source: access.source,
    });
    return json({ ...started, ...(imported ? { imported } : {}) });
  } catch (error) {
    return helloCashFailure(error, stage.scope);
  }
}

// POST /api/hellocash/link {tenantId, productId, externalId, direction: 'push'|'pull'}: links a product to an article
// after reading the article; 'push' then sends our state, 'pull' takes HelloCash's state into the product (only from
// an article that is active in HelloCash).
async function helloCashLink(req: Request, env: Env) {
  const ready = await helloCashAccess(req, env);
  if (ready instanceof Response) return ready;
  const { access, client } = ready;
  const { productId, externalId, direction } = access.body;
  if (typeof productId !== 'string' || !UUID.test(productId) || typeof externalId !== 'string' || !HELLOCASH_ID.test(externalId)
    || (direction !== 'push' && direction !== 'pull')) {
    return json({ error: 'Bitte Produkt, HelloCash-Artikel und Richtung angeben.', code: 'invalid_input' }, 400, 'invalid_input');
  }
  try {
    const article = await client.getArticle(externalId);
    if (direction === 'pull' && article.status !== 'active') {
      return json({ error: 'Dieser Artikel ist in HelloCash inaktiv. Bitte verknüpfen und unseren Stand übertragen.', code: 'article_inactive' }, 400, 'invalid_input', 'hellocash_article_inactive');
    }
    return json(await serviceRpcJson(env, 'link_hellocash_article_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_product_id: productId, p_external_id: externalId,
      p_external_code: article.code.slice(0, 64), p_remote: articleState(article), p_remote_updated_at: article.updatedAt, p_direction: direction, p_source: access.source,
    }));
  } catch (error) {
    return helloCashFailure(error, 'articles:read');
  }
}

// POST /api/hellocash/create {tenantId, productId}: creates the article for a product HelloCash does not have yet
// and links it. Not repeatable without a duplicate (HelloCash has no idempotency key), so only on this explicit
// action; a link that fails afterwards names the new article so a human links it after the next import.
async function helloCashCreate(req: Request, env: Env) {
  const ready = await helloCashAccess(req, env);
  if (ready instanceof Response) return ready;
  const { access, client } = ready;
  const productId = access.body.productId;
  if (typeof productId !== 'string' || !UUID.test(productId)) return json({ error: 'Bitte ein Produkt angeben.', code: 'invalid_input' }, 400, 'invalid_input');
  let scope = 'article_categories:read';
  let created: Awaited<ReturnType<HelloCashClient['createArticle']>>;
  try {
    const context = await serviceRpcJson<{ product: CatalogProduct | null; category: { id: string; name: string } | null; categoryExternalId: string | null; mapping: unknown }>(
      env, 'hellocash_article_job_context_v1', { p_tenant_id: access.tenantId, p_product_id: productId });
    if (!context.product) return json({ error: 'Produkt nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'not_found');
    if (context.mapping) return json({ error: 'Dieses Produkt ist schon mit HelloCash verknüpft.', code: 'already_linked' }, 409, 'invalid_input', 'already_linked');
    let categoryExternalId = context.categoryExternalId;
    if (context.category && !categoryExternalId) {
      const named = categoriesNamed(await client.listCategories('all'), context.category.name);
      if (named.length <= 1) {
        scope = 'article_categories:write';
        const remote = named[0] ?? await client.createCategory(context.category.name.trim().slice(0, 80));
        categoryExternalId = await serviceRpcJson<string | null>(env, 'record_hellocash_category_v1', {
          p_tenant_id: access.tenantId, p_category_id: context.category.id, p_external_id: String(remote.id), p_external_name: remote.name });
      }
    }
    scope = 'articles:write';
    created = await client.createArticle(articleCreate(context.product, categoryExternalId ?? null));
  } catch (error) {
    return helloCashFailure(error, scope);
  }
  try {
    return json(await serviceRpcJson(env, 'link_hellocash_article_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_product_id: productId, p_external_id: String(created.id),
      p_external_code: created.code.slice(0, 64), p_remote: articleState(created), p_remote_updated_at: created.updatedAt, p_direction: 'none', p_source: access.source,
    }));
  } catch (error) {
    logEvent('error', 'hellocash_create_unlinked', { tenantId: access.tenantId, reason: error instanceof RpcError ? error.code ?? 'rpc' : 'unknown' });
    return json({ error: `Der Artikel wurde in HelloCash angelegt (ID ${created.id}), konnte aber nicht verknüpft werden. Bitte neu einlesen und verknüpfen.`,
      code: 'created_not_linked', externalId: String(created.id) }, 500, 'upstream_error', 'hellocash_created_not_linked');
  }
}

// POST /api/hellocash/unlink {tenantId, productId}: removes the link; the HelloCash article stays as it is.
async function helloCashUnlink(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const productId = access.body.productId;
  if (typeof productId !== 'string' || !UUID.test(productId)) return json({ error: 'Bitte ein Produkt angeben.', code: 'invalid_input' }, 400, 'invalid_input');
  try {
    return json(await serviceRpcJson(env, 'unlink_hellocash_article_v1', { p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_product_id: productId, p_source: access.source }));
  } catch (error) { return helloCashFailure(error); }
}

// POST /api/hellocash/category {tenantId, categoryId, externalId | create: true}: links our category to a HelloCash
// category (checked against HelloCash) or creates one with our name. There is no unlink (the next push would link
// the category again by name); a linked category can be relinked to another one.
async function helloCashCategory(req: Request, env: Env) {
  const ready = await helloCashAccess(req, env);
  if (ready instanceof Response) return ready;
  const { access, client } = ready;
  const { categoryId, externalId, create } = access.body;
  if (typeof categoryId !== 'string' || !UUID.test(categoryId) || (create !== true && (typeof externalId !== 'string' || !HELLOCASH_ID.test(externalId)))) {
    return json({ error: 'Bitte Kategorie und HelloCash-Kategorie angeben.', code: 'invalid_input' }, 400, 'invalid_input');
  }
  let scope = 'article_categories:read';
  try {
    let link: { id: string; name: string };
    if (create === true) {
      const state = await serviceRpcJson<CatalogState>(env, 'hellocash_catalog_state_v1', { p_tenant_id: access.tenantId });
      const category = state.categories.find(c => c.id === categoryId);
      if (!category) return json({ error: 'Kategorie nicht gefunden.', code: 'not_found' }, 404, 'invalid_input', 'not_found');
      scope = 'article_categories:write';
      const remote = await client.createCategory(category.name.trim().slice(0, 80));
      link = { id: String(remote.id), name: remote.name };
    } else {
      const remote = (await client.listCategories('all')).find(c => String(c.id) === externalId);
      if (!remote) return json({ error: 'Diese Kategorie gibt es in HelloCash nicht (mehr). Bitte neu einlesen.', code: 'not_found' }, 404, 'invalid_input', 'hellocash_not_found');
      link = { id: String(remote.id), name: remote.name };
    }
    return json(await serviceRpcJson(env, 'link_hellocash_category_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_category_id: categoryId, p_external_id: link.id,
      p_external_name: link.name, p_source: access.source,
    }));
  } catch (error) {
    return helloCashFailure(error, scope);
  }
}

function helloCashSyncStore(env: Env): HelloCashSyncStore {
  return {
    articleContext: (tenantId, productId) => serviceRpcJson(env, 'hellocash_article_job_context_v1', { p_tenant_id: tenantId, p_product_id: productId }),
    recordArticle: (tenantId, productId, externalId, state, data) => serviceRpcJson(env, 'record_hellocash_article_sync_v1', {
      p_tenant_id: tenantId, p_product_id: productId, p_external_id: externalId, p_state: state, p_baseline: data.baseline ?? null,
      p_remote_updated_at: data.remoteUpdatedAt ?? null, p_deviation: data.deviation ?? null, p_error: data.error ?? null, p_expected: data.expected ?? null,
      p_coming_soon_inactive: data.comingSoonInactive ?? false }),
    recordCategory: (tenantId, categoryId, externalId, name) => serviceRpcJson(env, 'record_hellocash_category_v1', {
      p_tenant_id: tenantId, p_category_id: categoryId, p_external_id: externalId, p_external_name: name }),
    tokenRejected: async tenantId => { await serviceRpc(env, 'record_hellocash_token_rejected_v1', { p_tenant_id: tenantId }); },
    categoryContext: (tenantId, categoryId) => serviceRpcJson(env, 'hellocash_category_job_context_v1', { p_tenant_id: tenantId, p_category_id: categoryId }),
    linkArticle: (tenantId, productId, link) => refusals(serviceRpcJson(env, 'link_hellocash_article_v1', {
      p_actor_user_id: link.actorUserId, p_tenant_id: tenantId, p_product_id: productId, p_external_id: link.externalId, p_external_code: link.code,
      p_remote: link.remote, p_remote_updated_at: link.remoteUpdatedAt, p_direction: link.direction, p_source: link.source, p_deviation: link.deviation ?? null })),
  };
}

// A database refusal of a handler's write (role, conflict, missing record, invalid data) as StoreRefusal, so the job
// stops with the reason instead of being retried.
async function refusals<T>(call: Promise<T>): Promise<T> {
  try { return await call; } catch (error) {
    if (error instanceof RpcError) {
      const reason = error.code === '42501' ? 'forbidden' : error.code === '23505' ? 'conflict' : error.code === 'P0002' ? 'not_found' : error.code === '22023' ? 'invalid' : null;
      if (reason) throw new StoreRefusal(reason);
    }
    throw error;
  }
}

// Receipts (migration 202610231401, docs/BELEGE_KASSE.md): the job context of an order with its receipt lines
// (receiptContext.ts) and the compare-and-set record of each step.
function helloCashReceiptStore(env: Env): ReceiptStore {
  return {
    context: async (tenantId, orderId) => receiptContext(await serviceRpcJson<ReceiptJobContext>(env, 'order_receipt_job_context_v1', {
      p_tenant_id: tenantId, p_provider: HELLOCASH, p_order_id: orderId })),
    record: (receiptId, from, status, data) => serviceRpcJson<boolean>(env, 'record_order_receipt_v1', {
      p_receipt_id: receiptId, p_from: from, p_status: status, p_data: data ?? {} }),
    tokenRejected: async tenantId => { await serviceRpc(env, 'record_hellocash_token_rejected_v1', { p_tenant_id: tenantId }); },
  };
}

function helloCashReceiptJobHandlers(env: Env, clientFor: (tenantId: string) => Promise<HelloCashClient | null>) {
  return helloCashReceiptHandlers({ clientFor, store: helloCashReceiptStore(env), gate: receiptGate(env) });
}

function helloCashReconcileStore(env: Env): ReconcileStore {
  return {
    reconcileState: tenantId => serviceRpcJson(env, 'hellocash_reconcile_state_v1', { p_tenant_id: tenantId }),
    recordReconcile: (tenantId, data) => serviceRpcJson(env, 'record_hellocash_reconcile_v1', {
      p_tenant_id: tenantId, p_items: data.items, p_missing: data.missing, p_drift: data.drift, p_result: data.result }),
  };
}

function helloCashOutboxStore(env: Env, tenantId: string | null, kinds: string[] | null = null): OutboxStore {
  return outboxStore(env, HELLOCASH, tenantId, 120, kinds);
}

// The integration outbox of one provider (all tenants, or one; all job kinds, or only these), through the service-role
// runner RPCs.
function outboxStore(env: Env, provider: string, tenantId: string | null, leaseSeconds: number, kinds: string[] | null = null): OutboxStore {
  return {
    claim: limit => serviceRpcJson(env, 'claim_integration_jobs_v1', {
      p_provider: provider, p_limit: limit, p_lease_seconds: leaseSeconds, p_tenant_id: tenantId, p_kinds: kinds }),
    finish: (job, result) => serviceRpcJson(env, 'finish_integration_job_v1', {
      p_job_id: job.id, p_lease_token: job.leaseToken, p_outcome: result.outcome, p_error_code: result.errorCode ?? null,
      p_message: result.message ?? null, p_retry_after_seconds: result.retryAfterSeconds ?? null, p_detail: result.detail ?? {} }),
  };
}

// One sync pass: the reconcile of restaurants whose catalog was not compared for reconcileAgeSeconds (at most
// reconcileLimit; 0 skips it), then the due jobs of all tenants (or one), then the periodic deviation check of linked
// articles that were not pushed recently (every 15 minutes per article; on demand right away). Clients are built once
// per tenant. A reconcile that fails (HelloCash down, rate limit, a missing scope) is counted and recorded as an
// attempt, so that restaurant is tried again after reconcileAgeSeconds like the others instead of first every pass.
async function runHelloCashSync(env: Env, options: {
  tenantId?: string; limit: number; checkLimit: number; checkAgeSeconds: number; budgetMs: number; reconcileLimit?: number; reconcileAgeSeconds?: number;
}) {
  const deadline = Date.now() + options.budgetMs;
  const clients = new Map<string, Promise<HelloCashClient | null>>();
  const clientFor = (tenantId: string) => {
    if (!clients.has(tenantId)) clients.set(tenantId, helloCashClient(env, tenantId));
    return clients.get(tenantId)!;
  };
  const store = helloCashSyncStore(env);
  const reconcile = { reconciled: 0, failed: 0, missing: 0, deviations: 0, drift: 0 };
  const bookkeeping = async (tenantId: string, outcome: string, write: () => Promise<unknown>) => {
    try {
      await write();
    } catch (error) {
      logEvent('warn', 'cron_job', { job: 'integration_reconcile', outcome, tenantId, reason: error instanceof RpcError ? error.code ?? 'rpc' : 'unknown' });
    }
  };
  const recordAttempt = (tenantId: string, errorCode: string) => bookkeeping(tenantId, 'attempt_not_recorded',
    () => serviceRpcJson(env, 'record_hellocash_reconcile_attempt_v1', { p_tenant_id: tenantId, p_error_code: errorCode }));
  const dueTenants = options.reconcileLimit ? await serviceRpcJson<string[]>(env, 'hellocash_reconcile_due_v1', {
    p_limit: options.reconcileLimit, p_min_age_seconds: options.reconcileAgeSeconds ?? 900, p_tenant_id: options.tenantId ?? null }) : [];
  for (const tenantId of dueTenants) {
    if (Date.now() >= deadline) break;
    try {
      const client = await clientFor(tenantId);
      if (!client) {
        reconcile.failed++;
        await recordAttempt(tenantId, 'not_connected');
        continue;
      }
      const result = await reconcileCatalog({ client, tenantId, store, reconcile: helloCashReconcileStore(env), deadline });
      reconcile.reconciled++;
      reconcile.missing += result.missing;
      reconcile.deviations += result.deviations;
      reconcile.drift += result.drift;
    } catch (error) {
      reconcile.failed++;
      if (error instanceof HelloCashError && error.kind === 'unauthorized') {
        await bookkeeping(tenantId, 'token_rejection_not_recorded', () => store.tokenRejected(tenantId));
      }
      await recordAttempt(tenantId, error instanceof HelloCashError ? `hellocash_${error.kind}` : 'failed');
      logEvent('warn', 'cron_job', { job: 'integration_reconcile', outcome: 'failed', tenantId,
        errorName: error instanceof HelloCashError ? `hellocash_${error.code}` : error instanceof Error ? error.name : typeof error });
    }
  }
  const handlers = { ...helloCashHandlers({ clientFor, store }), ...helloCashReceiptJobHandlers(env, clientFor) };
  const jobs = await runOutbox({ store: helloCashOutboxStore(env, options.tenantId ?? null), handlers, limit: options.limit, deadline });
  const due = options.checkLimit > 0 ? await serviceRpcJson<DueMapping[]>(env, 'hellocash_mappings_due_v1', {
    p_limit: options.checkLimit, p_min_age_seconds: options.checkAgeSeconds, p_tenant_id: options.tenantId ?? null }) : [];
  const checks = await checkDeviations({ clientFor, store, due, deadline });
  return { reconcile, jobs, checks };
}

// POST /api/hellocash/sync {tenantId, check?: true, limit?: 1..25}: runs up to limit (default 25) of this
// restaurant's due jobs now ("Jetzt übertragen"; the admin drives a bulk action with small steps); with check it
// first reconciles the catalog and then compares every linked article with HelloCash ("Jetzt abgleichen").
async function helloCashSync(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const limit = access.body.limit ?? 25;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 25) return json({ error: 'Ungültige Anzahl.', code: 'invalid_input' }, 400, 'invalid_input');
  try {
    const check = access.body.check === true;
    return json(await runHelloCashSync(env, { tenantId: access.tenantId, limit, checkLimit: check ? 100 : 0, checkAgeSeconds: 0, budgetMs: 20000,
      reconcileLimit: check ? 1 : 0, reconcileAgeSeconds: 0 }));
  } catch (error) {
    return helloCashFailure(error);
  }
}

// The roles that accept an order, cancel it or confirm a cash payment, the order changes that make a receipt due
// (orders RLS and guard_order_role_update; roleModel.ts canAcceptOrders, canConfirmPayments). Drivers do none of these.
const RECEIPT_RUNNERS: Role[] = ['owner', 'admin', 'staff', 'cashier', 'kitchen'];

// POST /api/hellocash/receipts/run {tenantId}: works off up to 5 due receipt jobs (receipt.sale, receipt.cancel) of
// this restaurant right away, so a receipt is there at the handover instead of after the next scheduled run; never
// article transfers or the catalog reconcile. Called by the admin after accepting an order, confirming a cash payment
// or cancelling. Only what is due anyway runs; the answer carries no receipt data.
async function helloCashReceiptsRun(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, RECEIPT_RUNNERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  try {
    let client: Promise<HelloCashClient | null> | null = null;
    const handlers = helloCashReceiptJobHandlers(env, tenantId => client ??= helloCashClient(env, tenantId));
    const result = await runOutbox({ store: helloCashOutboxStore(env, access.tenantId, Object.keys(handlers)), handlers, limit: 5, deadline: Date.now() + 15000 });
    return json({ claimed: result.claimed });
  } catch (error) {
    return helloCashFailure(error);
  }
}

// Short-lived signed URL for PassPRNT to fetch the fiscal HTML receipt of an already booked HelloCash invoice (no token
// in the browser; no second invoice). TTL covers the Safari → PassPRNT handoff.
const PRINT_FILE_TTL_SEC = 120;

function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length > 200) return null;
  try {
    const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4));
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

async function hmacKey(env: Env): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', new TextEncoder().encode(env.SUPABASE_SERVICE_ROLE_KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function signPrintFileToken(env: Env, tenantId: string, orderId: string, externalId: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + PRINT_FILE_TTL_SEC;
  const payload = `${tenantId}.${orderId}.${externalId}.${exp}`;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), new TextEncoder().encode(payload)));
  return `${payload}.${b64url(sig)}`;
}

async function verifyPrintFileToken(env: Env, token: string): Promise<{ tenantId: string; orderId: string; externalId: string } | null> {
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9]{1,20})\.(\d{1,12})\.([A-Za-z0-9_-]+)$/i.exec(token);
  if (!m) return null;
  const tenantId = m[1]!, orderId = m[2]!, externalId = m[3]!, exp = Number(m[4]!), sigBytes = b64urlDecode(m[5]!);
  if (!sigBytes || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return null;
  const payload = `${tenantId}.${orderId}.${externalId}.${exp}`;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), new Uint8Array(sigBytes), new TextEncoder().encode(payload));
  return ok ? { tenantId, orderId, externalId } : null;
}

async function issuedSaleExternalId(env: Env, token: string, tenantId: string, orderId: string): Promise<string | Response> {
  let res: Response;
  try {
    res = await supabaseRequest(env, 'rpc/order_receipt_v1', token, {
      method: 'POST', body: JSON.stringify({ p_tenant_id: tenantId, p_order_id: orderId }),
    });
  } catch (error) {
    return upstreamError('Belegstatus konnte nicht gelesen werden.', error, 503);
  }
  if (res.status === 401 || res.status === 403) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (!res.ok) return upstreamError('Belegstatus konnte nicht gelesen werden.', await res.text(), 503);
  const body = await res.json() as { enabled?: boolean; receipts?: Array<{ kind?: string; status?: string; externalId?: string | null }> };
  if (body.enabled === false) return json({ error: 'Belege an HelloCash sind ausgeschaltet.', code: 'receipts_off' }, 409, 'invalid_input', 'receipts_off');
  const sale = Array.isArray(body.receipts) ? body.receipts.find(r => r?.kind === 'sale') : null;
  if (!sale || sale.status !== 'issued' || typeof sale.externalId !== 'string' || !/^[0-9]{1,20}$/.test(sale.externalId)) {
    return json({ error: 'Kein gebuchter HelloCash-Beleg mit Rechnungs-ID für den Bondruck.', code: 'receipt_not_ready' }, 409, 'invalid_input', 'receipt_not_ready');
  }
  return sale.externalId;
}

// POST /api/hellocash/receipts/print {tenantId, orderId}: returns a short-lived https URL whose body is a narrow HTML
// receipt built from the HelloCash invoice JSON of the already booked sale (for PassPRNT url=). Never creates a second
// invoice; never returns the HelloCash token or the digital customer page.
async function helloCashReceiptsPrint(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, RECEIPT_RUNNERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const orderId = access.body.orderId;
  if (typeof orderId !== 'string' || !UUID.test(orderId)) {
    return json({ error: 'Bestellung fehlt.', code: 'invalid_input' }, 400, 'invalid_input');
  }
  requestTenants.set(req, access.tenantId);
  const externalId = await issuedSaleExternalId(env, access.token, access.tenantId, orderId);
  if (externalId instanceof Response) return externalId;
  try {
    const client = await helloCashClient(env, access.tenantId);
    if (!client) return json({ error: HELLOCASH_NOT_CONNECTED, code: 'not_connected' }, 409, 'invalid_input', 'hellocash_not_connected');
    // Probe that HelloCash can still serve the invoice before handing PassPRNT a URL that would fail.
    await client.getInvoice(externalId);
    const t = await signPrintFileToken(env, access.tenantId, orderId, externalId);
    const url = new URL('/api/hellocash/receipts/print-file', req.url);
    url.searchParams.set('t', t);
    return json({ url: url.toString() });
  } catch (error) {
    return helloCashFailure(error, 'invoices:read');
  }
}

// GET /api/hellocash/receipts/print-file?t=…: PassPRNT fetches narrow HTML (text/html). Auth is the short-lived HMAC
// token only (no browser session; invoice id is bound into the token after the authenticated POST). Pulls
// GET /invoices/{id} and renders business header, lines, totals, payment, TSE fields and QR from qr_code_data.
// Star PassPRNT iOS §3.3.24 accepts HTML or PDF via url=; PDF raster on mPOP stayed blank after narrowing, so HTML.
async function helloCashReceiptsPrintFile(req: Request, env: Env) {
  if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  if (missingServiceConfig(env)) return json({ error: HELLOCASH_NOT_CONFIGURED }, 503, 'config_missing');
  const token = new URL(req.url).searchParams.get('t') ?? '';
  const parsed = await verifyPrintFileToken(env, token);
  if (!parsed) return json({ error: 'Drucklink ungültig oder abgelaufen.', code: 'print_token_invalid' }, 401, 'unauthorized', 'print_token_invalid');
  requestTenants.set(req, parsed.tenantId);
  try {
    const client = await helloCashClient(env, parsed.tenantId);
    if (!client) return json({ error: HELLOCASH_NOT_CONNECTED, code: 'not_connected' }, 409, 'invalid_input', 'hellocash_not_connected');
    const invoice = await client.getInvoice(parsed.externalId);
    const html = buildReceiptHtml(invoice);
    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  } catch (error) {
    return helloCashFailure(error, 'invoices:read');
  }
}

// ---------------------------------------------------------------------------------------------
// Network printers (migration 202610281501, docs/EPSON_NETZDRUCK.md): Epson Server Direct Print. The printer polls
// POST /api/print/sdp every few seconds (form fields ConnectionType=GetRequest | SetResponse). It logs in with HTTP Digest
// as its SDP id; the password is read from Vault per request (sdp_printer_credentials_v1), the nonce is signed by this
// Worker. GetRequest hands over the oldest due job as ePOS-Print XML (empty body: nothing to print), SetResponse stores
// the printer's answer. The path is the only one outside Cloudflare Access; every request counts against the rate limit
// print_poll. Owners and admins add printers, assign receipt types and queue test prints with the member RPCs (admin UI,
// API and AI alike). Nothing about a job's content, the password or the printer's login is ever logged.
// ---------------------------------------------------------------------------------------------
const SDP_LEASE_SECONDS = 60;
const SDP_MAX_BODY_BYTES = 64 * 1024;
// A job the Worker cannot render (e.g. HelloCash briefly unreachable) goes back to the queue; the next one is tried.
const SDP_CLAIMS_PER_REQUEST = 3;

type SdpPrinter = { printerId: string; tenantId: string; paperWidthMm: number; password: string };
type SdpJob = {
  id: string; tenantId: string; receiptType: 'theke_fiscal' | 'online_fiscal' | 'kitchen' | 'test'; orderId: string | null; printjobid: string;
  paperWidthMm: number; context: Record<string, any>;
};

class PrintRenderError extends Error {
  override name = 'PrintRenderError';
  constructor(readonly code: string, message: string) { super(message); }
}

async function sdpChallenge(env: Env, reason: string, stale = false) {
  const response = new Response('', { status: 401, headers: { 'www-authenticate': digestChallenge(await issueNonce(await hmacKey(env)), stale) } });
  responseErrors.set(response, { errorClass: 'unauthorized', reason });
  return response;
}

function sdpXml(body: string) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' } });
}

async function renderPrintJob(env: Env, job: SdpJob): Promise<string> {
  if (job.receiptType === 'test') {
    return buildTestPrintEpos({ tenantName: String(job.context.tenantName ?? ''), printerLabel: String(job.context.printerLabel ?? ''),
      paperWidthMm: job.paperWidthMm, printedAt: new Date().toISOString() });
  }
  if (job.receiptType === 'kitchen') return buildKitchenTicketEpos(kitchenTicket(job.context as KitchenContext), job.paperWidthMm);
  const externalId = job.context.saleExternalId;
  if (typeof externalId !== 'string' || !/^[0-9]{1,20}$/.test(externalId)) throw new PrintRenderError('receipt_not_ready', 'Kein gebuchter HelloCash-Beleg.');
  const client = await helloCashClient(env, job.tenantId);
  if (!client) throw new PrintRenderError('hellocash_not_connected', HELLOCASH_NOT_CONNECTED);
  return buildFiscalReceiptEpos(await client.getInvoice(externalId), job.paperWidthMm);
}

async function sdpGetRequest(env: Env, printer: SdpPrinter): Promise<Response> {
  for (let round = 0; round < SDP_CLAIMS_PER_REQUEST; round++) {
    const job = await serviceRpcJson<SdpJob | null>(env, 'claim_print_job_v1', { p_printer_id: printer.printerId, p_lease_seconds: SDP_LEASE_SECONDS });
    if (!job) break;
    try {
      return sdpXml(sdpPrintRequest(job.printjobid, await renderPrintJob(env, job)));
    } catch (error) {
      const code = error instanceof PrintRenderError ? error.code : error instanceof HelloCashError ? `hellocash_${error.code}` : 'render_failed';
      const message = error instanceof PrintRenderError ? error.message
        : error instanceof HelloCashError ? helloCashErrorMessage(error, 'invoices:read') : 'Der Druckauftrag konnte nicht erstellt werden.';
      logEvent('warn', 'print_render_failed', { tenantId: printer.tenantId, reason: code, errorName: error instanceof Error ? error.name : typeof error });
      await serviceRpc(env, 'finish_print_job_v1', { p_printer_id: printer.printerId, p_printjobid: job.printjobid, p_outcome: 'retry', p_error_code: code, p_message: message });
    }
  }
  return sdpXml('');
}

async function sdpSetResponse(env: Env, printer: SdpPrinter, file: string): Promise<Response> {
  const results = parseSdpResponse(file);
  if (!results.length) return json({ error: 'Antwort des Druckers ohne Ergebnis.' }, 400, 'invalid_input', 'sdp_response_empty');
  for (const result of results) {
    await serviceRpcJson<string>(env, 'finish_print_job_v1', {
      p_printer_id: printer.printerId, p_printjobid: result.printjobid, p_outcome: result.success ? 'printed' : 'failed',
      p_error_code: result.success ? null : result.code || 'print_failed', p_message: result.success ? null : eposErrorMessage(result.code),
    });
  }
  return sdpXml('');
}

// POST /api/print/sdp: the Server Direct Print endpoint of every tenant's printers (login: SDP id + password per printer).
async function printSdp(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  if (missingServiceConfig(env)) return json({ error: 'Netzwerkdruck ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const limited = await rateLimited(req, env, 'print_poll');
  if (limited) return limited;
  const auth = parseDigest(req.headers.get('authorization'));
  if (!auth) return sdpChallenge(env, 'sdp_login');
  const url = new URL(req.url);
  if (auth.realm !== SDP_REALM || ![url.pathname, url.pathname + url.search, url.href].includes(auth.uri) || !SDP_ID.test(auth.username)) {
    return sdpChallenge(env, 'sdp_auth_failed');
  }
  const nonce = await checkNonce(await hmacKey(env), auth.nonce);
  if (nonce !== 'ok') return sdpChallenge(env, nonce === 'stale' ? 'sdp_nonce_stale' : 'sdp_auth_failed', nonce === 'stale');
  let printer: SdpPrinter | null;
  try {
    printer = await serviceRpcJson<SdpPrinter | null>(env, 'sdp_printer_credentials_v1', { p_sdp_id: auth.username });
  } catch (error) {
    return upstreamError('Drucker konnte nicht geprüft werden.', error, 503);
  }
  if (!printer?.password || !digestMatches(auth, req.method, printer.password)) return sdpChallenge(env, 'sdp_auth_failed');
  requestTenants.set(req, printer.tenantId);
  const length = Number(req.headers.get('content-length') ?? 0);
  if (length > SDP_MAX_BODY_BYTES) return json({ error: 'Anfrage zu groß.' }, 413, 'invalid_input', 'sdp_body_too_large');
  const text = await req.text();
  if (text.length > SDP_MAX_BODY_BYTES) return json({ error: 'Anfrage zu groß.' }, 413, 'invalid_input', 'sdp_body_too_large');
  const form = new URLSearchParams(text);
  try {
    const type = form.get('ConnectionType');
    if (type === 'GetRequest') return await sdpGetRequest(env, printer);
    if (type === 'SetResponse') return await sdpSetResponse(env, printer, form.get('ResponseFile') ?? '');
  } catch (error) {
    return upstreamError('Druckauftrag konnte nicht bearbeitet werden.', error, 503);
  }
  return json({ error: 'Unbekannter ConnectionType.' }, 400, 'invalid_input', 'sdp_connection_type');
}

// Cron (wrangler.jsonc triggers, INTEGRATION_SYNC_ENABLED): one pass over all tenants, one log line.
async function scheduledIntegrationSync(env: Env) {
  const started = Date.now();
  try {
    const result = await runHelloCashSync(env, { limit: 25, checkLimit: 20, checkAgeSeconds: 900, budgetMs: 50000, reconcileLimit: 3, reconcileAgeSeconds: 900 });
    logEvent('info', 'cron_job', { job: 'integration_sync', outcome: 'ok', count: result.jobs.claimed, ms: Date.now() - started });
  } catch (error) {
    logEvent('error', 'cron_job', { job: 'integration_sync', outcome: 'failed', errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined, ms: Date.now() - started });
  }
}

// ---------------------------------------------------------------------------------------------
// Belege (migration 202610211001, docs/BELEGE.md): receipts and supplier invoices, checked and approved by a human and
// then mailed, one mail per document with the original attached, to the receipt address of the tenant's bookkeeping
// system (Lexware Office). Industry-neutral core; Lexware is only a target address.
// * Upload (POST /api/documents/upload, multipart): owners and admins; the Worker decides the type by the bytes, refuses
//   active PDFs, DOCTYPE XML and HEIC, stores the original in the private bucket (service role) and registers it.
//   E-invoice XML brings its fields along; PDFs and photos are read by the AI when the tenant switched it on.
// * Inbound mail (email() below): Cloudflare Email Routing hands mail for <local part>@DOCUMENT_INBOUND_DOMAIN to this
//   Worker; allowed and authenticated senders' attachments become documents "zu prüfen", and the mail itself (subject,
//   sender, date, text) is recorded and linked to them (record_accounting_document_mail_v1). An uploaded Outlook file
//   (.msg) is taken apart the same way.
// * Review, approval, rejection and the send request are member RPCs (admin UI, API and AI alike). The outbox runs the
//   mails (provider lexware_office) and the extraction (provider document_ai): right after an action
//   (POST /api/documents/run) and in the cron. Nothing is sent without approval; a sent document only on an explicit
//   "Erneut senden" (new send number, new idempotency key).
// No document content, file name, address or AI answer is ever logged; log lines carry ids and codes only.
// ---------------------------------------------------------------------------------------------
const DOCUMENT_BUCKET = 'accounting-documents';
const LEXWARE_OFFICE = 'lexware_office';
const DOCUMENT_AI = 'document_ai';
// Multipart overhead on top of the largest upload: an Outlook mail (.msg) of up to 25 MB, like an inbound mail; any other
// file is an original of at most 10 MB.
const DOCUMENT_UPLOAD_MAX_BYTES = Math.max(MAX_DOCUMENT_BYTES, MAX_INBOUND_MAIL_BYTES) + 256 * 1024;
// All tenants are restaurants today; once other industries join, the category modules come from the tenant's data.
const DOCUMENT_CATEGORY_MODULES = ['gastronomy'];
const DOCUMENTS_NOT_CONFIGURED = 'Belege sind serverseitig noch nicht konfiguriert.';
const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// The RPCs' hints, in German for the admin UI and API clients.
const DOCUMENT_REFUSALS: Record<string, [number, string]> = {
  invalid_file: [400, 'Die Datei konnte nicht als Beleg gespeichert werden. Bitte erneut hochladen.'],
  document_not_found: [404, 'Diesen Beleg gibt es nicht (mehr). Bitte die Seite neu laden.'],
  invalid_status: [409, 'Der Beleg hat inzwischen einen anderen Status. Bitte die Seite neu laden.'],
  target_missing: [409, 'Senden ist ausgeschaltet: Bitte zuerst die Belegempfang-Adresse von Lexware Office hinterlegen.'],
  send_pending: [409, 'Dieser Beleg wird gerade gesendet.'],
  already_sent: [409, 'Dieser Beleg wurde schon gesendet. Erneut senden nur ausdrücklich über „Erneut senden“.'],
  duplicate: [409, 'Dieser Beleg sieht aus wie ein Duplikat. Bitte prüfen und ausdrücklich bestätigen.'],
  not_sendable: [409, 'Nur Rechnungen, Kassenbons und Gutschriften gehen an Lexware. Bitte zuerst die Art wählen; Briefe und Dokumente werden nur abgelegt.'],
  inbound_disabled: [409, 'Die Belege-Adresse ist ausgeschaltet.'],
  daily_limit: [429, 'Heute sind schon zu viele Belege per E-Mail eingegangen.'],
};

function documentFailure(error: unknown): Response {
  if (error instanceof RpcError) {
    const refusal = error.hint ? DOCUMENT_REFUSALS[error.hint] : undefined;
    if (refusal) return json({ error: refusal[1], code: error.hint }, refusal[0], 'invalid_input', error.hint);
    if (error.code === '42501' || error.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
  }
  return upstreamError('Der Beleg konnte gerade nicht gespeichert werden. Bitte erneut versuchen.', error, 502);
}

// Why Storage did not take an original, for the uploader in German with the concrete reason (and whether trying again
// helps), and as a code for the log. Storage answers e.g. 400 {"statusCode":"404","code":"NoSuchBucket","error":"Bucket not found"}.
const STORAGE_REFUSALS: Array<[RegExp, number, string, string]> = [
  [/NoSuchBucket|Bucket[ _]?not[ _]?found/i, 503, 'storage_missing',
    'Der Speicher für Belege ist auf dem Server noch nicht angelegt (Datenbank-Update der Plattform fehlt). Erneut senden hilft erst, wenn die Plattform das eingespielt hat.'],
  [/InvalidJWT|InvalidSignature|AccessDenied|Unauthorized|row-level[ _]security|^40[13]$/i, 503, 'storage_forbidden',
    'Der Server darf den Belege-Speicher nicht beschreiben (Zugangsschlüssel der Plattform). Erneut senden hilft erst, wenn die Plattform das behoben hat.'],
  [/EntityTooLarge|Payload[ _]?too[ _]?large|^413$/i, 413, 'too_large', FILE_REFUSALS.too_large],
  [/InvalidMimeType|mime|^415$/i, 415, 'storage_type', 'Der Belege-Speicher nimmt diesen Dateityp nicht an. Bitte als PDF, JPG, PNG oder WebP hochladen.'],
  [/Duplicate|already[ _]?exists|^409$/i, 409, 'storage_conflict', 'Diese Datei wurde gerade schon gespeichert. Bitte die Liste neu laden.'],
];
function storageFailure(error: unknown): Response {
  if (!(error instanceof RpcError)) {
    return json({ error: 'Der Dateispeicher war nicht erreichbar. Bitte in einer Minute erneut senden.', code: 'storage_unreachable' }, 503, 'upstream_error', 'storage_unreachable');
  }
  const detail = (error.code ?? '').replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 40);
  const refusal = STORAGE_REFUSALS.find(([pattern]) => pattern.test(detail) || pattern.test(String(error.status)));
  if (refusal) return json({ error: refusal[3], code: refusal[2] }, refusal[1], 'upstream_error', `${refusal[2]}:${detail || error.status}`);
  return json({ error: `Der Dateispeicher hat die Datei nicht angenommen (Fehler ${error.status}). Bitte erneut senden.`, code: 'storage_failed' }, 502,
    'upstream_error', `storage_failed:${detail || error.status}`);
}

function storageObjectUrl(env: Env, path: string) {
  return `${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/${DOCUMENT_BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

// Stores an original (never overwrites one). Throws on failure.
async function storeOriginal(env: Env, path: string, bytes: Uint8Array, mimeType: DocumentMime) {
  const res = await fetch(storageObjectUrl(env, path), {
    method: 'POST',
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': mimeType, 'x-upsert': 'false' },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  if (!res.ok) throw new RpcError('storage_upload', res.status, await res.text());
}

async function readOriginal(env: Env, path: string): Promise<Uint8Array | null> {
  const res = await fetch(storageObjectUrl(env, path).replace('/object/', '/object/authenticated/'), {
    headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` },
  });
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) throw new RpcError('storage_download', res.status, await res.text());
  return new Uint8Array(await res.arrayBuffer());
}

// Whether the private bucket exists (false: the Belege migration is missing; null: Storage did not answer).
async function documentStorageReady(env: Env): Promise<boolean | null> {
  if (missingServiceConfig(env)) return null;
  try {
    const res = await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/bucket/${DOCUMENT_BUCKET}`, { headers: serviceHeaders(env) });
    if (res.ok) return true;
    const detail = await res.text();
    return /NoSuchBucket|Bucket[ _]?not[ _]?found/i.test(detail) || res.status === 404 ? false : null;
  } catch {
    return null;
  }
}

// Removes an original that never became a document (registration refused, a redelivered mail).
async function removeOriginal(env: Env, path: string) {
  const url = `${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/${DOCUMENT_BUCKET}`;
  await fetch(url, { method: 'DELETE', headers: serviceHeaders(env), body: JSON.stringify({ prefixes: [path] }) }).catch(() => null);
}

const inboundDomain = (env: Env) => {
  const domain = env.DOCUMENT_INBOUND_DOMAIN?.trim().toLowerCase();
  return domain && DOMAIN.test(domain) ? domain : null;
};
const documentSender = (env: Env) => env.DOCUMENTS_FROM || env.INVITATION_FROM || null;
// A recipient on the Belege inbound domain (docs/BELEGE.md); never Usta's mailbox, even if both share a domain.
const isDocumentAddress = (env: Env, to: string) => {
  const domain = inboundDomain(env);
  const address = to.trim().toLowerCase();
  return Boolean(domain && address.slice(address.lastIndexOf('@') + 1) === domain);
};

// The platform's reader of receipts (@koefteman/documents/receipt-ai): DOCUMENT_AI_PROVIDER off (default), anthropic
// (with the secret ANTHROPIC_API_KEY) or vertex (not available yet). problem names a setting that is refused (AI stays
// off, the cron logs it). Nothing calls AWS.
const documentAiConfig = (env: Env) =>
  receiptAiConfig({ provider: env.DOCUMENT_AI_PROVIDER, model: env.DOCUMENT_AI_MODEL, anthropicApiKey: env.ANTHROPIC_API_KEY });

function documentExtractor(env: Env): ExtractionProvider | null {
  const ai = documentAiConfig(env);
  return ai && 'config' in ai ? createReceiptExtractor(ai.config, categoriesFor(DOCUMENT_CATEGORY_MODULES)) : null;
}

// The AI metering of receipt readings (docs/BELEGE.md "KI-Verbrauch", docs/KI_VERBRAUCH.md): the platform's budget guard
// (ai_budget_allows_v1) before a receipt is sent and the recorder (record_ai_usage_v1, feature 'receipt') afterwards. A
// guard that cannot be asked fails the attempt (retried; nothing is sent).
const documentMeter = (env: Env): ReceiptMeter => aiRpcMeter((name, args) => serviceRpcJson(env, name, args));

// What the platform has set up, for the admin's hints: mail sending, AI (service, model, where it is processed) and the
// inbound domain.
function documentPlatform(env: Env) {
  const ai = documentAiConfig(env);
  const config = ai && 'config' in ai ? ai.config : null;
  return { mailConfigured: Boolean(env.RESEND_API_KEY && documentSender(env)), aiConfigured: Boolean(config),
    ai: config ? documentAiDescription(config) : null,
    inboundDomain: inboundDomain(env), categories: categoriesFor(DOCUMENT_CATEGORY_MODULES) };
}

// POST /api/documents/status {tenantId}: the tenant's settings (receipt address, AI, inbound address and senders) and
// what the platform has set up.
async function documentsStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const [res, storageReady] = await Promise.all([
    supabaseRequest(env, 'rpc/get_accounting_document_settings_v1', access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) }),
    documentStorageReady(env),
  ]);
  if (!res.ok) {
    const detail = await res.text();
    // PostgREST does not know the RPC: the Belege migration is not applied on this database.
    if (res.status === 404 || upstreamCode(detail) === 'PGRST202') {
      return json({ error: 'Belege sind auf dem Server noch nicht eingerichtet (Datenbank-Update der Plattform fehlt).', code: 'not_installed' }, 503, 'config_missing', 'not_installed');
    }
    return upstreamError('Belege-Einstellungen konnten nicht geladen werden.', detail, 503);
  }
  const settings = await res.json() as { inbound?: { localPart?: string } | null; tenantSenderEmail?: string | null };
  const platform = documentPlatform(env);
  const localPart = settings.inbound?.localPart;
  // The address the mails come from; Lexware accepts mail only from senders released under Einstellungen → Belegempfang.
  const platformSender = documentSender(env)?.match(/<([^<>\s]+@[^<>\s]+)>\s*$/)?.[1] ?? documentSender(env);
  return json({ ...settings, inboundAddress: localPart && platform.inboundDomain ? `${localPart}@${platform.inboundDomain}` : null,
    senderAddress: settings.tenantSenderEmail ?? platformSender ?? null, platform: { ...platform, storageReady } });
}

// POST /api/documents/upload (multipart/form-data: tenantId, source, file, optional documentType=receipt_unspecified|letter
// (default receipt_unspecified: a Beleg whose kind is open; a letter is never read by the AI), optional sensitive=true): owners and admins add a PDF, photo or
// e-invoice. Answers with the new document (its hints name a duplicate at once). An Outlook mail (.msg) instead answers
// {mail, documents, skipped} (uploadMail).
async function documentsUpload(req: Request, env: Env, ctx: WorkerContext) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (Number(req.headers.get('content-length') ?? '0') > DOCUMENT_UPLOAD_MAX_BYTES) {
    return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  }
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return json({ error: 'Bitte die Datei als multipart/form-data senden (Feld „file“).', code: 'invalid_input' }, 400, 'invalid_input');
  }
  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: 'Die Datei konnte nicht gelesen werden.', code: 'invalid_input' }, 400, 'invalid_input'); }
  const field = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : undefined; };
  const access = await authorizeTenantBody(req, env, MANAGERS, token, { tenantId: field('tenantId'), source: field('source') });
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: DOCUMENTS_NOT_CONFIGURED }, 503, 'config_missing');
  const documentType = field('documentType') ?? 'receipt_unspecified';
  if (documentType !== 'receipt_unspecified' && documentType !== 'letter') {
    return json({ error: 'Bitte als Art „receipt_unspecified“ (Beleg) oder „letter“ (Brief) angeben.', code: 'invalid_input' }, 400, 'invalid_input');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') return json({ error: 'Bitte eine Datei auswählen.', code: 'invalid_input' }, 400, 'invalid_input');
  if (file.size > MAX_INBOUND_MAIL_BYTES) return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  // An Outlook mail (a Compound File that is a message; an old Word or Excel file is one too and stays refused).
  if (isCompoundFile(bytes)) {
    let mail: MailContent | null = null;
    try {
      mail = await readUploadedMsg(bytes);
    } catch (error) {
      if (!(error instanceof MsgError)) throw error;
      if (error.code === 'corrupt') return json({ error: MAIL_UPLOAD_REFUSALS.mail_unreadable, code: 'mail_unreadable' }, 415, 'invalid_input', 'mail_unreadable');
    }
    if (mail) return uploadMail(env, ctx, access, { name: file.name, bytes }, mail, documentType, field('sensitive') === 'true');
  }
  const registered = await registerDocumentUpload(env, ctx, access, file.name, bytes, documentType, field('sensitive') === 'true');
  return registered instanceof Response ? registered : json(registered, 201);
}

// One uploaded file (a PDF, photo or e-invoice; not a mail) as a Beleg, the same for Belege (documentsUpload) and Usta's
// chat (belegeUpload): checked by its bytes, stored in the private bucket, registered (register_accounting_document_v1
// with the caller as actor and the caller's source), its AI reading started at once when it is queued. marked: the
// uploader marked it sensitive (the file name can too). Answers the registered document or the refusal to send.
async function registerDocumentUpload(env: Env, ctx: WorkerContext, access: TenantAccess, fileName: string, bytes: Uint8Array, documentType: string,
  marked: boolean): Promise<{ extractionStatus?: string } & Record<string, unknown> | Response> {
  if (bytes.length > MAX_DOCUMENT_BYTES) return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  const sniffed = sniffDocument(bytes);
  if (!sniffed.ok) return json({ error: FILE_REFUSALS[sniffed.refusal], code: sniffed.refusal }, sniffed.refusal === 'too_large' ? 413 : 415, 'invalid_input', sniffed.refusal);

  const id = crypto.randomUUID();
  const path = `${access.tenantId}/${id}.${sniffed.extension}`;
  const extraction = sniffed.mimeType === 'application/xml' ? parseEInvoice(new TextDecoder().decode(bytes)) : null;
  try {
    await storeOriginal(env, path, bytes, sniffed.mimeType);
  } catch (error) {
    return storageFailure(error);
  }
  // Marked by the uploader, or the file name points at a sensitive letter: never read by the AI.
  const sensitive = marked || looksSensitive(fileName);
  let document: { extractionStatus?: string } & Record<string, unknown>;
  try {
    document = await serviceRpcJson(env, 'register_accounting_document_v1', {
      p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_document_id: id, p_path: path, p_file_name: safeFileName(fileName, sniffed.extension),
      p_mime_type: sniffed.mimeType, p_size_bytes: bytes.length, p_sha256: await sha256Hex(bytes), p_extraction: extraction, p_source: access.source,
      p_sensitive: sensitive, p_ai_ready: documentExtractor(env) !== null, p_document_type: documentType,
    });
  } catch (error) {
    await removeOriginal(env, path);
    return documentFailure(error);
  }
  if (document.extractionStatus === 'pending') ctx.waitUntil(runDocumentJobs(env, { tenantId: access.tenantId, limit: 5, budgetMs: 25000 }).catch(() => null));
  return document;
}

// An uploaded Outlook mail (.msg): each attachment that is a document (same checks as an upload) becomes a Beleg, and the
// mail with its text is recorded and linked to them, as if it had come to the inbound address. Its attachments get no
// kind unless the uploader chose Brief, so the AI reads none of them until someone classifies it as a Beleg. Sensitive:
// the uploader's mark, or the file name, subject or an attachment's name points at a sensitive letter (then the mail
// keeps no text). Answers 201 {mail, documents, skipped (attachments that are no document)}; a mail without document
// attachments is kept too (the uploader chose it). A mail that could not be recorded after its documents were stored is
// logged and answered with mail null and a warning; the documents stay. An attachment that cannot be stored ends the
// upload with its error, after the mail is recorded for the attachments stored before it.
async function uploadMail(env: Env, ctx: WorkerContext, access: TenantAccess, original: { name: string; bytes: Uint8Array },
  mail: MailContent, documentType: string, marked: boolean) {
  const sensitiveMail = marked || looksSensitive(original.name, mail.subject, ...mail.attachedSubjects, ...mail.attachments.map(a => a.filename));
  const documents: Array<{ id: string; extractionStatus?: string }> = [];
  let skipped = 0;
  let failure: Response | null = null;
  for (const attachment of mail.attachments) {
    const sniffed = sniffDocument(attachment.content);
    if (!sniffed.ok) { skipped += 1; continue; }
    const id = crypto.randomUUID();
    const path = `${access.tenantId}/${id}.${sniffed.extension}`;
    const extraction = sniffed.mimeType === 'application/xml' ? parseEInvoice(new TextDecoder().decode(attachment.content)) : null;
    try {
      await storeOriginal(env, path, attachment.content, sniffed.mimeType);
    } catch (error) {
      failure = storageFailure(error);
      break;
    }
    try {
      documents.push(await serviceRpcJson(env, 'register_accounting_document_v1', {
        p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_document_id: id, p_path: path, p_file_name: safeFileName(attachment.filename, sniffed.extension),
        p_mime_type: sniffed.mimeType, p_size_bytes: attachment.content.length, p_sha256: await sha256Hex(attachment.content), p_extraction: extraction,
        p_source: access.source, p_sensitive: marked || looksSensitive(original.name, mail.subject, ...mail.attachedSubjects, attachment.filename),
        p_ai_ready: documentExtractor(env) !== null,
        p_document_type: documentType === 'letter' ? 'letter' : null,
      }));
    } catch (error) {
      await removeOriginal(env, path);
      failure = documentFailure(error);
      break;
    }
  }
  if (failure && !documents.length) return failure;
  let recorded: unknown = null;
  try {
    recorded = await serviceRpcJson(env, 'record_accounting_document_mail_v1', {
      p_tenant_id: access.tenantId, p_source: 'upload', p_document_ids: documents.map(d => d.id), p_actor_user_id: access.userId, p_actor_source: access.source,
      p_mail: { messageId: mail.messageId ?? `<no-id-${await sha256Hex(original.bytes)}>`, subject: mail.subject, from: mail.fromAddress, fromName: mail.fromName,
        date: mail.date, text: mail.text, sensitive: sensitiveMail },
    });
  } catch (error) {
    if (!documents.length) return documentFailure(error);
    logEvent('error', 'document_mail', { outcome: 'mail_not_recorded', tenantId: access.tenantId, errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.hint ?? error.code ?? `rpc_${error.status}` : undefined });
  }
  if (documents.some(d => d.extractionStatus === 'pending')) ctx.waitUntil(runDocumentJobs(env, { tenantId: access.tenantId, limit: 5, budgetMs: 25000 }).catch(() => null));
  if (failure) return failure;
  return json({ mail: recorded, documents, skipped, ...(recorded ? {} : { warning: 'Die Anhänge sind gespeichert, der Text der E-Mail gerade nicht. Bitte die Datei später erneut hochladen.' }) }, 201);
}

// POST /api/documents/run {tenantId}: runs this tenant's due mails and extractions now, e.g. right after "Senden".
async function documentsRun(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (missingServiceConfig(env)) return json({ error: DOCUMENTS_NOT_CONFIGURED }, 503, 'config_missing');
  try {
    return json(await runDocumentJobs(env, { tenantId: access.tenantId, limit: 10, budgetMs: 25000 }));
  } catch (error) {
    return upstreamError('Belege konnten gerade nicht verarbeitet werden. Es wird automatisch erneut versucht.', error, 502);
  }
}

type JobDocument = {
  id: string; status: string; sendState: string | null; sendNo: number; sentNo: number; documentType: string | null; path: string; fileName: string; mimeType: DocumentMime;
  sizeBytes: number; extractionStatus: string; textStatus: string; sensitive: boolean; supplierName: string | null; invoiceNumber: string | null; documentDate: string | null;
  totalCents: number | null; currency: string; source?: string;
};
type JobContext = { document: JobDocument | null; receiptEmail: string | null; tenantName: string;
  sender: { name: string | null; email: string | null; replyTo: string | null } | null };

const jobContext = (env: Env, job: { tenantId: string; subjectId: string | null }) =>
  serviceRpcJson<JobContext>(env, 'accounting_document_job_context_v1', { p_tenant_id: job.tenantId, p_document_id: job.subjectId });

// A handler that throws on the last attempt still records the document's final state before the job ends failed.
const closingOnLastAttempt = (handler: JobHandler, close: (job: Parameters<JobHandler>[0]) => Promise<unknown>): JobHandler => async job => {
  try {
    return await handler(job);
  } catch (error) {
    if (job.attempts >= job.maxAttempts) await close(job).catch(() => null);
    throw error;
  }
};

// 'document.mail': the mail of send n (job payload sendNo) with the original attached. Delivered once: the idempotency
// key accounting-document/<id>/<n> makes Resend drop a repeated request of the same send.
function documentMailHandlers(env: Env): Record<string, JobHandler> {
  return {
    'document.mail': closingOnLastAttempt(async job => {
      const context = await jobContext(env, job);
      const document = context.document;
      const sendNo = Number(job.payload.sendNo);
      if (!document) return { outcome: 'cancelled', errorCode: 'document_missing', message: 'Den Beleg gibt es nicht mehr.' };
      if (!Number.isInteger(sendNo) || document.sentNo >= sendNo) return { outcome: 'skipped', message: 'Schon gesendet.' };
      if (!['approved', 'sent'].includes(document.status) || document.sendState !== 'queued' || !['invoice', 'receipt', 'credit_note'].includes(document.documentType ?? '')) {
        return { outcome: 'cancelled', errorCode: 'not_approved', message: 'Der Beleg ist nicht mehr zum Senden freigegeben.' };
      }
      if (!context.receiptEmail) return { outcome: 'deferred', errorCode: 'target_missing', message: 'Keine Belege-Adresse hinterlegt.', retryAfterSeconds: 3600 };
      const name = (context.sender?.name || context.tenantName || '').replace(/[<>"\\\r\n]/g, '').trim();
      const from = context.sender?.email ? (name ? `"${name}" <${context.sender.email}>` : context.sender.email) : documentSender(env);
      if (!from || !env.RESEND_API_KEY) return { outcome: 'deferred', errorCode: 'sender_missing', message: 'Der Mailversand ist auf der Plattform nicht eingerichtet.', retryAfterSeconds: 3600 };
      const failed = async (message: string, final: boolean) => {
        await serviceRpcJson(env, 'record_accounting_document_send_failed_v1', { p_tenant_id: job.tenantId, p_document_id: document.id, p_send_no: sendNo, p_message: message, p_final: final });
      };
      const bytes = await readOriginal(env, document.path);
      if (!bytes) {
        const message = 'Die Originaldatei fehlt im Speicher. Bitte den Beleg neu hochladen.';
        await failed(message, true);
        return { outcome: 'failed', errorCode: 'original_missing', message };
      }
      const mail = documentMailText(document, context.tenantName);
      const sent = await sendDocumentMail({ apiKey: env.RESEND_API_KEY, from, to: context.receiptEmail, replyTo: context.sender?.replyTo, ...mail,
        fileName: document.fileName, mimeType: document.mimeType, bytes, idempotencyKey: `accounting-document/${document.id}/${sendNo}` });
      if (sent.ok) {
        await serviceRpcJson(env, 'record_accounting_document_sent_v1', { p_tenant_id: job.tenantId, p_document_id: document.id, p_send_no: sendNo, p_to: context.receiptEmail });
        return { outcome: 'succeeded', message: 'Beleg gesendet.', detail: { sendNo } };
      }
      const { failure } = sent;
      const message = MAIL_FAILURE_MESSAGES[failure.kind];
      if (failure.kind === 'rate_limited') return { outcome: 'deferred', errorCode: failure.code, message, retryAfterSeconds: failure.retryAfterSeconds, pauseTenant: true };
      if (failure.kind === 'rejected') {
        await failed(message, true);
        return { outcome: 'failed', errorCode: failure.code, message };
      }
      const last = job.attempts >= job.maxAttempts;
      await failed(last ? 'Der Beleg konnte nach mehreren Versuchen nicht gesendet werden. Bitte erneut senden.' : message, last);
      return { outcome: 'retry', errorCode: failure.code, message };
    }, job => serviceRpcJson(env, 'record_accounting_document_send_failed_v1', { p_tenant_id: job.tenantId, p_document_id: job.subjectId,
      p_send_no: Number(job.payload.sendNo), p_final: true,
      p_message: 'Beim Senden ist ein Fehler aufgetreten. Bitte in Lexware prüfen, ob der Beleg angekommen ist, sonst erneut senden.' })),
  };
}

// 'document.extract': reads a receipt (PDF or photo) with the AI and stores the suggestions (documents to be checked) and
// the text of each page (any document whose text is pending). A human's fields are never replaced. Only receipts leave
// the platform (receiptGate): a sensitive letter, a letter, another document or a document nobody has classified yet is
// never sent; its text stays for the device's recognition, and an unclassified one waits until someone classifies it. Before a document is sent the tenant's AI budget is asked; afterwards the billed tokens are
// recorded. Without a provider (the platform's AI was switched off since the job was queued) the job ends, the fields
// are filled in by hand and the text waits for the AI or a device.
function documentExtractHandlers(env: Env, provider: ExtractionProvider | null, meter: ReceiptMeter = documentMeter(env)): Record<string, JobHandler> {
  return {
    'document.extract': closingOnLastAttempt(async job => {
      const { document } = await jobContext(env, job);
      if (!document) return { outcome: 'cancelled', errorCode: 'document_missing', message: 'Den Beleg gibt es nicht mehr.' };
      if (document.sensitive) return { outcome: 'cancelled', errorCode: 'sensitive', message: 'Als sensibel markiert: nicht mit KI auslesen.' };
      const fields = document.status === 'review' && document.extractionStatus === 'pending';
      if (!fields && document.textStatus !== 'pending') return { outcome: 'skipped', message: 'Nichts mehr auszulesen.' };
      const record = (status: 'done' | 'failed' | 'unavailable' | 'unsupported', result: ExtractionResult | null = null) => serviceRpcJson(env,
        'record_accounting_document_extraction_v1', { p_tenant_id: job.tenantId, p_document_id: document.id, p_status: status,
          p_result: result?.suggestion ?? null, p_text: result?.text ?? null, p_text_pages: result?.pages ?? null, p_text_language: result?.language ?? null,
          // The reader, for a later knowledge store: 'anthropic:<model>'.
          p_text_engine: result ? [result.suggestion.provider, result.suggestion.model].filter(Boolean).join(':') : null });
      if (!provider) {
        await record('unavailable');
        return { outcome: 'cancelled', errorCode: 'not_configured', message: 'Das KI-Auslesen ist auf der Plattform nicht eingerichtet.' };
      }
      // Receipts only. 'unsupported' leaves the fields to a human and the text to the device, and is not queued again;
      // 'unavailable' lets an unclassified document wait until someone classifies it as a receipt.
      const gate = receiptAiGate(document);
      if (!gate.ok) {
        await record(gate.refusal === 'unclassified' ? 'unavailable' : 'unsupported');
        return { outcome: 'skipped', errorCode: gate.refusal, message: gate.refusal === 'sensitive' ? 'Sieht nach einem sensiblen Brief aus: nicht mit KI auslesen.'
          : gate.refusal === 'unclassified' ? 'Noch nicht eingeordnet: wird erst als Beleg mit KI ausgelesen.' : 'Kein Beleg (Brief oder Dokument): nicht mit KI auslesen.' };
      }
      if (!provider.accepts(document.mimeType, document.sizeBytes)) {
        await record('unsupported');
        return { outcome: 'skipped', errorCode: 'not_supported', message: 'Datei zu groß oder Format nicht lesbar für das KI-Auslesen.' };
      }
      const budget = await meter.allows(job.tenantId);
      if (!budget.allowed) {
        return { outcome: 'deferred', errorCode: budget.reason ?? 'budget_exhausted', pauseTenant: true, retryAfterSeconds: budgetRetrySeconds(budget),
          message: budget.message ?? 'Das KI-Budget dieses Monats ist aufgebraucht. Der Beleg wird gelesen, sobald wieder Budget da ist.' };
      }
      const bytes = await readOriginal(env, document.path);
      if (!bytes) {
        await record('failed');
        return { outcome: 'failed', errorCode: 'original_missing', message: 'Die Originaldatei fehlt im Speicher.' };
      }
      // Tokens only, never text; a failed record does not undo a reading that was paid for.
      const meterUsage = async (usage: ExtractionUsage | undefined) => {
        if (!usage) return;
        try {
          await meter.record({ tenantId: job.tenantId, feature: 'receipt', model: `${provider.id}:${usage.model}`, inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens, requestId: `${job.id}:${job.attempts}` });
        } catch (error) {
          logEvent('error', 'document_ai', { outcome: 'usage_not_recorded', tenantId: job.tenantId, errorName: error instanceof Error ? error.name : typeof error });
        }
      };
      try {
        const result = await provider.extract({ bytes, mimeType: document.mimeType, fileName: document.fileName });
        await meterUsage(result.usage);
        await record('done', result);
        return { outcome: 'succeeded', message: 'Beleg ausgelesen.' };
      } catch (error) {
        if (!(error instanceof ExtractionError)) throw error;
        await meterUsage(error.usage);
        if (error.kind === 'rate_limited') return { outcome: 'deferred', errorCode: error.code, message: 'Die KI bittet um eine Pause.', retryAfterSeconds: error.retryAfterSeconds, pauseTenant: true };
        if (error.kind === 'rejected') {
          await record('failed');
          return { outcome: 'failed', errorCode: error.code, message: 'Die KI konnte diesen Beleg nicht lesen. Bitte die Felder von Hand ausfüllen.' };
        }
        if (job.attempts >= job.maxAttempts) await record('failed');
        // A key, model or spend-limit problem: the operator has to act.
        if (error.kind === 'unavailable') logEvent('error', 'document_ai', { outcome: 'unavailable', reason: error.code, tenantId: job.tenantId });
        return { outcome: 'retry', errorCode: error.code, message: error.kind === 'unavailable' ? 'Das KI-Auslesen ist auf der Plattform nicht richtig eingerichtet.' : 'Die KI war gerade nicht erreichbar.' };
      }
    }, job => serviceRpcJson(env, 'record_accounting_document_extraction_v1', { p_tenant_id: job.tenantId, p_document_id: job.subjectId, p_status: 'failed', p_result: null })),
  };
}

type DocumentRun = { mail: { claimed: number; outcomes: Partial<Record<JobResult['outcome'], number>> } | null; extract: DocumentRun['mail'] };

// One pass over the document jobs of all tenants (or one): mails when the mail provider is set up (otherwise they
// wait), extractions with the platform's AI (without it, open extractions end and are filled in by hand). Extractions
// are claimed one at a time, so each lease starts when its job starts and a long document late in the run still ends
// inside its own lease; no further one starts after the deadline, the limit or a pause asked for by the AI.
async function runDocumentJobs(env: Env, options: { tenantId?: string; limit: number; budgetMs: number }): Promise<DocumentRun> {
  const deadline = Date.now() + options.budgetMs;
  const tenantId = options.tenantId ?? null;
  const result: DocumentRun = { mail: null, extract: null };
  if (env.RESEND_API_KEY) {
    result.mail = await runOutbox({ store: outboxStore(env, LEXWARE_OFFICE, tenantId, 120), handlers: documentMailHandlers(env), limit: options.limit, deadline });
  }
  const store = outboxStore(env, DOCUMENT_AI, tenantId, Math.ceil(EXTRACT_BUDGET_MS / 1000) + 30);
  const handlers = documentExtractHandlers(env, documentExtractor(env));
  const extract: NonNullable<DocumentRun['extract']> = { claimed: 0, outcomes: {} };
  while (extract.claimed < Math.min(options.limit, 5) && Date.now() < deadline) {
    const run = await runOutbox({ store, handlers, limit: 1, deadline });
    if (!run.claimed) break;
    extract.claimed += run.claimed;
    for (const [outcome, count] of Object.entries(run.outcomes) as Array<[JobResult['outcome'], number]>) extract.outcomes[outcome] = (extract.outcomes[outcome] ?? 0) + count;
    if (run.outcomes.deferred) break;
  }
  result.extract = extract;
  return result;
}

async function scheduledDocumentJobs(env: Env) {
  const started = Date.now();
  const ai = documentAiConfig(env);
  if (ai && 'problem' in ai) logEvent('error', 'document_ai', { outcome: 'not_configured', reason: ai.problem });
  try {
    // Documents that waited for the AI (it was not set up, or a tenant switched it on later) are read now: their text,
    // and the fields of unedited documents still to be checked.
    if (ai && 'config' in ai) {
      const queued = await serviceRpcJson<number>(env, 'queue_waiting_accounting_documents_v1', { p_limit: 20 });
      if (queued) logEvent('info', 'document_ai', { outcome: 'queued', count: queued });
    }
    const result = await runDocumentJobs(env, { limit: 20, budgetMs: 50000 });
    logEvent('info', 'cron_job', { job: 'document_jobs', outcome: 'ok', count: (result.mail?.claimed ?? 0) + (result.extract?.claimed ?? 0), ms: Date.now() - started });
  } catch (error) {
    logEvent('error', 'cron_job', { job: 'document_jobs', outcome: 'failed', errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined, ms: Date.now() - started });
  }
}

// ---------------------------------------------------------------------------------------------
// Z-Berichte aus HelloCash (docs/BELEGE.md "Z-Berichte aus HelloCash", docs/HELLOCASH.md "Z-Bericht"): from the first
// cron tick after 06:00 Berlin time, once per tenant and day (claim_hellocash_z_reports_v1), every daily closing (Z-Bon)
// the tenant's HelloCash register finalized since the last stored one becomes a one-page PDF without per-employee
// figures, stored as a Beleg and approved without a review click (record_hellocash_z_report_v1: at most once per
// closing), and the mail to the Lexware receipt address is queued and run right away through the existing send path.
// Without a receipt address the Beleg waits approved, unsent. Reads HelloCash only (reports:read); logs ids and codes.
// ---------------------------------------------------------------------------------------------
type ZReportClaim = ZReportTenant & { tenantName?: string | null; alertEmail?: string | null };

// One e-mail per run that skipped closings, to the tenant's alert address (Benachrichtigungen → Alarme, the same
// address the platform's health alerts use), from the platform's document sender: only the numbers of the closings.
// The idempotency key (tenant, run day, closings) keeps a repeated run from sending the same e-mail twice.
async function sendZReportSkippedMail(env: Env, claim: ZReportClaim, runDate: string, skipped: ZReportRun['skipped']): Promise<string> {
  const to = claim.alertEmail?.trim();
  const from = documentSender(env);
  if (!to || !EMAIL.test(to)) return 'no_recipient';
  if (!from || !env.RESEND_API_KEY) return 'sender_missing';
  const numbers = skipped.map(s => s.number).join(', ');
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json',
      'idempotency-key': `hellocash-z-report-skipped/${claim.tenantId}/${runDate}/${skipped.map(s => s.id).join('-')}` },
    body: JSON.stringify({ from, to: [to], subject: `Z-Bericht fehlt: Tagesabschluss Nr. ${numbers}`,
      text: `Diese Tagesabschlüsse aus HelloCash konnten nicht als Z-Bericht abgelegt werden und gehen nicht an Lexware: Nr. ${numbers}.\n\n`
        + 'Bitte den Tagesabschluss in HelloCash prüfen und bei Bedarf von Hand unter Belege hochladen. Jeden Morgen wird erneut versucht, bis ein späterer Tagesabschluss abgelegt ist; danach nicht mehr.\n'
        + 'Der Hinweis steht auch im Admin unter Belege → Einstellungen.' }),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  return response?.ok ? 'sent' : response ? `resend_${response.status}` : 'resend_unreachable';
}

// One closing as a Beleg: the PDF into Storage, then registered. A closing stored before (another run got there first)
// leaves no second file behind. A closing whose PDF cannot be built or whose registration the database refuses is
// rejected (ZReportRejected): it is skipped, the run goes on.
async function storeZReport(env: Env, claim: ZReportClaim, report: HelloCashDailyReport): Promise<ZReportOutcome> {
  const businessName = claim.tenantName?.trim() || 'Betrieb';
  let bytes: Uint8Array, text: string, figures: Record<string, unknown>, fileName: string;
  try {
    bytes = await buildZReportPdf(report, { businessName });
    text = zReportText(report, { businessName });
    fileName = zReportFileName(report);
    figures = { id: report.id, number: report.number, closedAt: report.closedAt, totalCents: toCents(report.totals.gross),
      vatCents: report.vat.reduce((sum, v) => sum + toCents(v.tax), 0) };
  } catch {
    throw new ZReportRejected('render_failed');
  }
  const id = crypto.randomUUID();
  const path = `${claim.tenantId}/${id}.pdf`;
  await storeOriginal(env, path, bytes, 'application/pdf');
  let result: { duplicate?: boolean };
  try {
    result = await serviceRpcJson(env, 'record_hellocash_z_report_v1', {
      p_tenant_id: claim.tenantId, p_report: figures, p_document_id: id, p_path: path, p_file_name: fileName, p_size_bytes: bytes.length,
      p_sha256: await sha256Hex(bytes), p_text: text,
    });
  } catch (error) {
    await removeOriginal(env, path);
    if (error instanceof RpcError && error.status >= 400 && error.status < 500) throw new ZReportRejected(error.hint ?? `rpc_${error.status}`);
    throw error;
  }
  if (result?.duplicate) {
    await removeOriginal(env, path);
    return 'duplicate';
  }
  return 'stored';
}

async function scheduledZReports(env: Env, tick: Date) {
  const runDate = zReportRunDate(tick);
  if (!runDate) return;
  const started = Date.now();
  let claims: ZReportClaim[];
  try {
    claims = await serviceRpcJson<ZReportClaim[]>(env, 'claim_hellocash_z_reports_v1', { p_run_date: runDate, p_limit: 10 });
  } catch (error) {
    logEvent('error', 'cron_job', { job: 'z_reports', outcome: 'failed', errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined, ms: Date.now() - started });
    return;
  }
  let stored = 0;
  for (const claim of claims ?? []) {
    let failure: ReturnType<typeof zReportFailure> | null = null;
    const skipped: ZReportRun['skipped'] = [];
    try {
      const client = await helloCashClient(env, claim.tenantId);
      if (!client) failure = { code: 'not_connected', retry: false, message: 'HelloCash ist nicht verbunden. Bitte unter Integrationen → HelloCash den Token eintragen.' };
      else {
        const run = await collectZReports(client, claim, runDate, report => storeZReport(env, claim, report), skipped);
        stored += run.stored;
        // The new Belege go to Lexware now, not only at the next tick.
        if (run.stored && env.RESEND_API_KEY) await runDocumentJobs(env, { tenantId: claim.tenantId, limit: 10, budgetMs: 20000 }).catch(() => null);
      }
    } catch (error) {
      failure = zReportFailure(error);
    }
    if (skipped.length) {
      for (const s of skipped) logEvent('warn', 'cron_job', { job: 'z_reports', outcome: 'closing_skipped', tenantId: claim.tenantId, reportId: s.id, reason: s.code });
      failure = zReportSkipped(skipped, failure);
      const mail = await sendZReportSkippedMail(env, claim, runDate, skipped);
      logEvent(mail === 'sent' ? 'info' : 'warn', 'cron_job', { job: 'z_reports', outcome: mail === 'sent' ? 'skip_mail_sent' : 'skip_mail_not_sent', tenantId: claim.tenantId, reason: mail });
    }
    if (failure) logEvent('warn', 'cron_job', { job: 'z_reports', outcome: 'tenant_failed', tenantId: claim.tenantId, reason: failure.code });
    try {
      // A void RPC: PostgREST answers 204 without a body.
      const res = await serviceRpc(env, 'record_hellocash_z_report_run_v1', { p_tenant_id: claim.tenantId, p_error_code: failure?.code ?? null,
        p_error: failure?.message ?? null, p_retry: failure?.retry ?? false });
      if (!res.ok) throw new RpcError('record_hellocash_z_report_run_v1', res.status, await res.text());
    } catch (error) {
      logEvent('error', 'cron_job', { job: 'z_reports', outcome: 'run_not_recorded', tenantId: claim.tenantId,
        reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined });
    }
  }
  logEvent('info', 'cron_job', { job: 'z_reports', outcome: 'ok', count: stored, tenants: (claims ?? []).length, ms: Date.now() - started });
}

// ---------------------------------------------------------------------------------------------
// Chef-Briefing (docs/CHEF_BRIEFING.md, migration 202612021001): every cron tick claims the tenants whose morning hour has
// come (claim_owner_briefings_v1: from send_hour in the tenant's time zone until noon, once a day, only owners and admins
// who opted in) with yesterday's figures computed in SQL, and mails each of those people the briefing
// (ownerBriefingModel.ts briefingEmail: aggregates only, links into the admin). No model call. One idempotency key per
// tenant, day and person keeps a retried run from sending twice (Resend answers a reused key with the first mail, or
// with 409 when the retried day's figures moved on; both count as sent); a run the mail service could not take is given
// back and claimed again an hour later. Logs ids, counts and codes only, never an address.
// ---------------------------------------------------------------------------------------------
type BriefingClaim = { tenantId: string; tenantName?: string | null; runDate: string; recipients: Array<{ userId: string; email: string }>; facts: unknown };
const briefingSender = (env: Env) => env.BRIEFING_FROM || env.INVITATION_FROM || null;

async function sendOwnerBriefing(env: Env, claim: BriefingClaim, from: string): Promise<{ sent: number; errorCode: string | null; retry: boolean }> {
  const facts = parseBriefing(claim.facts);
  if (!facts) return { sent: 0, errorCode: 'facts_invalid', retry: false };
  const mail = briefingEmail(facts, env.ADMIN_URL);
  let sent = 0, errorCode: string | null = null, retry = false;
  for (const recipient of claim.recipients ?? []) {
    const to = typeof recipient?.email === 'string' ? recipient.email.trim() : '';
    if (!EMAIL.test(to)) { errorCode ??= 'recipient_invalid'; continue; }
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json',
        'idempotency-key': `owner-briefing/${claim.tenantId}/${claim.runDate}/${recipient.userId}` },
      body: JSON.stringify({ from, to: [to], subject: mail.subject, text: mail.text, html: mail.html }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (response?.ok || response?.status === 409) { sent++; continue; }
    errorCode = response ? `resend_${response.status}` : 'resend_unreachable';
    // The mail service was busy or not reachable: the whole day is given back (people it reached keep their key).
    if (briefingRetryable(errorCode)) retry = true;
  }
  return { sent, errorCode, retry };
}

async function scheduledOwnerBriefings(env: Env) {
  const from = briefingSender(env);
  if (!env.RESEND_API_KEY || !from) return;
  const started = Date.now();
  let claims: BriefingClaim[];
  try {
    claims = await serviceRpcJson<BriefingClaim[]>(env, 'claim_owner_briefings_v1', { p_limit: 10 });
  } catch (error) {
    logEvent('error', 'cron_job', { job: 'owner_briefing', outcome: 'failed', errorName: error instanceof Error ? error.name : typeof error,
      reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined, ms: Date.now() - started });
    return;
  }
  let sent = 0;
  for (const claim of claims ?? []) {
    const result = await sendOwnerBriefing(env, claim, from).catch(() => ({ sent: 0, errorCode: 'exception', retry: true }));
    sent += result.sent;
    if (result.errorCode) logEvent('warn', 'cron_job', { job: 'owner_briefing', outcome: 'tenant_failed', tenantId: claim.tenantId, reason: result.errorCode, count: result.sent });
    try {
      // A void RPC: PostgREST answers 204 without a body.
      const res = await serviceRpc(env, 'record_owner_briefing_run_v1', { p_tenant_id: claim.tenantId, p_sent: result.sent,
        p_error_code: result.errorCode, p_retry: result.retry });
      if (!res.ok) throw new RpcError('record_owner_briefing_run_v1', res.status, await res.text());
    } catch (error) {
      logEvent('error', 'cron_job', { job: 'owner_briefing', outcome: 'run_not_recorded', tenantId: claim.tenantId,
        reason: error instanceof RpcError ? error.code ?? `rpc_${error.status}` : undefined });
    }
  }
  if ((claims ?? []).length) logEvent('info', 'cron_job', { job: 'owner_briefing', outcome: 'ok', count: sent, tenants: claims.length, ms: Date.now() - started });
}

type InboundRoute = { tenantId: string; tenantActive: boolean; enabled: boolean; senders: string[] };

// One document attachment of an inbound mail into Belege ("zu prüfen"): the original in Storage, the document row
// (receive_accounting_document_v1; a redelivery of the same attachment returns the stored one and drops the new copy).
// Throws (the original removed) on a failure. Shared by the Belege address and Usta's mailbox (ustaMailApi.ts).
async function storeMailAttachment(env: Env, tenantId: string, attachment: InboundAttachment, mail: InboundMail, sender: string, messageId: string) {
  const sniffed = sniffDocument(attachment.content);
  if (!sniffed.ok) throw new Error('not_a_document');
  const id = crypto.randomUUID();
  const path = `${tenantId}/${id}.${sniffed.extension}`;
  const extraction = sniffed.mimeType === 'application/xml' ? parseEInvoice(new TextDecoder().decode(attachment.content)) : null;
  try {
    await storeOriginal(env, path, attachment.content, sniffed.mimeType);
    const document = await serviceRpcJson<{ id: string; duplicateDelivery?: boolean }>(env, 'receive_accounting_document_v1', {
      p_tenant_id: tenantId, p_document_id: id, p_path: path, p_file_name: safeFileName(attachment.filename, sniffed.extension),
      p_mime_type: sniffed.mimeType, p_size_bytes: attachment.content.length, p_sha256: await sha256Hex(attachment.content),
      p_email: { from: sender, subject: mail.subject, messageId }, p_extraction: extraction,
      // The rule for unseen mail: a subject (also of a mail attached to it) or file name that points at a sensitive
      // letter keeps it from the AI.
      p_sensitive: looksSensitive(mail.subject, ...mail.attachedSubjects, attachment.filename), p_ai_ready: documentExtractor(env) !== null,
    });
    if (document.duplicateDelivery) await removeOriginal(env, path);
    return document;
  } catch (error) {
    await removeOriginal(env, path);
    throw error;
  }
}

// The mail itself, linked to its documents (a redelivery links what is missing and keeps the stored text).
async function recordDocumentMail(env: Env, tenantId: string, documentIds: string[], mail: InboundMail, sender: string, messageId: string) {
  await serviceRpcJson(env, 'record_accounting_document_mail_v1', {
    p_tenant_id: tenantId, p_source: 'email', p_document_ids: documentIds,
    p_mail: { messageId, subject: mail.subject, from: mail.headerFrom ?? sender, fromName: mail.fromName, date: mail.date, text: mail.text,
      sensitive: looksSensitive(mail.subject, ...mail.attachedSubjects, ...mail.attachments.map(a => a.filename)) },
  });
}

// Usta's mailbox (ustaMailApi.ts): the document attachments of a supplier's mail into Belege, then the mail linked to
// them. A failing attachment stops (the mail is still delivered; the error is logged by the caller).
async function storeUstaMailDocuments(env: Env, tenantId: string, mail: InboundMail, sender: string, messageId: string): Promise<string[]> {
  const ids: string[] = [];
  for (const attachment of mail.attachments) {
    if (!sniffDocument(attachment.content).ok) continue;
    ids.push((await storeMailAttachment(env, tenantId, attachment, mail, sender, messageId)).id);
  }
  if (ids.length) await recordDocumentMail(env, tenantId, ids, mail, sender, messageId);
  return ids;
}

// Cloudflare Email Routing: a mail to <local part>@DOCUMENT_INBOUND_DOMAIN. Rejected (bounced with a German reason)
// unless the address is on, the sender allowed and authenticated, and an attachment is a document.
async function receiveDocumentMail(message: InboundEmailMessage, env: Env) {
  // detail: a finer code for the log only (e.g. whether Cloudflare's verdict was missing or did not match the sender).
  const reject = (reason: keyof typeof INBOUND_REJECTIONS, tenantId?: string, detail?: string) => {
    logEvent('warn', 'document_mail', { outcome: 'rejected', reason: detail ?? reason, tenantId });
    message.setReject(INBOUND_REJECTIONS[reason]);
  };
  const domain = inboundDomain(env);
  if (!domain || missingServiceConfig(env)) return reject('not_configured');
  const to = message.to.trim().toLowerCase();
  const at = to.lastIndexOf('@');
  const localPart = to.slice(0, at);
  if (at < 1 || to.slice(at + 1) !== domain || !/^[a-z0-9-]{1,60}$/.test(localPart)) return reject('unknown_address');
  const route = await serviceRpcJson<InboundRoute | null>(env, 'accounting_inbound_route_v1', { p_local_part: localPart });
  if (!route) return reject('unknown_address');
  if (!route.enabled || !route.tenantActive) return reject('disabled', route.tenantId);
  if (message.rawSize > MAX_INBOUND_MAIL_BYTES) return reject('too_large', route.tenantId);

  const mail = await parseInboundMail(new Uint8Array(await new Response(message.raw).arrayBuffer()));
  const verdict = authorizeSender({ envelopeFrom: message.from, headerFrom: mail.headerFrom, authentication: mail.authentication, senders: route.senders });
  if (!verdict.ok) {
    return reject(verdict.reason, route.tenantId, verdict.reason === 'not_authenticated' ? (mail.authentication ? 'auth_not_aligned' : 'no_auth_results') : undefined);
  }

  // Mails without a Message-ID still need one key per mail for redelivery.
  const messageId = mail.messageId ?? `<no-id-${await sha256Hex(new TextEncoder().encode(`${verdict.sender}|${mail.subject ?? ''}|${message.rawSize}`))}>`;
  let stored = 0;
  const documentIds: string[] = [];
  let failure: keyof typeof INBOUND_REJECTIONS | null = null;
  for (const attachment of mail.attachments) {
    if (!sniffDocument(attachment.content).ok) continue;
    try {
      const document = await storeMailAttachment(env, route.tenantId, attachment, mail, verdict.sender, messageId);
      if (!document.duplicateDelivery) stored += 1;
      documentIds.push(document.id);
    } catch (error) {
      if (error instanceof RpcError && error.hint === 'daily_limit') failure = 'daily_limit';
      else if (error instanceof RpcError && error.hint === 'inbound_disabled') failure = 'disabled';
      else {
        logEvent('error', 'document_mail', { outcome: 'failed', tenantId: route.tenantId, errorName: error instanceof Error ? error.name : typeof error,
          reason: error instanceof RpcError ? error.hint ?? error.code ?? `rpc_${error.status}` : undefined });
        failure = 'failed';
      }
      break;
    }
  }
  if (!failure && !mail.attachments.some(a => sniffDocument(a.content).ok)) return reject('no_documents', route.tenantId);
  // The mail itself, linked to its documents (a redelivery links what is missing and keeps the stored text), also when a
  // later attachment failed and the mail is bounced. The documents are the point of the address: a mail that cannot be
  // recorded is logged, not bounced.
  if (documentIds.length) {
    try {
      await recordDocumentMail(env, route.tenantId, documentIds, mail, verdict.sender, messageId);
    } catch (error) {
      logEvent('error', 'document_mail', { outcome: 'mail_not_recorded', tenantId: route.tenantId, errorName: error instanceof Error ? error.name : typeof error,
        reason: error instanceof RpcError ? error.hint ?? error.code ?? `rpc_${error.status}` : undefined });
    }
  }
  if (failure) return reject(failure, route.tenantId);
  logEvent('info', 'document_mail', { outcome: 'stored', tenantId: route.tenantId, count: stored });
}

// ---------------------------------------------------------------------------------------------
// Legal texts (DEV-014): adapters for online legal-text providers. A push provider calls a platform
// endpoint with every new version of a text and identifies the restaurant by the pairing token that
// restaurant created in the admin (create_legal_provider_token_v1). The database checks the token by
// its hash and stores the text untrusted; the shop sanitizes it before rendering.
// ---------------------------------------------------------------------------------------------
type LegalTextType = 'impressum' | 'datenschutz' | 'agb' | 'widerruf';
type LegalPush = { token: string; type: LegalTextType; title: string; html: string };
type LegalTokenCheck = 'ok' | 'unauthorized' | 'suspended';
interface LegalTextProvider {
  id: 'itrk';
  handle(req: Request, env: Env): Promise<Response>;
}

const LEGAL_TEXT_TYPES: LegalTextType[] = ['impressum', 'datenschutz', 'agb', 'widerruf'];
// A push carries the text as plain text, HTML and a base64 PDF; the PDF can be a few MB.
const LEGAL_PUSH_MAX_BYTES = 8 * 1024 * 1024;

async function legalRpc(env: Env, name: string, body: unknown) {
  const url = env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
  return fetch(`${url}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

async function checkLegalToken(env: Env, provider: string, token: string): Promise<LegalTokenCheck | null> {
  const res = await legalRpc(env, 'check_legal_provider_token_v1', { p_provider: provider, p_token: token }).catch(() => null);
  if (!res?.ok) return null;
  const result = await res.json().catch(() => null);
  return result === 'ok' || result === 'unauthorized' || result === 'suspended' ? result : null;
}

async function storeLegalText(env: Env, provider: string, push: LegalPush): Promise<LegalTokenCheck | 'stored' | null> {
  const res = await legalRpc(env, 'receive_legal_provider_text_v1', {
    p_provider: provider, p_token: push.token, p_type: push.type, p_title: push.title, p_html: push.html,
  }).catch(() => null);
  if (!res?.ok) return null;
  const result = await res.json().catch(() => null);
  return result === 'stored' || result === 'unauthorized' || result === 'suspended' ? result : null;
}

// IT-Recht Kanzlei München, Legal Text Interface (LTI XML Specification, api_version 1.0):
// POST with an <api> document (raw text/xml or form field "xml"), actions version/getversion,
// getaccountlist and push; token authentication via user_auth_token; reply <response> with
// status success or error plus a numeric error code.
// Same limits as tenant_legal_texts and receive_legal_provider_text_v1 (characters, after trimming).
const LEGAL_TITLE_MAX_CHARS = 200;
const LEGAL_HTML_MAX_CHARS = 300000;

const ITRK_ERRORS = {
  version: 1, auth: 3, type: 4, html: 6, language: 9, action: 10, xml: 12, country: 17, title: 18,
  save: 50, other: 99, unavailableLanguage: 82,
} as const;

function xmlEscape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function xmlDecode(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_match, entity: string) => {
    const name = entity.toLowerCase();
    if (!name.startsWith('#')) return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[name];
    const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
  });
}

// The LTI document is flat: one <api> root with simple child elements. Returns the element's text
// (CDATA kept verbatim, entities decoded otherwise), '' for an empty element, null when absent.
function ltiField(xml: string, name: string): string | null {
  const match = xml.match(new RegExp(`<${name}\\s*(?:/>|>([\\s\\S]*?)</${name}\\s*>)`));
  if (!match) return null;
  const raw = (match[1] ?? '').trim();
  const cdata = raw.match(/^<!\[CDATA\[([\s\S]*)\]\]>$/);
  return cdata ? cdata[1] : xmlDecode(raw);
}

function itrkResponse(fields: Record<string, string>, extra = '') {
  const body = Object.entries({ ...fields, meta_shopversion: 'koefteman-platform', meta_modulversion: '1.0' })
    .map(([key, value]) => `<${key}>${xmlEscape(value)}</${key}>`).join('');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<response>${body}${extra}</response>`, {
    status: 200,
    headers: { 'content-type': 'text/xml; charset=utf-8' },
  });
}
const itrkSuccess = (extra = '') => itrkResponse({ status: 'success' }, extra);
const itrkError = (code: number, message: string) => itrkResponse({ status: 'error', error: String(code), error_message: message });

async function readLegalPushBody(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > LEGAL_PUSH_MAX_BYTES) return null;
  const body = await req.text();
  if (body.length > LEGAL_PUSH_MAX_BYTES) return null;
  if ((req.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded')) {
    return new URLSearchParams(body).get('xml');
  }
  return body;
}

const itrkProvider: LegalTextProvider = {
  id: 'itrk',
  async handle(req, env) {
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    if (missingServiceConfig(env)) return itrkError(ITRK_ERRORS.other, 'Schnittstelle ist auf Plattformseite nicht konfiguriert.');
    const xml = await readLegalPushBody(req);
    if (!xml || !/<api[\s>]/.test(xml)) return itrkError(ITRK_ERRORS.xml, 'XML konnte nicht verarbeitet werden.');
    if (ltiField(xml, 'api_version') !== '1.0') return itrkError(ITRK_ERRORS.version, 'Unbekannte API-Version.');
    const action = ltiField(xml, 'action');
    if (action !== 'version' && action !== 'getversion' && action !== 'getaccountlist' && action !== 'push') {
      return itrkError(ITRK_ERRORS.action, 'Unbekannte Aktion.');
    }

    // The pairing token is the restaurant's credential; it is checked by its hash and never logged.
    const token = ltiField(xml, 'user_auth_token') ?? '';
    if (action !== 'push') {
      const check = await checkLegalToken(env, 'itrk', token);
      if (check === null) return itrkError(ITRK_ERRORS.other, 'Zugang konnte nicht geprüft werden. Bitte später erneut versuchen.');
      if (check === 'unauthorized') return itrkError(ITRK_ERRORS.auth, 'Token unbekannt. Bitte den Token aus dem Restaurant-Admin (Rechtstexte) hinterlegen.');
      if (check === 'suspended') return itrkError(ITRK_ERRORS.other, 'Dieser Betrieb ist gesperrt.');
      // One sales channel per restaurant: German texts for Germany only.
      return action === 'getaccountlist'
        ? itrkSuccess('<account><accountid>0</accountid><accountname/><locales><locale>de</locale></locales><countries><country>DE</country></countries></account>')
        : itrkSuccess();
    }

    const type = ltiField(xml, 'rechtstext_type') as LegalTextType | null;
    if (!type || !LEGAL_TEXT_TYPES.includes(type)) return itrkError(ITRK_ERRORS.type, 'Rechtstext-Typ wird nicht unterstützt.');
    const language = ltiField(xml, 'rechtstext_language');
    if (!language) return itrkError(ITRK_ERRORS.language, 'Sprache fehlt.');
    if (language !== 'de') return itrkError(ITRK_ERRORS.unavailableLanguage, 'Es werden nur deutsche Rechtstexte angezeigt.');
    if (ltiField(xml, 'rechtstext_country') !== 'DE') return itrkError(ITRK_ERRORS.country, 'Nur Deutschland (DE) wird unterstützt.');
    const title = ltiField(xml, 'rechtstext_title')?.trim() ?? '';
    if (!title) return itrkError(ITRK_ERRORS.title, 'Titel fehlt.');
    if (Array.from(title).length > LEGAL_TITLE_MAX_CHARS) return itrkError(ITRK_ERRORS.title, `Titel ist länger als ${LEGAL_TITLE_MAX_CHARS} Zeichen.`);
    // The specification allows the HTML variant to arrive URL-encoded instead of entity-encoded.
    let html = ltiField(xml, 'rechtstext_html')?.trim() ?? '';
    if (!html.includes('<') && /%3C/i.test(html)) {
      try { html = decodeURIComponent(html.replace(/\+/g, ' ')).trim(); } catch { html = ''; }
    }
    if (!html) return itrkError(ITRK_ERRORS.html, 'HTML-Text fehlt.');
    if (Array.from(html).length > LEGAL_HTML_MAX_CHARS) return itrkError(ITRK_ERRORS.html, `HTML-Text ist länger als ${LEGAL_HTML_MAX_CHARS} Zeichen.`);

    const stored = await storeLegalText(env, 'itrk', { token, type, title, html });
    if (stored === 'unauthorized') return itrkError(ITRK_ERRORS.auth, 'Token unbekannt. Bitte den Token aus dem Restaurant-Admin (Rechtstexte) hinterlegen.');
    if (stored === 'suspended') return itrkError(ITRK_ERRORS.other, 'Dieser Betrieb ist gesperrt.');
    if (stored !== 'stored') {
      logEvent('error', 'legal_text_store_failed', { provider: 'itrk', type });
      return itrkError(ITRK_ERRORS.save, 'Rechtstext konnte nicht gespeichert werden. Bitte später erneut übertragen.');
    }
    return itrkSuccess();
  },
};

const LEGAL_TEXT_PROVIDERS = new Map<string, LegalTextProvider>([['/api/legal/itrk', itrkProvider]]);

// ---------------------------------------------------------------------------------------------
// Team invitations (migration 202610151747, docs/security/ADMIN_AUTHORIZATION.md "Team invitations").
// Create and resend run here because the link is mailed by the server: the service-role RPC returns the
// token to the Worker only, which puts it into the e-mail and never into a response. Nothing looks up
// whether the address has an account, so the answer is the same either way. List and revoke are member
// RPCs (list_tenant_invitations_v1, revoke_tenant_invitation_v1).
// ---------------------------------------------------------------------------------------------
const INVITE_TOKEN = /^[0-9a-f]{64}$/;
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const INVITATION_MAIL_TIMEOUT_MS = 10000;
const INVITATION_LOCALE_TIMEOUT_MS = 2000;

type InvitationMail = {
  id: string; email: string; role: Role; createdAt: string; sentAt: string; sendCount: number; expiresAt: string; expired: boolean;
  invitedBy: string | null; token: string; tenantId: string; tenantName: string; timezone: string | null;
  sender: { name: string | null; email: string | null; replyTo: string | null } | null;
};

// The RPCs' snake_case hints; anything else is an upstream error.
const INVITATION_REFUSALS: Record<string, [number, string]> = {
  invalid_email: [400, 'Bitte gib eine gültige E-Mail-Adresse ein.'],
  invalid_role: [400, 'Unbekannte Rolle.'],
  owner_role: [403, 'Nur Inhaber können die Inhaber-Rolle vergeben oder ändern.'],
  seller_role: [403, 'Nur Inhaber können die Rolle Verkäufer vergeben, ändern oder entfernen.'],
  already_member: [409, 'Diese Person gehört schon zum Team.'],
  invitation_limit: [409, 'Es gibt zu viele offene Einladungen. Bitte widerrufe zuerst alte Einladungen.'],
  invitation_cooldown: [429, 'Die Einladung wurde gerade erst verschickt. Bitte warte eine Minute.'],
  invitation_invalid: [404, 'Diese Einladung gilt nicht mehr. Bitte um eine neue Einladung.'],
  invitation_expired: [410, 'Diese Einladung ist abgelaufen. Bitte um eine neue Einladung.'],
  email_mismatch: [403, 'Diese Einladung gilt für eine andere E-Mail-Adresse.'],
  tenant_suspended: [403, 'Dieser Betrieb ist gesperrt.'],
};

function invitationRefusal(code: string) {
  const [status, error] = INVITATION_REFUSALS[code];
  return json({ error, code }, status, 'invitation_refused', code);
}

async function invitationRpcError(res: Response, message: string) {
  const detail = await res.text();
  let hint: unknown;
  try { hint = JSON.parse(detail).hint; } catch { hint = undefined; }
  if (typeof hint === 'string' && hint in INVITATION_REFUSALS) return invitationRefusal(hint);
  if (res.status === 401 || res.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
  return upstreamError(message, detail);
}

const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim();

const validTimeZone = (timeZone: string) => {
  try { new Intl.DateTimeFormat('en', { timeZone }); return true; } catch { return false; }
};

// The invitation in the invitee's language from the owner message catalog (docs/NACHRICHTEN_SPRACHE.md): subject,
// plain text and an HTML part with the link clickable. The expiry is shown in the restaurant's time zone.
function invitationMail(invitation: InvitationMail, link: string, locale: string) {
  const business = invitation.tenantName ? oneLine(invitation.tenantName) : renderMessage('invitation.business_fallback', locale).text;
  const timeZone = invitation.timezone && validTimeZone(invitation.timezone) ? invitation.timezone : 'Europe/Berlin';
  const m = renderMessage('invitation', locale, { business, role: `role.${invitation.role}`, link, expires: { at: invitation.expiresAt, timeZone } });
  // The link is the origin plus a hex token, so HTML escaping leaves it as it is in the escaped text.
  return { subject: m.subject, text: m.text, html: mailHtml(m).replace(link, `<a href="${link}">${link}</a>`) };
}

// The language the inviter picked for the invitee (tenant_invitations.locale, migration 202611011001). German when none
// was picked, and also when it cannot be read within two seconds, so the invitation still goes out without a noticeable delay.
async function invitationLocale(env: Env, invitationId: string): Promise<string> {
  const url = env.VITE_SUPABASE_URL?.replace(/\/+$/, '');
  const res = await fetch(`${url}/rest/v1/tenant_invitations?select=locale&id=eq.${encodeURIComponent(invitationId)}`, {
    headers: serviceHeaders(env), signal: AbortSignal.timeout(INVITATION_LOCALE_TIMEOUT_MS),
  }).catch(() => null);
  const rows = res?.ok ? await res.json().catch(() => null) as Array<{ locale?: unknown }> | null : null;
  if (!Array.isArray(rows)) {
    logEvent('warn', 'message_locale_unavailable', { reason: res ? `status_${res.status}` : 'unreachable' });
    return 'de';
  }
  const locale = rows[0]?.locale;
  return typeof locale === 'string' && locale ? locale : 'de';
}

// The invitation as the team list shows it: an allowlist, so the token and the sender settings never reach the caller.
const visibleInvitation = (invitation: InvitationMail) => ({
  id: invitation.id, email: invitation.email, role: invitation.role, createdAt: invitation.createdAt, sentAt: invitation.sentAt,
  sendCount: invitation.sendCount, expiresAt: invitation.expiresAt, expired: invitation.expired, invitedBy: invitation.invitedBy,
});

// Mails the link and answers with the invitation as the team list shows it (never the token). A mail that
// fails leaves the invitation open; the owner sends it again from the team list.
async function mailInvitation(req: Request, env: Env, invitation: InvitationMail) {
  const visible = visibleInvitation(invitation);
  const outcome = await sendInvitationMail(req, env, invitation);
  if (outcome === 'sent') return json({ invitation: visible, sent: true });
  return json({
    error: 'Die Einladung ist gespeichert, aber die E-Mail konnte nicht verschickt werden. Bitte später erneut senden.',
    invitation: visible,
    sent: false,
  }, 502, 'upstream_error', outcome);
}

// Sends the invitation e-mail with the link; 'sent' or why not (sender_missing, resend_<status>, resend_unreachable).
// locale: the language when the caller already knows it; otherwise it is read from the invitation.
async function sendInvitationMail(req: Request, env: Env, invitation: InvitationMail, locale?: string | null): Promise<string> {
  const { token, sender } = invitation;
  const name = (sender?.name || invitation.tenantName || '').replace(/[<>"\\\r\n]/g, '').trim();
  const from = sender?.email ? (name ? `"${name}" <${sender.email}>` : sender.email) : env.INVITATION_FROM;
  const link = `${new URL(req.url).origin}/#invite=${token}`;
  let outcome = 'sender_missing';
  if (from && env.RESEND_API_KEY) {
    const mail = invitationMail(invitation, link, locale || await invitationLocale(env, invitation.id));
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        'content-type': 'application/json',
        // One key per issued link: a retried request is not sent twice, a resend is.
        'idempotency-key': `tenant-invitation/${invitation.id}/${invitation.sendCount}`,
      },
      body: JSON.stringify({ from, to: [invitation.email], subject: mail.subject, text: mail.text, html: mail.html, ...(sender?.replyTo ? { reply_to: sender.replyTo } : {}) }),
      signal: AbortSignal.timeout(INVITATION_MAIL_TIMEOUT_MS),
    }).catch(() => null);
    outcome = response?.ok ? 'sent' : response ? `resend_${response.status}` : 'resend_unreachable';
  }
  return outcome;
}

function invitationConfigMissing(env: Env) {
  return missingServiceConfig(env) || !env.RESEND_API_KEY;
}

// Creates a team invitation (address and role checked here and by create_tenant_invitation_v1); the invitation with its
// token for the mail, or the refusal to answer with. Also used by the Personalbogen (POST /api/staff/create).
// roles: the team invitation also offers the seller; a Personalbogen (an employee) only the working roles.
async function openInvitation(env: Env, access: TenantAccess, rawEmail: unknown, role: unknown, roles: Role[] = ROLES): Promise<InvitationMail | Response> {
  if (invitationConfigMissing(env)) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const email = typeof rawEmail === 'string' ? rawEmail.trim() : '';
  if (email.length > 254 || !EMAIL.test(email)) return invitationRefusal('invalid_email');
  if (!roles.includes(role as Role)) return invitationRefusal('invalid_role');
  const res = await serviceRpc(env, 'create_tenant_invitation_v1', {
    p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_email: email, p_role: role, p_source: access.source,
  });
  if (!res.ok) return invitationRpcError(res, 'Die Einladung konnte nicht angelegt werden.');
  return await res.json() as InvitationMail;
}

// POST /api/team/invitations {tenantId, email, role, source}: owner/admin invite a person.
async function createInvitation(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const invitation = await openInvitation(env, access, access.body.email, access.body.role, TEAM_INVITATION_ROLES);
  if (invitation instanceof Response) return invitation;
  return mailInvitation(req, env, invitation);
}

// POST /api/team/invitations/resend {tenantId, invitationId, source}: a new link; the previous one stops working.
async function resendInvitation(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (invitationConfigMissing(env)) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const invitationId = access.body.invitationId;
  if (typeof invitationId !== 'string' || !UUID.test(invitationId)) return invitationRefusal('invitation_invalid');
  const res = await serviceRpc(env, 'resend_tenant_invitation_v1', {
    p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_invitation_id: invitationId, p_source: access.source,
  });
  if (!res.ok) return invitationRpcError(res, 'Die Einladung konnte nicht erneut gesendet werden.');
  return mailInvitation(req, env, await res.json() as InvitationMail);
}

// ---------------------------------------------------------------------------------------------
// Platform console: create a business (superadmin ship B, migration 202611020111, docs/PLATTFORM_KONSOLE.md).
// The gate is in two halves: the caller's JWT must belong to a platform admin at aal2 (platform_admin_status_v1, evaluated
// by Postgres under that JWT), then the service-role RPC checks the user id against platform_admins again and does
// everything in one transaction. The owner invitation's token comes back to this Worker only; it is mailed after the
// commit and never returned. A failed mail leaves the business and the invitation in place (resend below).
// ---------------------------------------------------------------------------------------------
const PLATFORM_REFUSALS: Record<string, [number, string]> = {
  invalid_name: [400, 'Bitte einen Namen eingeben (höchstens 120 Zeichen).'],
  invalid_slug: [400, 'Der Slug darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (höchstens 40 Zeichen, nicht mit einem Bindestrich am Anfang oder Ende).'],
  slug_taken: [409, 'Diesen Slug hat schon ein anderer Betrieb.'],
  invalid_domain: [400, 'Bitte die Domain ohne https:// und ohne Pfad eingeben, z. B. bestellen.beispiel.de.'],
  domain_taken: [409, 'Diese Domain gehört schon zu einem anderen Betrieb.'],
  invalid_locale: [400, 'Diese Sprache wird nicht angeboten.'],
  invalid_email: [400, 'Bitte eine gültige E-Mail-Adresse für den Inhaber eingeben.'],
  invalid_preset: [400, 'Dieses Design gibt es nicht.'],
  invalid_logo: [400, 'Das Logo muss ein PNG, JPG oder WebP mit höchstens 512 KB sein.'],
  copy_source_invalid: [400, 'Den Betrieb, von dem das Sortiment kopiert werden soll, gibt es nicht.'],
  tenant_exists: [409, 'Der Betrieb konnte nicht angelegt werden. Bitte erneut versuchen.'],
  owner_exists: [409, 'Der Betrieb hat schon einen Inhaber. Einladungen verschickt jetzt der Inhaber unter Team.'],
  invitation_invalid: [404, 'Für diesen Betrieb gibt es keine offene Inhaber-Einladung.'],
  invitation_cooldown: [429, 'Die Einladung wurde gerade erst verschickt. Bitte warte eine Minute.'],
};
const PLATFORM_LOCKED = 'Die Plattform-Konsole braucht die Bestätigung mit dem zweiten Faktor.';
const SLUG = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const PLATFORM_MAIL_FAILED = 'Der Betrieb ist angelegt, aber die Einladung an den Inhaber konnte nicht verschickt werden. Bitte später erneut senden.';

function platformRefusal(code: string) {
  const [status, error] = PLATFORM_REFUSALS[code];
  return json({ error, code }, status, 'platform_refused', code);
}

async function platformRpcError(res: Response, message: string) {
  const detail = await res.text();
  let parsed: { hint?: unknown; code?: unknown } = {};
  try { parsed = JSON.parse(detail); } catch { parsed = {}; }
  if (typeof parsed.hint === 'string' && parsed.hint in PLATFORM_REFUSALS) return platformRefusal(parsed.hint);
  if (parsed.code === '42501') return json({ error: PLATFORM_LOCKED, code: 'platform_locked' }, 403, 'forbidden', 'platform_locked');
  return upstreamError(message, detail);
}

// The signed-in platform admin at aal2, or the response to send. The user comes from Supabase Auth (the token is
// verified there), the platform state from platform_admin_status_v1 under the same JWT.
async function authorizePlatform(req: Request, env: Env): Promise<{ userId: string; body: Record<string, unknown> } | Response> {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (missingServiceConfig(env) || !env.VITE_SUPABASE_ANON_KEY) return json({ error: 'Die Plattform ist serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== 'object') return json({ error: 'Ungültige Anfrage.' }, 400, 'invalid_input');
  const url = env.VITE_SUPABASE_URL.replace(/\/+$/, '');
  let user: Response, status: Response;
  try {
    [user, status] = await Promise.all([
      fetch(`${url}/auth/v1/user`, { headers: { apikey: env.VITE_SUPABASE_ANON_KEY, authorization: `Bearer ${token}` } }),
      supabaseRequest(env, 'rpc/platform_admin_status_v1', token, { method: 'POST', body: '{}' }),
    ]);
  } catch (error) {
    return upstreamError('Berechtigung konnte nicht geprüft werden.', error, 503);
  }
  if (user.status === 401 || user.status === 403 || status.status === 401) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (!user.ok) return upstreamError('Berechtigung konnte nicht geprüft werden.', await user.text(), 503);
  if (!status.ok) {
    const detail = await status.text();
    if (status.status === 403 || /42501/.test(detail)) return json({ error: PLATFORM_LOCKED, code: 'platform_locked' }, 403, 'forbidden', 'platform_locked');
    return upstreamError('Berechtigung konnte nicht geprüft werden.', detail, 503);
  }
  const id = (await user.json().catch(() => null) as { id?: unknown } | null)?.id;
  const state = await status.json().catch(() => null) as { active?: unknown } | null;
  if (typeof id !== 'string' || !UUID.test(id)) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (state?.active !== true) return json({ error: PLATFORM_LOCKED, code: 'platform_locked' }, 403, 'forbidden', 'platform_locked');
  return { userId: id, body };
}

// The logo the admin UI prepared (logoImage.ts: PNG, JPEG or WebP of at most 512 KB) as base64; checked by its bytes.
const LOGO_TYPES: Record<string, { ext: string; magic: (b: Uint8Array) => boolean }> = {
  'image/png': { ext: 'png', magic: b => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/jpeg': { ext: 'jpg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/webp': { ext: 'webp', magic: b => String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP' },
};
const LOGO_MAX_BYTES = 524288;
function platformLogo(raw: unknown): { type: string; ext: string; bytes: Uint8Array } | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  const logo = raw as { type?: unknown; data?: unknown };
  const kind = typeof logo.type === 'string' ? LOGO_TYPES[logo.type] : undefined;
  if (!kind || typeof logo.data !== 'string' || logo.data.length > Math.ceil(LOGO_MAX_BYTES / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(logo.data)) return 'invalid';
  let bytes: Uint8Array;
  try { bytes = Uint8Array.from(atob(logo.data), c => c.charCodeAt(0)); } catch { return 'invalid'; }
  if (bytes.length < 12 || bytes.length > LOGO_MAX_BYTES || !kind.magic(bytes)) return 'invalid';
  return { type: logo.type as string, ext: kind.ext, bytes };
}

const logoObjectUrl = (env: Env, path: string) =>
  `${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/tenant-logos/${path.split('/').map(encodeURIComponent).join('/')}`;
async function removeLogoObject(env: Env, path: string) {
  await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/storage/v1/object/tenant-logos`, {
    method: 'DELETE', headers: serviceHeaders(env), body: JSON.stringify({ prefixes: [path] }),
  }).catch(() => null);
}

type PlatformCreated = { tenant: { id: string; name: string; slug: string; domain: string | null }; copied: Record<string, number> | null;
  locale: string | null; invitation: InvitationMail };

// Answers with the business and the invitation as the team list shows it (never the token); sent tells whether the mail
// went out. The business exists either way.
async function platformAnswer(req: Request, env: Env, created: PlatformCreated, status: number) {
  const outcome = await sendInvitationMail(req, env, created.invitation, created.locale);
  const answer = { tenant: created.tenant, copied: created.copied ?? null, invitation: visibleInvitation(created.invitation), sent: outcome === 'sent' };
  if (outcome === 'sent') return json(answer, status);
  return json({ ...answer, mailError: PLATFORM_MAIL_FAILED }, status, 'upstream_error', outcome);
}

// POST /api/platform/tenants {name, slug, domain?, locale, ownerEmail, copyFrom?, designPreset?, logo?: {type, data}}
async function platformCreateTenant(req: Request, env: Env) {
  const access = await authorizePlatform(req, env);
  if (access instanceof Response) return access;
  if (!env.RESEND_API_KEY) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const b = access.body;
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const slug = text(b.slug).toLowerCase(), ownerEmail = text(b.ownerEmail).toLowerCase(), domain = text(b.domain).toLowerCase();
  if (!text(b.name) || text(b.name).length > 120) return platformRefusal('invalid_name');
  if (!SLUG.test(slug)) return platformRefusal('invalid_slug');
  if (domain && (domain.length > 253 || !DOMAIN.test(domain))) return platformRefusal('invalid_domain');
  if (ownerEmail.length > 254 || !EMAIL.test(ownerEmail)) return platformRefusal('invalid_email');
  const copyFrom = b.copyFrom === undefined || b.copyFrom === null || b.copyFrom === '' ? null : b.copyFrom;
  if (copyFrom !== null && (typeof copyFrom !== 'string' || !UUID.test(copyFrom))) return platformRefusal('copy_source_invalid');
  const logo = platformLogo(b.logo);
  if (logo === 'invalid') return platformRefusal('invalid_logo');

  // The id is chosen here so the logo can go into the new business's folder before the transaction, which then checks it.
  const tenantId = crypto.randomUUID();
  let logoPath: string | null = null;
  if (logo) {
    logoPath = `${tenantId}/${crypto.randomUUID()}.${logo.ext}`;
    const stored = await fetch(logoObjectUrl(env, logoPath), {
      method: 'POST',
      headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': logo.type, 'x-upsert': 'false' },
      body: logo.bytes as Uint8Array<ArrayBuffer>,
    }).catch(() => null);
    if (!stored?.ok) return json({ error: 'Das Logo konnte nicht gespeichert werden. Bitte erneut versuchen oder ohne Logo anlegen.' }, 502, 'upstream_error', stored ? `storage_${stored.status}` : 'storage_unreachable');
  }
  const res = await serviceRpc(env, 'platform_create_tenant_v1', {
    p_actor_user_id: access.userId, p_tenant_id: tenantId, p_name: text(b.name), p_slug: slug, p_domain: domain || null,
    p_locale: text(b.locale) || 'de', p_owner_email: ownerEmail, p_copy_from: copyFrom, p_logo_path: logoPath,
    p_design_preset: text(b.designPreset) || 'papier',
  }).catch(() => null);
  if (!res) return upstreamError('Keine Antwort von der Datenbank: Ob der Betrieb angelegt wurde, ist unklar. Bitte erst die Liste der Betriebe prüfen, bevor du es erneut versuchst.', 'unreachable', 503);
  if (!res.ok) {
    if (logoPath) await removeLogoObject(env, logoPath);
    return platformRpcError(res, 'Der Betrieb konnte nicht angelegt werden.');
  }
  return platformAnswer(req, env, await res.json() as PlatformCreated, 201);
}

// POST /api/platform/tenants/invitation {tenantId}: a new link for the owner invitation of a business without an owner.
async function platformResendOwnerInvitation(req: Request, env: Env) {
  const access = await authorizePlatform(req, env);
  if (access instanceof Response) return access;
  if (!env.RESEND_API_KEY) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const tenantId = access.body.tenantId;
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return platformRefusal('invitation_invalid');
  requestTenants.set(req, tenantId);
  const res = await serviceRpc(env, 'platform_resend_owner_invitation_v1', { p_actor_user_id: access.userId, p_tenant_id: tenantId });
  if (!res.ok) return platformRpcError(res, 'Die Einladung konnte nicht erneut gesendet werden.');
  return platformAnswer(req, env, { copied: null, ...await res.json() } as PlatformCreated, 200);
}

// The invitee's side: no session needed, the token from the e-mail is the credential.
async function readInvitationRequest(req: Request): Promise<{ token: string; body: Record<string, unknown> } | Response> {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const token = body?.token;
  if (typeof token !== 'string' || !INVITE_TOKEN.test(token)) return invitationRefusal('invitation_invalid');
  return { token, body: body ?? {} };
}

type InvitationPreview = { status: 'pending' | 'expired' | 'invalid'; email?: string; role?: Role; expiresAt?: string; tenantName?: string };

// Abuse protection (docs/MISSBRAUCHSSCHUTZ.md): invitation preview and accept are open to anyone with a link, the
// printers' SDP endpoint and the Theke's Solo checkout on the kitchen host (not behind Access) to anyone on the
// internet, so each request counts against a limit per client address
// (consume_rate_limit_v1). The address is the one Cloudflare reports (cf-connecting-ip); it is hashed in the database
// and never logged. Without an address (local development) or when the limiter is unreachable the request goes on, so
// an outage of the limiter never locks invitees or printers out.
const RATE_LIMITED = 'Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.';
async function rateLimited(req: Request, env: Env, action: 'invitation_preview' | 'invitation_accept' | 'print_poll' | 'kitchen_sumup_start' | 'kitchen_sumup_poll'
  | 'kiosk_sumup_start' | 'kiosk_sumup_poll'): Promise<Response | null> {
  const ip = req.headers.get('cf-connecting-ip');
  if (!ip) return null;
  try {
    const res = await serviceRpc(env, 'consume_rate_limit_v1', { p_action: action, p_client_ip: ip });
    const verdict = res.ok ? await res.json() as { allowed?: unknown; retryAfterSeconds?: unknown } : null;
    if (!verdict || verdict.allowed !== false) {
      if (!verdict) logEvent('warn', 'rate_limit_unavailable', { reason: action, status: res.status });
      return null;
    }
    const wait = Number.isInteger(verdict.retryAfterSeconds) && (verdict.retryAfterSeconds as number) > 0 ? verdict.retryAfterSeconds as number : 60;
    const response = json({ error: RATE_LIMITED, code: 'rate_limited', retryAfterSeconds: wait }, 429, 'rate_limited', action);
    response.headers.set('retry-after', String(wait));
    return response;
  } catch (error) {
    logEvent('warn', 'rate_limit_unavailable', { reason: action, errorName: error instanceof Error ? error.name : typeof error });
    return null;
  }
}

async function loadInvitationPreview(env: Env, token: string): Promise<InvitationPreview | Response> {
  const res = await serviceRpc(env, 'get_tenant_invitation_v1', { p_token: token });
  if (!res.ok) return upstreamError('Die Einladung konnte nicht geladen werden.', await res.text(), 503);
  return await res.json() as InvitationPreview;
}

// POST /api/invitations/preview {token}: restaurant, role, address and validity for the invitation page.
async function previewInvitation(req: Request, env: Env) {
  const input = await readInvitationRequest(req);
  if (input instanceof Response) return input.status === 404 ? json({ status: 'invalid' }) : input;
  if (missingServiceConfig(env)) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const limited = await rateLimited(req, env, 'invitation_preview');
  if (limited) return limited;
  const preview = await loadInvitationPreview(env, input.token);
  return preview instanceof Response ? preview : json(preview);
}

// POST /api/invitations/accept {token, password}: a person without an account accepts. The Worker creates the
// auth user with the invited address (confirmed: the token proves the mailbox) and the chosen password, then
// accepts for that user. An address that already has an account is told to sign in instead; only the holder
// of the link learns this. Signed-in invitees accept with accept_tenant_invitation_v1 directly.
async function acceptInvitation(req: Request, env: Env) {
  const input = await readInvitationRequest(req);
  if (input instanceof Response) return input;
  const password = input.body.password;
  if (typeof password !== 'string' || password.length < 8 || password.length > 72) {
    return json({ error: 'Das Passwort braucht 8 bis 72 Zeichen.', code: 'invalid_password' }, 400, 'invalid_input', 'invalid_password');
  }
  const source = (input.body.source ?? 'admin_ui') as Source;
  if (!SOURCES.includes(source)) return json({ error: 'Unbekannte Quelle.' }, 400, 'invalid_input');
  if (missingServiceConfig(env)) return json({ error: 'Einladungen sind serverseitig noch nicht konfiguriert.' }, 503, 'config_missing');
  const limited = await rateLimited(req, env, 'invitation_accept');
  if (limited) return limited;

  const preview = await loadInvitationPreview(env, input.token);
  if (preview instanceof Response) return preview;
  if (preview.status === 'expired') return invitationRefusal('invitation_expired');
  if (preview.status !== 'pending' || !preview.email) return invitationRefusal('invitation_invalid');

  const url = env.VITE_SUPABASE_URL.replace(/\/+$/, '');
  const created = await fetch(`${url}/auth/v1/admin/users`, {
    method: 'POST',
    headers: serviceHeaders(env),
    body: JSON.stringify({ email: preview.email, password, email_confirm: true }),
  });
  const user = await created.json().catch(() => ({})) as Record<string, any>;
  if (!created.ok) {
    const code = user.error_code ?? user.code;
    if (code === 'email_exists' || code === 'user_already_exists' || /already (been )?registered/i.test(String(user.msg ?? user.message ?? ''))) {
      return json({ error: 'Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich an, um die Einladung anzunehmen.', code: 'account_exists' },
        409, 'invitation_refused', 'account_exists');
    }
    if (code === 'weak_password') {
      return json({ error: 'Dieses Passwort ist zu schwach. Bitte wähle ein längeres.', code: 'weak_password' }, 400, 'invalid_input', 'weak_password');
    }
    return upstreamError('Das Konto konnte nicht angelegt werden.', user);
  }
  const userId = user.id ?? user.user?.id;
  if (typeof userId !== 'string' || !UUID.test(userId)) return upstreamError('Das Konto konnte nicht angelegt werden.', { name: 'missing_user_id' });

  const res = await serviceRpc(env, 'accept_tenant_invitation_for_user_v1', { p_token: input.token, p_user_id: userId, p_source: source });
  if (!res.ok) {
    // Without a membership the new account is of no use; remove it so a fresh invitation starts clean.
    await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, { method: 'DELETE', headers: serviceHeaders(env) }).catch(() => null);
    return invitationRpcError(res, 'Die Einladung konnte nicht angenommen werden.');
  }
  const accepted = await res.json() as { tenantId: string; tenantName: string; role: Role; alreadyMember: boolean };
  if (UUID.test(accepted.tenantId)) requestTenants.set(req, accepted.tenantId);
  return json({ ...accepted, email: preview.email });
}

const BANNER_PHOTO_ROUTES = createBannerPhotoRoutes({
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
});

// Personalbogen (docs/PERSONALBOGEN.md): owners/admins and the employee's own record; never for source 'ai'.
const STAFF_ROUTES = createStaffRoutes({
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
  invite: (async (req: Request, env: Env, access: TenantAccess, email: unknown, role: unknown) => {
    const invitation = await openInvitation(env, access, email, role);
    if (invitation instanceof Response) return invitation;
    return { invitation: visibleInvitation(invitation), send: () => sendInvitationMail(req, env, invitation) };
  }) as never,
  revokeInvitation: (async (env: Env, access: TenantAccess, invitationId: string) => {
    await supabaseRequest(env, 'rpc/revoke_tenant_invitation_v1', access.token, {
      method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, p_invitation_id: invitationId, p_source: access.source }),
    }).catch(() => null);
  }) as never,
});

// Funk-Thermometer (docs/HACCP_TEMPERATUREN.md, haccpSensorApi.ts): SwitchBot routes for owners and admins and the cron job.
const HACCP_SENSOR_DEPS: HaccpSensorDeps = {
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
  sender: env => documentSender(env as Env),
  log: logEvent,
};
const HACCP_SENSOR_ROUTES = createHaccpSensorRoutes(HACCP_SENSOR_DEPS);

const SUMUP_DEPS = {
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
  upstreamError,
  requestOrigin: (req: Request) => new URL(req.url).origin,
};
const SUMUP_ROUTES = createSumUpRoutes(SUMUP_DEPS);
// The kitchen host (kitchenHost.ts): the Theke's Solo checkout routes only, with the same handlers. SumUp gets no
// return_url there: the webhook does not exist on that host, and the Theke's status poll asks SumUp itself.
const KITCHEN_SUMUP_ROUTES = (() => {
  const routes = createSumUpRoutes({ ...SUMUP_DEPS, requestOrigin: () => null });
  const picked = {} as Record<KitchenSumUpPath, (typeof routes)[KitchenSumUpPath]>;
  for (const path of KITCHEN_SUMUP_PATHS) picked[path] = routes[path];
  return picked;
})();
// The self-service kiosk (docs/KIOSK.md, kioskApi.ts): its card payment on its own Solo (kiosk token, no session) and, in
// the admin only, pairing a Solo to a kiosk. SumUp gets no return_url (the kiosk runs on the kitchen host, which has no
// webhook); the kiosk's status poll asks SumUp itself.
const KIOSK_ROUTES = createKioskRoutes(SUMUP_DEPS);
// The owner's app "Usta" (docs/USTA_APP.md, ustaAppApi.ts): its event feed (owners and admins) and, in the cron, the
// events' Web Push.
const USTA_APP = createUstaAppRoutes({
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
  supabaseRequest: supabaseRequest as never,
  logEvent,
});

// Usta liest und schreibt E-Mails (docs/USTA_MAIL.md, ustaMailApi.ts): the business's mailbox (email() below), Usta's
// drafts and the send on the person's click. The model and the AI budget are Usta's (agent.mail).
const USTA_MAIL = createUstaMailRoutes({
  json,
  authorizeTenant: authorizeTenant as never,
  serviceRpcJson: serviceRpcJson as never,
  supabaseRequest: supabaseRequest as never,
  logEvent,
  model: ((env: Env, tenantId: string) => {
    const config = agentAiConfig(env);
    return 'refused' in config ? null : createAgentModel(config.config, { onProviderError: logProviderError(tenantId, 'mail', config.config.provider) });
  }) as never,
  usage: ((env: Env, tenantId: string) => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    return { allow: firstBudgetCheckAhead(env, tenantId), record: (usage: AgentUsage) => meter.record({ tenantId, feature: 'agent.mail', ...usage }) };
  }) as never,
  storeDocuments: storeUstaMailDocuments as never,
  readOriginal: readOriginal as never,
});

// Usta in Belege, Stufe 2 "Briefe und Dokumente" (docs/USTA_BELEGE.md, ustaLettersApi.ts): a letter photographed in the
// chat is briefed by Usta's model (pseudonymised text, feature agent.belege); a reply by mail becomes a draft of Usta's
// mail (sent only on the person's click), a reply by post a PDF. Filing stays the person's click on the card.
const USTA_LETTERS = createUstaLetterRoutes({
  json,
  authorizeTenant: authorizeTenant as never,
  supabaseRequest: supabaseRequest as never,
  logEvent,
  model: ((env: Env, tenantId: string) => {
    const config = agentAiConfig(env);
    return 'refused' in config ? null : createAgentModel(config.config, { onProviderError: logProviderError(tenantId, 'documents', config.config.provider) });
  }) as never,
  usage: ((env: Env, tenantId: string) => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    return { allow: firstBudgetCheckAhead(env, tenantId), record: (usage: AgentUsage) => meter.record({ tenantId, feature: 'agent.belege', ...usage }) };
  }) as never,
  masked: ((env: Env, access: TenantAccess) => customerDataMasked(env, access)) as never,
});

// ---------------------------------------------------------------------------------------------
// Wissenskern: admin chat with sources (docs/WISSENSKERN.md)
// ---------------------------------------------------------------------------------------------
const KNOWLEDGE_CHAT_OFF = 'Der Agent ist auf der Plattform noch nicht eingeschaltet.';
const KNOWLEDGE_CHAT_FAILURES: Record<ChatFailureCode, [number, string]> = {
  invalid_question: [400, 'Bitte stelle eine Frage mit höchstens 1.000 Zeichen.'],
  search_unavailable: [503, 'Die Suche in deinen Belegen ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'],
  budget_exhausted: [429, 'Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.'],
  special_category: [422, 'Diese Frage berührt besonders geschützte Daten und geht nicht an ein KI-Modell.'],
  answer_check_failed: [502, 'Die Antwort hat die Datenschutzprüfung nicht bestanden und wird nicht angezeigt. Bitte stelle die Frage anders.'],
  chat_rate_limited: [429, 'Der KI-Dienst ist gerade ausgelastet. Bitte versuche es gleich noch einmal.'],
  chat_unavailable: [503, 'Der KI-Dienst ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'],
  chat_auth: [503, 'Der Zugang zum KI-Dienst wurde abgelehnt (Plattform-Einstellung).'],
  chat_rejected: [502, 'Der KI-Dienst hat die Anfrage nicht angenommen.'],
  chat_refused: [422, 'Der KI-Dienst hat diese Frage nicht beantwortet.'],
  chat_truncated: [502, 'Die Antwort wurde zu lang. Bitte stelle die Frage enger.'],
  chat_invalid_response: [502, 'Der KI-Dienst hat unerwartet geantwortet. Bitte versuche es gleich noch einmal.'],
};
// Clients per isolate, so the OAuth token of the service account is reused between requests.
let knowledgeClients: { key: string; chat: ChatModel; embedder: EmbeddingProvider } | null = null;

function knowledgeClientsFor(chat: VertexChatConfig, embedding: VertexEmbeddingConfig) {
  const key = [chat.project, chat.location, chat.model, chat.serviceAccount.clientEmail, embedding.project, embedding.location, embedding.model,
    embedding.serviceAccount.clientEmail].join('|');
  if (knowledgeClients?.key !== key) {
    knowledgeClients = { key, chat: createVertexChatModel(chat), embedder: createVertexEmbedder(embedding) };
  }
  return knowledgeClients;
}

// A PostgREST RPC under the caller's JWT (the search checks the caller's role itself); throws on an HTTP error.
async function userRpc(env: Env, token: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await supabaseRequest(env, `rpc/${name}`, token, { method: 'POST', body: JSON.stringify(args) });
  if (!res.ok) throw new Error(`rpc ${name} ${res.status}`);
  return res.json();
}

// POST /api/knowledge/chat {tenantId, question, source}: owners and admins ask their own documents. Off until the
// platform switches the chat and the embeddings on (KNOWLEDGE_CHAT_ENABLED, KNOWLEDGE_EMBEDDINGS_ENABLED). Question and
// sources are pseudonymised before any model call; the answer comes back with the real values and numbered sources
// (chunk, document, page). The log line carries codes only, never question, sources or answer.
async function knowledgeChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const chat = vertexChatConfig(env);
  if ('refused' in chat) return json({ error: KNOWLEDGE_CHAT_OFF, code: 'chat_disabled' }, 503, 'config_missing', chat.refused);
  const embedding = vertexEmbeddingConfig(env);
  if ('refused' in embedding) return json({ error: KNOWLEDGE_CHAT_OFF, code: 'chat_disabled' }, 503, 'config_missing', `embeddings_${embedding.refused}`);
  const clients = knowledgeClientsFor(chat.config, embedding.config);
  const result = await answerKnowledgeQuestion({
    tenantId: access.tenantId,
    question: typeof access.body.question === 'string' ? access.body.question : '',
    search: knowledgeRpcSearch((name, args) => userRpc(env, access.token, name, args)),
    embedder: clients.embedder,
    model: clients.chat,
    // The AI budget of the tenant (docs/KI_VERBRAUCH.md): guard before the first Vertex call, tokens recorded after.
    usage: meteredUsage(aiRpcMeter((name, args) => serviceRpcJson(env, name, args))),
  });
  if (result.ok) return json({ answer: result.answer, sources: result.sources });
  const [status, message] = KNOWLEDGE_CHAT_FAILURES[result.code];
  const response = json({ error: message, code: result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
    status, status === 400 ? 'invalid_input' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
  if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
  return response;
}

// ---------------------------------------------------------------------------------------------
// Usta, the kitchen agent (docs/KUECHEN_AGENT.md): questions about orders in the agent panel and proposals to accept a
// new order. Three gates, all server-side: the platform's model switch (AGENT_AI_PROVIDER, off by default), the
// restaurant's switch and the release of the caller's role (kitchen_agent_access_v1 under the caller's JWT; the read
// model kitchen_agent_orders_v1 checks both again). The read runs under the caller's JWT, never the service role; the
// model gets operational fields only, pseudonymised (packages/agents/src/kitchen.ts). Nothing is written here: a
// proposal is accepted by the person's click in the admin (accept_order_v1 with source ai, under their JWT). The
// service role is used for the AI budget only (kitchen_agent_budget_allows_v1: the month's AI budget and the agent's
// daily budget, before every model call; record_ai_usage_v1 after it, feature agent.orders). Log lines carry codes only.
// ---------------------------------------------------------------------------------------------
const KITCHEN_AGENT_OFF = 'Der Agent ist auf der Plattform noch nicht eingeschaltet.';
// A failure of the model provider for a platform reason (the request refused, the key or the credit, the service down):
// the person sees one plain line (USTA_TECHNICAL_ERROR, model.ts), the details go to the log (logProviderError).
// Budget and rate limit keep their own text.
const TECHNICAL_FAILURE_STATUS: Record<TechnicalFailureCode, number> = { model_unavailable: 503, model_auth: 503, model_rejected: 502 };
const TECHNICAL_FAILURES = Object.fromEntries(TECHNICAL_FAILURE_CODES.map((code) => [code, [TECHNICAL_FAILURE_STATUS[code], USTA_TECHNICAL_ERROR]])) as
  Record<TechnicalFailureCode, [number, string]>;
const KITCHEN_AGENT_FAILURES: Record<KitchenFailureCode, [number, string]> = {
  ...TECHNICAL_FAILURES,
  invalid_question: [400, 'Bitte stelle eine Frage mit höchstens 1.000 Zeichen.'],
  agent_off: [403, 'Der Agent ist für diesen Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Der Agent ist für deine Rolle noch nicht freigegeben.'],
  read_unavailable: [503, 'Die Bestellungen konnten gerade nicht gelesen werden. Bitte versuche es gleich noch einmal.'],
  special_category: [422, 'Diese Frage berührt besonders geschützte Daten und geht nicht an ein KI-Modell.'],
  budget_exhausted: [429, 'Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.'],
  daily_budget_exhausted: [429, 'Tagesbudget erreicht: Das KI-Tagesbudget für Usta ist für heute aufgebraucht. Usta antwortet morgen wieder.'],
  budget_check_failed: [503, 'Der KI-Dienst ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'],
  answer_check_failed: [502, 'Die Antwort hat die Datenschutzprüfung nicht bestanden und wird nicht angezeigt. Bitte stelle die Frage anders.'],
  model_rate_limited: [429, 'Der KI-Dienst ist gerade ausgelastet. Bitte versuche es gleich noch einmal.'],
  model_refused: [422, 'Der KI-Dienst hat diese Frage nicht beantwortet.'],
  model_truncated: [502, 'Die Antwort wurde zu lang. Bitte stelle die Frage enger.'],
  model_invalid_response: [502, 'Der KI-Dienst hat unerwartet geantwortet. Bitte versuche es gleich noch einmal.'],
  model_input_not_pseudonymised: [422, 'Diese Frage enthält Kundendaten, die nicht pseudonymisiert werden konnten. Sie geht nicht an ein KI-Modell.'],
};

// The credential guard (ustaGuides.ts credentialIn) over every text of a request the person wrote that would go to a model
// (the question, their earlier turns, a file's note): a key or password never reaches the model; the answer says so and shows the guide
// to enter it oneself. Nothing of the text is logged or kept.
function credentialReply(access: TenantAccess, texts: unknown[], extra: Record<string, unknown>): Response | null {
  const found = texts.map(credentialIn).find(Boolean);
  if (!found) return null;
  const rotate = found.pasted ? `\n\n${CREDENTIAL_ROTATE}` : '';
  if (!GUIDE_ROLES.includes(access.role)) return json({ answer: `${CREDENTIAL_ASK} ${GUIDE_OTHER_ROLE}${rotate}`, ...extra });
  return json({ answer: `${CREDENTIAL_NOTE}${rotate}`, guide: found.guide, ...extra });
}
const chatTexts = (body: Record<string, unknown>): unknown[] =>
  [body.question, ...(Array.isArray(body.history) ? body.history.flatMap(t => (t as { role?: unknown } | null)?.role === 'user' ? [(t as { content?: unknown }).content] : []) : [])];

// Usta's guided flows (ustaGuides.ts): a clear request to set up a critical thing (payment providers, legal
// texts) is answered with the guide (its id; the admin renders the steps), without a model call and without cost.
// Only owners and admins get the guide (their pages); anyone else one line. Nothing is set or connected here.
function guideReply(access: TenantAccess, extra: Record<string, unknown>): Response | null {
  const id = guideForQuestion(access.body.question);
  if (!id) return null;
  if (!GUIDE_ROLES.includes(access.role)) return json({ answer: GUIDE_OTHER_ROLE, ...extra });
  return json({ answer: guideAnswer(GUIDES[id]), guide: id, ...extra });
}
// Any other question on such a topic goes to the model; owners and admins get the guide offered (guideOffer: its id,
// the admin shows the chip "Anleitung: …").
function guideOffer(access: TenantAccess): { guideOffer?: string } {
  const id = GUIDE_ROLES.includes(access.role) ? guideTopic(access.body.question) : null;
  return id ? { guideOffer: id } : {};
}

// The restaurant's switch and the release of the caller's role, asked under the caller's JWT.
async function kitchenAgentGate(env: Env, access: TenantAccess): Promise<'open' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, 'kitchen_agent_access_v1', { p_tenant_id: access.tenantId }) as { enabled?: unknown; released?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  return gate.released === true ? 'open' : 'role_not_released';
}

// What Usta may do in the orders for a released caller (the central matrix, ustaAreas.ts): propose
// (owner, admin, kitchen: cards with "Annehmen") or read (cashier, service: answers only). The database refuses an
// accept of a read-only role again (accept_order_v1 with source ai: read_only).
const ordersAccess = (access: TenantAccess): UstaAccess => ustaAccess('orders', access.role) ?? 'read';

// POST /api/agent/kitchen/status {tenantId}: whether the agent panel is live for the caller (all three gates open) and,
// if so, access 'propose' (cards to accept) or 'read' (answers only).
async function kitchenAgentStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, ROLES);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ active: false, reason: 'platform_off' });
  let gate: Awaited<ReturnType<typeof kitchenAgentGate>>;
  try {
    gate = await kitchenAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  return json(gate === 'open' ? { active: true, access: ordersAccess(access) } : { active: false, reason: gate });
}

// The read model under the caller's JWT; the database's refusal (switch off, role not released) is passed on as such.
// By number or the current orders (at most 30): kitchen_agent_orders_v1; the orders of one day ("gestern"):
// kitchen_agent_orders_of_day_v1; the counts and sums of that day (today for the current orders): kitchen_agent_day_overview_v1.
function readKitchenOrders(env: Env, access: TenantAccess, numbers: number[] | null): Promise<KitchenOrdersRead> {
  return kitchenRead(env, access, 'kitchen_agent_orders_v1', { p_order_numbers: numbers, p_limit: 30 });
}
function readKitchenOrdersOfDay(env: Env, access: TenantAccess, day: string): Promise<KitchenDayRead> {
  return kitchenRead(env, access, 'kitchen_agent_orders_of_day_v1', { p_day: day, p_limit: 30 });
}
function readKitchenDayOverview(env: Env, access: TenantAccess, day: string): Promise<KitchenDayOverviewRead> {
  return kitchenRead(env, access, 'kitchen_agent_day_overview_v1', { p_day: day });
}
async function kitchenRead<T = KitchenDayRead>(env: Env, access: TenantAccess, fn: string, args: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await supabaseRequest(env, `rpc/${fn}`, access.token, {
      method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, ...args }),
    });
  } catch {
    throw new KitchenReadError('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw new KitchenReadError(hint === 'agent_off' || hint === 'role_not_released' ? hint : 'read_unavailable');
  }
  return await res.json() as T;
}

// The Vorführ-Modus (docs/VORFUEHRMODUS.md) for the caller, under the caller's JWT: Usta's answer then shows masked
// shapes only ("M***"). Fail closed: when the switch cannot be read, the answer is masked.
async function customerDataMasked(env: Env, access: TenantAccess): Promise<boolean> {
  try {
    const mode = await userRpc(env, access.token, 'get_tenant_demo_mode_v1', { p_tenant_id: access.tenantId }) as { masked?: unknown } | null;
    return mode?.masked !== false;
  } catch {
    return true;
  }
}

// POST /api/agent/kitchen/chat {tenantId, question, history?, pageContext?, source}: one question to the kitchen agent.
// Answer: {answer, proposals: [{action: 'accept_order', orderId, orderNumber, …}], actions: [{kind: 'open_order' |
// 'confirm_payment' | 'show_orders', …}] (buttons under the answer, checked by actionsFrom), guide? (a guided flow's id,
// ustaGuides.ts: no model call), guideOffer? (a guide offered under a model answer)}; proposals only for a role that proposes in the orders (ustaAreas.ts); nothing is changed here.
async function kitchenAgentChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, ROLES);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof kitchenAgentGate>>;
  try {
    gate = await kitchenAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ error: KITCHEN_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const guided = credentialReply(access, chatTexts(access.body), { proposals: [], actions: [] }) ?? guideReply(access, { proposals: [], actions: [] });
  if (guided) return guided;
  // A request for a mail ("Schreib Le Patron, dass …"): Usta's draft card (docs/USTA_MAIL.md), owners and admins only.
  const mail = await USTA_MAIL.chat(env, access);
  if (mail) return mail;
  return ustaAnswer(access, 'orders', onPreview => kitchenAgentAnswer(env, access, config.config, onPreview));
}

// The answer of Usta in the orders once every gate is open (kitchenAgentChat): the same JSON whether it is sent at once
// or as the final event of a streamed answer (ustaAnswer).
async function kitchenAgentAnswer(env: Env, access: TenantAccess, config: AgentAiConfig, onPreview?: AnswerPreviewSink) {
  const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
  const tenantId = access.tenantId;
  const calls: AgentUsage[] = [];
  const allow = firstBudgetCheckAhead(env, tenantId);
  const maskCustomerData = await customerDataMasked(env, access);
  const result = await answerKitchenQuestion({
    maskCustomerData,
    question: typeof access.body.question === 'string' ? access.body.question : '',
    history: access.body.history,
    pageContext: access.body.pageContext !== false,
    readOrders: numbers => readKitchenOrders(env, access, numbers),
    readOrdersOfDay: day => readKitchenOrdersOfDay(env, access, day),
    readDayOverview: day => readKitchenDayOverview(env, access, day),
    model: createAgentModel(config, { onProviderError: logProviderError(tenantId, 'orders', config.provider) }),
    // The AI budget of the restaurant and the agent's daily budget (docs/KI_VERBRAUCH.md, docs/KUECHEN_AGENT.md "Kosten"):
    // asked before every model call (fail closed on an unexpected answer; the first one runs next to the reads), the
    // billed tokens of each call recorded after.
    usage: {
      allow,
      record: usage => { calls.push(usage); return meter.record({ tenantId, feature: 'agent.orders', ...usage }); },
    },
    ...(onPreview ? { onPreview } : {}),
  });
  await recordEvalCandidate(env, tenantId, { area: 'orders', result, question: access.body.question, history: access.body.history, calls });
  // A read-only role (cashier, service) gets the answer without proposal cards.
  if (result.ok) return json({ answer: result.answer, proposals: ordersAccess(access) === 'propose' ? result.proposals : [], actions: result.actions, ...guideOffer(access) });
  const [status, message] = KITCHEN_AGENT_FAILURES[result.code];
  const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
    status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
  if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
  return response;
}

// ---------------------------------------------------------------------------------------------
// Usta in Sortiment (docs/USTA_SORTIMENT.md): questions about the catalog and proposals (new category, new product,
// price / description, in the shop on/off) for owners and admins. The same three gates as in the orders: the platform's
// model switch (AGENT_AI_PROVIDER), the restaurant's switch and the release of the caller's role for Sortiment
// (usta_sortiment_access_v1 under the caller's JWT; the read usta_sortiment_read_v1 checks both again). The read runs
// under the caller's JWT. The checked proposals are stored with the service role (record_agent_proposals_v1, which
// checks the caller's release and every proposal again): a person cannot forge one. Nothing in the catalog is changed
// here; "Annehmen" in the admin runs accept_agent_proposal_v1 under the person's own login. The AI budget is the same as
// Usta's in the orders (kitchen_agent_budget_allows_v1); recorded as feature agent.sortiment (agent.import for a file).
// ---------------------------------------------------------------------------------------------
const SORTIMENT_AGENT_FAILURES: Record<SortimentFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  role_not_released: [403, 'Usta ist im Sortiment für deine Rolle nicht freigegeben (nur Inhaber und Admin).'],
  read_unavailable: [503, 'Das Sortiment konnte gerade nicht gelesen werden. Bitte versuche es gleich noch einmal.'],
};

async function sortimentAgentGate(env: Env, access: TenantAccess): Promise<'open' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, 'usta_sortiment_access_v1', { p_tenant_id: access.tenantId }) as { enabled?: unknown; released?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  return gate.released === true ? 'open' : 'role_not_released';
}

// POST /api/agent/sortiment/status {tenantId}: whether Usta answers in Sortiment for the caller (owner and admin only).
async function sortimentAgentStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ active: false, reason: 'platform_off' });
  let gate: Awaited<ReturnType<typeof sortimentAgentGate>>;
  try {
    gate = await sortimentAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  return json(gate === 'open' ? { active: true } : { active: false, reason: gate });
}

async function readSortiment(env: Env, access: TenantAccess): Promise<SortimentRead> {
  let res: Response;
  try {
    res = await supabaseRequest(env, 'rpc/usta_sortiment_read_v1', access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) });
  } catch {
    throw new SortimentReadError('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw new SortimentReadError(hint === 'agent_off' || hint === 'role_not_released' ? hint : 'read_unavailable');
  }
  return await res.json() as SortimentRead;
}

// The price formula and the net cost per product (usta_price_basis_v1, owners and admins only) under the caller's JWT,
// for Usta's price from the cost; never sent to the model. A failure leaves every cost unknown (Usta asks).
async function readPriceBasis(env: Env, access: TenantAccess): Promise<PriceBasisRead> {
  const res = await supabaseRequest(env, 'rpc/usta_price_basis_v1', access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) });
  if (!res.ok) throw new Error('price_basis_unavailable');
  return await res.json() as PriceBasisRead;
}

// The declaration per product and the products its option groups offer (usta_allergen_read_v1, owners and admins
// released for Sortiment) under the caller's JWT, for an allergen list; never sent to the model.
async function readAllergenInfo(env: Env, access: TenantAccess): Promise<unknown> {
  const res = await supabaseRequest(env, 'rpc/usta_allergen_read_v1', access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) });
  if (!res.ok) throw new Error('allergen_read_unavailable');
  return await res.json();
}

// POST /api/agent/sortiment/chat {tenantId, question, history?, pinned?, costBasis?, source}: one question to Usta in
// Sortiment (a question or, S2, a whole menu as text: up to 8,000 characters). pinned: the menu an earlier draft of the
// chat came from, once it has left the history (the admin's sortimentPinned): its table keeps supplying rows to
// follow-ups. costBasis: 'gross' or 'net', whether the EKs the person names are gross or net as an earlier answer of the
// chat knew it (the answer's costBasis, kept by the admin; packages/agents/src/costBasis.ts).
// Besides the fields below the answer carries costBasis (when known) and costBasisAsked (Usta asked gross or net; with
// the one-click replies, and menuText: the menu it asked about, for the admin to send along as pinned).
// Answer: {answer, proposals: [{id, kind, payload, before, status, batchId, expiresAt, categoryName?, offeredAt?,
// calculation?, moveTargets?, emptiedByBatch?, optional?}], dropped: [{item, reason, field?, products?}] (left out by the allow-list here or by record_agent_proposals_v1, shown to the
// person), questions: [string] (open questions of a draft), draft: true when the answer is a draft of a menu (the admin
// shows it as a table with "Annehmen" per category), open: [{name, category, reason, currentCents?, taxNote?}] (products
// of the draft whose price is open, "Preis offen": shown in the draft, not stored, asked for in questions), coverage:
// {rows, taken, missing: [{name, open}]} (a draft from a table: its rows against the draft; the answer then begins with
// "N von M Zeilen übernommen – fehlend: …" when a row is missing)}. categoryName:
// the name of an existing category a proposal names by id (for a category kind: its current name); moveTargets: for
// category.delete, the other categories its products can move to; offeredAt: the names of the products an option group
// is offered at; optional: the price from the EK formula for an existing product of a draft, in a batch of its own and
// left out of "Alle annehmen" (accepted one by one); calculation: the line of a price from
// the formula ("EK brutto 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €"); costGrossCents: the gross EK the
// person wrote when the proposal's costCents is its net (the card shows "EK brutto / netto").
async function sortimentAgentChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof sortimentAgentGate>>;
  try {
    gate = await sortimentAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ error: SORTIMENT_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const guided = credentialReply(access, chatTexts(access.body), { proposals: [], dropped: [], questions: [] }) ?? guideReply(access, { proposals: [], dropped: [], questions: [] });
  if (guided) return guided;
  return ustaAnswer(access, 'sortiment', async onPreview => {
    const started = Date.now();
    const usage = sortimentUsage(env, access.tenantId, 'agent.sortiment');
    const result = await answerSortimentQuestion({
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      pinned: access.body.pinned,
      costBasis: access.body.costBasis,
      read: () => readSortiment(env, access),
      readPriceBasis: () => readPriceBasis(env, access),
      readAllergens: () => readAllergenInfo(env, access),
      model: createAgentModel(config.config, { timeoutMs: SORTIMENT_TIMEOUT_MS, onProviderError: logProviderError(access.tenantId, 'sortiment', config.config.provider) }),
      usage,
      ...(onPreview ? { onPreview } : {}),
    });
    return sortimentAgentAnswer(env, access, result, SORTIMENT_AGENT_FAILURES, { area: 'sortiment', question: access.body.question, history: access.body.history, calls: usage.calls },
      { area: 'chat', started });
  });
}

// ---------------------------------------------------------------------------------------------
// Usta in Belege (docs/USTA_BELEGE.md, Stufe 1 "Belege im Chat"): a photo or PDF attached in Usta's chat becomes a Beleg
// exactly as an upload in Belege (registerDocumentUpload: the same checks, the private bucket, register_accounting_
// document_v1, the receipt AI behind DOCUMENT_AI_PROVIDER), with source ai. What was read is shown on a card in the
// admin; "Bestätigen" (approve_accounting_document_v1) and "Korrigieren" (update_accounting_document_v1) run there under
// the person's own login with source ai; nothing is sent to Lexware from here. Questions about receipts are answered from
// sums (packages/agents/src/belege.ts; usta_receipt_totals_v1 / usta_receipt_latest_v1 under the caller's JWT, which
// check the gate again). Gates: owner or admin, Usta on for the restaurant, the area 'documents' on and the role
// released (usta_belege_access_v1 under the caller's JWT); the area is off for every restaurant until the operator
// switches it (set_usta_area_v1). Questions also need the platform's model (AGENT_AI_PROVIDER); filing a receipt does
// not. Recorded as feature agent.belege. Log lines carry codes only; never a file, a name or an amount.
// ---------------------------------------------------------------------------------------------
const BELEGE_AGENT_FAILURES: Record<BelegeFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, 'Usta ist für Belege in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in Belege nur für Inhaber und Admin freigegeben.'],
};

async function belegeAgentGate(env: Env, access: TenantAccess): Promise<'open' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, 'usta_belege_access_v1', { p_tenant_id: access.tenantId }) as { enabled?: unknown; released?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  return gate.released === true ? 'open' : 'role_not_released';
}

// POST /api/agent/belege/status {tenantId}: whether Usta takes receipts in the chat for the caller (owner and admin only):
// {active, questions (the platform's model is on: Usta answers questions about receipts and briefs letters), reading
// (DOCUMENT_AI_PROVIDER is on: a receipt is read; else it is only filed), sending (the Lexware receipt address is set:
// the card offers "Freigeben und an Lexware senden")} or {active: false, reason}.
async function belegeAgentStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof belegeAgentGate>>;
  try {
    gate = await belegeAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ active: false, reason: gate });
  // Whether a receipt can go to Lexware from the card: the receipt address of Lexware is set (else only "Freigeben").
  let sending = false;
  try {
    const settings = await userRpc(env, access.token, 'get_accounting_document_settings_v1', { p_tenant_id: access.tenantId }) as { receiptEmail?: unknown } | null;
    sending = typeof settings?.receiptEmail === 'string' && settings.receiptEmail.trim() !== '';
  } catch {
    sending = false;
  }
  return json({ active: true, questions: !('refused' in agentAiConfig(env)), reading: documentPlatform(env).aiConfigured, sending });
}

// The receipt as the chat's card shows it: what the reading found (or not yet), never the file's path or a link.
function belegeCard(document: Record<string, unknown>, reading: boolean) {
  const pick = (k: string) => document[k] ?? null;
  return { id: pick('id'), fileName: pick('fileName'), status: pick('status'), documentType: pick('documentType'), extractionStatus: pick('extractionStatus'),
    supplierName: pick('supplierName'), documentDate: pick('documentDate'), totalCents: pick('totalCents'), vatCents: pick('vatCents'),
    currency: pick('currency'), category: pick('category'), sensitive: pick('sensitive'), hints: Array.isArray(document.hints) ? document.hints : [], reading };
}

// POST /api/agent/belege/upload (multipart/form-data: tenantId, file): a photo, PDF or e-invoice from Usta's chat as a
// Beleg of open kind, as the upload in Belege files it (registerDocumentUpload; source ai; the same 10 MB and types). An
// Outlook mail is refused (Belege takes it). Answers 201 {receipt: the card's fields, reading: whether the receipt AI is
// on (when off: "Auslesen ist aus", the receipt is filed all the same)}.
async function belegeUpload(req: Request, env: Env, ctx: WorkerContext) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (Number(req.headers.get('content-length') ?? '0') > DOCUMENT_UPLOAD_MAX_BYTES) {
    return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  }
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return json({ error: 'Bitte die Datei als multipart/form-data senden (Feld „file“).', code: 'invalid_input' }, 400, 'invalid_input');
  }
  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: 'Die Datei konnte nicht gelesen werden.', code: 'invalid_input' }, 400, 'invalid_input'); }
  const field = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : undefined; };
  // Always source ai: the receipt came through Usta (Belege shows it so).
  const access = await authorizeTenantBody(req, env, MANAGERS, token, { tenantId: field('tenantId'), source: 'ai' });
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof belegeAgentGate>>;
  try {
    gate = await belegeAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ error: BELEGE_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  if (missingServiceConfig(env)) return json({ error: DOCUMENTS_NOT_CONFIGURED }, 503, 'config_missing');
  const file = form.get('file');
  if (!file || typeof file === 'string') return json({ error: 'Bitte eine Datei auswählen.', code: 'invalid_input' }, 400, 'invalid_input');
  if (file.size > MAX_DOCUMENT_BYTES) return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isCompoundFile(bytes)) {
    return json({ error: 'Eine Outlook-Mail bitte unter Belege hochladen; im Chat gehen Foto, PDF und E-Rechnung.', code: 'mail_in_belege' }, 415, 'invalid_input', 'mail_in_belege');
  }
  const registered = await registerDocumentUpload(env, ctx, access, file.name, bytes, 'receipt_unspecified', false);
  if (registered instanceof Response) return registered;
  const reading = documentPlatform(env).aiConfigured;
  logEvent('info', 'usta_belege_upload', { tenantId: access.tenantId, extraction: String(registered.extractionStatus ?? 'none'), reading });
  return json({ receipt: belegeCard(registered, reading), reading }, 201);
}

async function belegeRead(env: Env, access: TenantAccess, fn: string, args: Record<string, unknown>): Promise<unknown> {
  let res: Response;
  try {
    res = await supabaseRequest(env, `rpc/${fn}`, access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, ...args }) });
  } catch {
    throw new BelegeReadError('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw new BelegeReadError(hint === 'agent_off' || hint === 'role_not_released' ? hint
      : typeof hint === 'string' && hint.startsWith('invalid_') ? 'invalid_input' : 'read_unavailable');
  }
  return res.json();
}

// POST /api/agent/belege/chat {tenantId, question, history?, stream?, source}: one question about receipts. Answer:
// {answer, guide?, guideOffer?}; nothing is changed.
async function belegeAgentChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof belegeAgentGate>>;
  try {
    gate = await belegeAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ error: BELEGE_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const guided = credentialReply(access, chatTexts(access.body), {}) ?? guideReply(access, {});
  if (guided) return guided;
  return ustaAnswer(access, 'documents', async onPreview => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    const tenantId = access.tenantId;
    const result = await answerBelegeQuestion({
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      readTotals: q => belegeRead(env, access, 'usta_receipt_totals_v1', { p_from: q.from, p_to: q.to, p_group_by: q.groupBy, p_supplier: q.supplier, p_category: q.category }),
      readLatest: q => belegeRead(env, access, 'usta_receipt_latest_v1', { p_limit: q.limit, p_supplier: q.supplier }),
      model: createAgentModel(config.config, { onProviderError: logProviderError(tenantId, 'documents', config.config.provider) }),
      usage: { allow: firstBudgetCheckAhead(env, tenantId), record: usage => meter.record({ tenantId, feature: 'agent.belege', ...usage }) },
      ...(onPreview ? { onPreview } : {}),
    });
    if (result.ok) return json({ answer: result.answer, ...guideOffer(access) });
    const [status, message] = BELEGE_AGENT_FAILURES[result.code];
    const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
      status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
    if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
    return response;
  });
}

// ---------------------------------------------------------------------------------------------
// Usta in Öffnungszeiten und Statistiken (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md, Stufe 2). Öffnungszeiten: questions
// about the weekly hours, the closed days and whether the shop takes orders, and for owner and admin (access 'propose')
// drafts of a change as cards (packages/agents/src/hours.ts); the Worker never writes them: "Bestätigen" on the card runs
// set_opening_hours_v1 / add_closed_day_v1 / set_order_acceptance_v1 in the admin under the person's own login with
// source ai, and those check the area again. Statistiken: read-only sums of orders, revenue, average order value, top
// products and busy hours, counted as the Statistiken page counts revenue (packages/agents/src/stats.ts). Reads run under the
// caller's JWT (usta_hours_read_v1, usta_hours_status_v1, usta_stats_*_v1), which check Usta's switch, the area's switch
// and the role again. Gates: Usta on, the area on and the role released (usta_hours_access_v1, usta_stats_access_v1);
// both areas are off for every restaurant until the operator switches them (set_usta_area_v1). The Vorführ-Modus masks
// placeholders in the answer (customerDataMasked). Recorded as features agent.hours and agent.stats. Log lines carry
// codes only; never a time, an amount or a product.
// ---------------------------------------------------------------------------------------------
const HOURS_AGENT_FAILURES: Record<HoursFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, 'Usta ist für Öffnungszeiten in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in Öffnungszeiten für deine Rolle nicht freigegeben.'],
};
const STATS_AGENT_FAILURES: Record<StatsFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, 'Usta ist für Statistiken in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in Statistiken nur für Inhaber und Admin freigegeben.'],
};

// The caller's access in an area of stage 2 (usta_hours_access_v1 / usta_stats_access_v1): propose or read, else why not.
async function ustaAreaGate(env: Env, access: TenantAccess, fn: 'usta_hours_access_v1' | 'usta_stats_access_v1'): Promise<'propose' | 'read' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, fn, { p_tenant_id: access.tenantId }) as { enabled?: unknown; released?: unknown; access?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  if (gate.released !== true) return 'role_not_released';
  return gate.access === 'propose' ? 'propose' : 'read';
}

// One read of Usta in Öffnungszeiten or Statistiken under the caller's JWT; the database's hint becomes the read error.
async function ustaAreaRead<E extends Error>(env: Env, access: TenantAccess, fn: string, args: Record<string, unknown>,
  fail: (code: HoursReadFailure & StatsReadFailure) => E): Promise<unknown> {
  let res: Response;
  try {
    res = await supabaseRequest(env, `rpc/${fn}`, access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, ...args }) });
  } catch {
    throw fail('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw fail(hint === 'agent_off' || hint === 'role_not_released' ? hint
      : typeof hint === 'string' && hint.startsWith('invalid_') ? 'invalid_input' : 'read_unavailable');
  }
  return res.json();
}

function ustaFailure(failures: Record<string, [number, string]>, result: { code: string; retryAfterSeconds?: number }): Response {
  const [status, message] = failures[result.code];
  const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
    status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
  if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
  return response;
}

// POST /api/agent/hours/status {tenantId}: whether Usta answers about the opening hours for the caller and whether it
// drafts changes: {active, access: 'propose' | 'read', questions} or {active: false, reason}.
async function hoursAgentStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, ROLES);
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof ustaAreaGate>>;
  try {
    gate = await ustaAreaGate(env, access, 'usta_hours_access_v1');
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ active: false, reason: gate });
  return json({ active: true, access: gate, questions: !('refused' in agentAiConfig(env)) });
}

// POST /api/agent/hours/chat {tenantId, question, history?, stream?, source}: one question about the opening hours.
// Answer: {answer, proposals: [{kind: 'hours.regular' | 'hours.closing_day' | 'hours.pause', …}] (cards; only for
// access propose), guide?, guideOffer?}; nothing is changed here.
async function hoursAgentChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, ROLES);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof ustaAreaGate>>;
  try {
    gate = await ustaAreaGate(env, access, 'usta_hours_access_v1');
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ error: HOURS_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const area = gate;
  const guided = credentialReply(access, chatTexts(access.body), {}) ?? guideReply(access, {});
  if (guided) return guided;
  return ustaAnswer(access, 'hours', async onPreview => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    const tenantId = access.tenantId;
    const hoursError = (code: HoursReadFailure) => new HoursReadError(code);
    const result = await answerHoursQuestion({
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      access: area,
      readHours: () => ustaAreaRead(env, access, 'usta_hours_read_v1', {}, hoursError),
      readStatus: at => ustaAreaRead(env, access, 'usta_hours_status_v1', { p_at: at }, hoursError),
      model: createAgentModel(config.config, { onProviderError: logProviderError(tenantId, 'hours', config.config.provider) }),
      usage: { allow: firstBudgetCheckAhead(env, tenantId), record: usage => meter.record({ tenantId, feature: 'agent.hours', ...usage }) },
      maskCustomerData: await customerDataMasked(env, access),
      ...(onPreview ? { onPreview } : {}),
    });
    if (!result.ok) return ustaFailure(HOURS_AGENT_FAILURES, result);
    if (result.proposals.length) logEvent('info', 'usta_hours_proposals', { tenantId, kinds: result.proposals.map(p => p.kind) });
    return json({ answer: result.answer, proposals: area === 'propose' ? result.proposals : [], ...guideOffer(access) });
  });
}

// POST /api/agent/stats/status {tenantId}: whether Usta answers about the statistics for the caller (owner and admin):
// {active, questions} or {active: false, reason}.
async function statsAgentStatus(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof ustaAreaGate>>;
  try {
    gate = await ustaAreaGate(env, access, 'usta_stats_access_v1');
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ active: false, reason: gate });
  return json({ active: true, questions: !('refused' in agentAiConfig(env)) });
}

// POST /api/agent/stats/chat {tenantId, question, history?, stream?, source}: one question about the statistics. Answer:
// {answer, guide?, guideOffer?}; read only.
async function statsAgentChat(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof ustaAreaGate>>;
  try {
    gate = await ustaAreaGate(env, access, 'usta_stats_access_v1');
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ error: STATS_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const guided = credentialReply(access, chatTexts(access.body), {}) ?? guideReply(access, {});
  if (guided) return guided;
  return ustaAnswer(access, 'stats', async onPreview => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    const tenantId = access.tenantId;
    const statsError = (code: StatsReadFailure) => new StatsReadError(code);
    const result = await answerStatsQuestion({
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      readRevenue: q => ustaAreaRead(env, access, 'usta_stats_revenue_v1', { p_from: q.from, p_to: q.to, p_group_by: q.groupBy }, statsError),
      readTopProducts: q => ustaAreaRead(env, access, 'usta_stats_top_products_v1', { p_from: q.from, p_to: q.to, p_limit: q.limit }, statsError),
      readPeakHours: q => ustaAreaRead(env, access, 'usta_stats_peak_hours_v1', { p_from: q.from, p_to: q.to }, statsError),
      model: createAgentModel(config.config, { onProviderError: logProviderError(tenantId, 'stats', config.config.provider) }),
      usage: { allow: firstBudgetCheckAhead(env, tenantId), record: usage => meter.record({ tenantId, feature: 'agent.stats', ...usage }) },
      maskCustomerData: await customerDataMasked(env, access),
      ...(onPreview ? { onPreview } : {}),
    });
    if (!result.ok) return ustaFailure(STATS_AGENT_FAILURES, result);
    return json({ answer: result.answer, ...guideOffer(access) });
  });
}

// ---------------------------------------------------------------------------------------------
// Usta in Angebote/Rabatte, Treueprogramm and Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, Stufe 4): questions
// answered from the area's one read under the caller's JWT (usta_promotions_read_v1 / usta_loyalty_read_v1 /
// usta_delivery_read_v1: aggregates and settings only, no customer, no order), and for owner and admin changes drafted
// as cards (packages/agents/src/promotions.ts, loyalty.ts, delivery.ts). Nothing is changed here: the admin's
// "Bestätigen" runs the card's usta_* wrapper under the person's own login (migration 202612030201), which checks the
// area, the role and the shown "Vorher" again and then calls the existing RPC with source ai. Gates: owner or admin, Usta
// on for the restaurant, the area on (set_usta_area_v1; off for every restaurant) and the role released
// (usta_*_access_v1). Recorded as agent.promotions / agent.loyalty / agent.delivery. Log lines carry codes and counts only.
// ---------------------------------------------------------------------------------------------
type ChangeAgentArea = 'promotions' | 'loyalty' | 'delivery';
const CHANGE_AGENTS: Record<ChangeAgentArea, { gate: string; read: string; feature: 'agent.promotions' | 'agent.loyalty' | 'agent.delivery'; label: string;
  answer: typeof answerPromotionsQuestion }> = {
  promotions: { gate: 'usta_promotions_access_v1', read: 'usta_promotions_read_v1', feature: 'agent.promotions', label: 'Angebote', answer: answerPromotionsQuestion },
  loyalty: { gate: 'usta_loyalty_access_v1', read: 'usta_loyalty_read_v1', feature: 'agent.loyalty', label: 'das Treueprogramm', answer: answerLoyaltyQuestion },
  delivery: { gate: 'usta_delivery_access_v1', read: 'usta_delivery_read_v1', feature: 'agent.delivery', label: 'das Liefergebiet', answer: answerDeliveryQuestion },
};
const changeAgentFailures = (area: ChangeAgentArea): Record<ChangeFailureCode, [number, string]> => ({
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, `Usta ist für ${CHANGE_AGENTS[area].label} in diesem Betrieb nicht eingeschaltet.`],
  role_not_released: [403, `Usta ist für ${CHANGE_AGENTS[area].label} nur für Inhaber und Admin freigegeben.`],
});

// The caller's access in the area: propose (owner, admin) or read, else why not.
async function changeAgentGate(env: Env, access: TenantAccess, area: ChangeAgentArea): Promise<'propose' | 'read' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, CHANGE_AGENTS[area].gate, { p_tenant_id: access.tenantId }) as
    { enabled?: unknown; released?: unknown; access?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  if (gate.released !== true) return 'role_not_released';
  return gate.access === 'propose' ? 'propose' : 'read';
}

async function changeAgentRead(env: Env, access: TenantAccess, area: ChangeAgentArea): Promise<unknown> {
  let res: Response;
  try {
    res = await supabaseRequest(env, `rpc/${CHANGE_AGENTS[area].read}`, access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId }) });
  } catch {
    throw new ChangeReadError('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw new ChangeReadError(hint === 'agent_off' || hint === 'role_not_released' ? hint : 'read_unavailable');
  }
  return res.json();
}

// POST /api/agent/{promotions,loyalty,delivery}/status {tenantId}: whether Usta answers in the area for the caller (owner
// and admin) and drafts changes: {active, access: 'propose' | 'read', questions} or {active: false, reason}.
async function changeAgentStatus(req: Request, env: Env, area: ChangeAgentArea) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof changeAgentGate>>;
  try {
    gate = await changeAgentGate(env, access, area);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ active: false, reason: gate });
  return json({ active: true, access: gate, questions: !('refused' in agentAiConfig(env)) });
}

// POST /api/agent/{promotions,loyalty,delivery}/chat {tenantId, question, history?, stream?, source}: one question.
// Answer: {answer, proposals: [cards; only for access propose], guide?, guideOffer?}; nothing is changed here.
async function changeAgentChat(req: Request, env: Env, area: ChangeAgentArea) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  const failures = changeAgentFailures(area);
  let gate: Awaited<ReturnType<typeof changeAgentGate>>;
  try {
    gate = await changeAgentGate(env, access, area);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ error: failures[gate][1], code: gate }, 403, 'forbidden', gate);
  // Payment providers and legal texts only through the guided flows; credentials never to the model.
  const guided = credentialReply(access, chatTexts(access.body), {}) ?? guideReply(access, {});
  if (guided) return guided;
  return ustaAnswer(access, area, async onPreview => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    const tenantId = access.tenantId;
    const result = await CHANGE_AGENTS[area].answer({
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      access: gate === 'propose' ? 'propose' : 'read',
      read: () => changeAgentRead(env, access, area),
      maskCustomerData: await customerDataMasked(env, access),
      model: createAgentModel(config.config, { onProviderError: logProviderError(tenantId, area, config.config.provider) }),
      usage: { allow: firstBudgetCheckAhead(env, tenantId), record: (usage: AgentUsage) => meter.record({ tenantId, feature: CHANGE_AGENTS[area].feature, ...usage }) },
      ...(onPreview ? { onPreview } : {}),
    });
    if (!result.ok) {
      const [status, message] = failures[result.code];
      const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
        status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
      if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
      return response;
    }
    if (result.proposals.length) logEvent('info', `usta_${area}_proposals`, { tenantId, proposals: result.proposals.length });
    return json({ answer: result.answer, proposals: gate === 'propose' ? result.proposals : [], ...guideOffer(access) });
  });
}

// Usta's answer in the orders and in Sortiment, at once (JSON, as before) or streamed when the admin asks for it
// (body stream: true): then the response is NDJSON, one event per line: {type: 'delta', text} (the answer's text as it
// arrives, checked and restored, answerStream.ts), {type: 'reset'} (withdraw the text shown so far: the model reads
// first or drafts another part) and, last, {type: 'done' | 'error', status, data} with exactly the JSON and status the
// answer has without streaming. Gates, guided replies and every refusal before the model answer as JSON as before.
// One log line per answer (usta_answer_time): area, status, ms to the first text the person saw (firstMs) and to the end.
async function ustaAnswer(access: TenantAccess, area: 'orders' | 'sortiment' | 'documents' | 'hours' | 'stats' | 'staff' | 'haccp' | ChangeAgentArea, answer: (onPreview?: AnswerPreviewSink) => Promise<Response>): Promise<Response> {
  const started = Date.now();
  let firstMs: number | undefined;
  const timeLine = (response: Response) => logEvent(response.status >= 500 ? 'error' : response.status >= 400 ? 'warn' : 'info', 'usta_answer_time', {
    tenantId: access.tenantId, area, status: response.status, firstMs, ms: Date.now() - started, stream: access.body.stream === true,
    ...responseErrors.get(response) });
  if (access.body.stream !== true) {
    const response = await answer();
    timeLine(response);
    return response;
  }
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  let open = true;
  const write = (event: Record<string, unknown>) => {
    if (!open) return Promise.resolve();
    return writer.write(encoder.encode(`${JSON.stringify(event)}\n`)).catch(() => { open = false; });
  };
  void (async () => {
    let response: Response;
    try {
      response = await answer(event => {
        if (event.type === 'delta' && firstMs === undefined) firstMs = Date.now() - started;
        void write(event);
      });
    } catch (error) {
      logEvent('error', 'usta_answer_failed', { tenantId: access.tenantId, area, errorName: error instanceof Error ? error.name : typeof error });
      response = json({ error: 'Vorübergehender Fehler. Bitte erneut versuchen.' }, 503, 'exception');
    }
    const data = await response.json().catch(() => null);
    await write({ type: response.ok ? 'done' : 'error', status: response.status, data,
      ...(response.headers.get('retry-after') ? { retryAfter: response.headers.get('retry-after') } : {}) });
    timeLine(response);
    if (open) await writer.close().catch(() => undefined);
  })();
  return new Response(readable, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}

// ---------------------------------------------------------------------------------------------
// Usta in Arbeitszeiten and HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md, Stufe 3): questions about who works, hours and
// missing clock-outs (packages/agents/src/staffTime.ts; usta_staff_time_v1 under the caller's JWT, shaped here as the
// monthly list does, staffAgentData.ts) and about the cold stores, values out of limit and open alarms
// (packages/agents/src/haccp.ts; usta_haccp_overview_v1 / usta_haccp_readings_v1). A change comes back as a card
// (proposals); "Bestätigen" in the admin runs correct_staff_time_v1 or close_haccp_sensor_alarm_v1 under the person's
// own login with source ai, which check the area's 'propose' again. Gates: owner or admin, Usta on, the area on and the
// role released (usta_staff_access_v1 / usta_haccp_access_v1); both areas are off for every restaurant until the
// operator switches them. Employees' names reach the model only as placeholders; in the Vorführ-Modus the answer and the
// cards show them masked. Recorded as features agent.staff and agent.haccp. Log lines carry codes and counts only.
// ---------------------------------------------------------------------------------------------
const STAFF_AGENT_FAILURES: Record<StaffFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, 'Usta ist für Arbeitszeiten in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in Arbeitszeiten nur für Inhaber und Admin freigegeben.'],
  read_unavailable: [503, 'Die Arbeitszeiten konnten gerade nicht gelesen werden. Bitte versuche es gleich noch einmal.'],
};
const HACCP_AGENT_FAILURES: Record<HaccpFailureCode, [number, string]> = {
  ...KITCHEN_AGENT_FAILURES,
  agent_off: [403, 'Usta ist für HACCP in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in HACCP nur für Inhaber und Admin freigegeben.'],
  read_unavailable: [503, 'Die Temperaturen konnten gerade nicht gelesen werden. Bitte versuche es gleich noch einmal.'],
};

type StaffHaccpArea = 'staff' | 'haccp';
// The caller's access in Arbeitszeiten or HACCP: propose or read, else why not.
async function staffHaccpGate(env: Env, access: TenantAccess, area: StaffHaccpArea): Promise<'propose' | 'read' | 'agent_off' | 'role_not_released'> {
  const gate = await userRpc(env, access.token, area === 'staff' ? 'usta_staff_access_v1' : 'usta_haccp_access_v1', { p_tenant_id: access.tenantId }) as
    { enabled?: unknown; released?: unknown; access?: unknown } | null;
  if (gate?.enabled !== true) return 'agent_off';
  if (gate.released !== true) return 'role_not_released';
  return gate.access === 'propose' ? 'propose' : 'read';
}

// One read under the caller's JWT; the database's hint becomes the read error of the area.
async function staffHaccpRead<E extends Error>(env: Env, access: TenantAccess, fn: string, args: Record<string, unknown>,
  fail: (code: StaffReadFailure & HaccpReadFailure) => E): Promise<unknown> {
  let res: Response;
  try {
    res = await supabaseRequest(env, `rpc/${fn}`, access.token, { method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, ...args }) });
  } catch {
    throw fail('read_unavailable');
  }
  if (!res.ok) {
    let hint: unknown;
    try { hint = JSON.parse(await res.text()).hint; } catch { hint = undefined; }
    throw fail(hint === 'agent_off' || hint === 'role_not_released' ? hint
      : typeof hint === 'string' && (hint.startsWith('invalid_') || hint.startsWith('unknown_')) ? 'invalid_input' : 'read_unavailable');
  }
  return res.json();
}

function staffHaccpFailure(failures: Record<string, [number, string]>, result: { code: string; retryAfterSeconds?: number }): Response {
  const [status, message] = failures[result.code];
  const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
    status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
  if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
  return response;
}

// POST /api/agent/staff/status and /api/agent/haccp/status {tenantId}: whether Usta answers in the area for the caller
// (owner and admin) and drafts changes: {active, access: 'propose' | 'read', questions} or {active: false, reason}.
async function staffHaccpAgentStatus(req: Request, env: Env, area: StaffHaccpArea) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  let gate: Awaited<ReturnType<typeof staffHaccpGate>>;
  try {
    gate = await staffHaccpGate(env, access, area);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ active: false, reason: gate });
  return json({ active: true, access: gate, questions: !('refused' in agentAiConfig(env)) });
}

// POST /api/agent/staff/chat and /api/agent/haccp/chat {tenantId, question, history?, stream?, source}: one question.
// Answer: {answer, proposals: [cards; only for access propose], guide?, guideOffer?}; nothing is changed here.
async function staffHaccpAgentChat(req: Request, env: Env, area: StaffHaccpArea) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  const failures = area === 'staff' ? STAFF_AGENT_FAILURES : HACCP_AGENT_FAILURES;
  let gate: Awaited<ReturnType<typeof staffHaccpGate>>;
  try {
    gate = await staffHaccpGate(env, access, area);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate === 'agent_off' || gate === 'role_not_released') return json({ error: failures[gate][1], code: gate }, 403, 'forbidden', gate);
  const canPropose = gate === 'propose';
  const guided = credentialReply(access, chatTexts(access.body), {}) ?? guideReply(access, {});
  if (guided) return guided;
  return ustaAnswer(access, area, async onPreview => {
    const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
    const tenantId = access.tenantId;
    const common = {
      question: typeof access.body.question === 'string' ? access.body.question : '',
      history: access.body.history,
      canPropose,
      maskNames: await customerDataMasked(env, access),
      model: createAgentModel(config.config, { onProviderError: logProviderError(tenantId, area, config.config.provider) }),
      usage: { allow: firstBudgetCheckAhead(env, tenantId), record: (usage: AgentUsage) => meter.record({ tenantId, feature: area === 'staff' ? 'agent.staff' : 'agent.haccp', ...usage }) },
      ...(onPreview ? { onPreview } : {}),
    };
    const result = area === 'staff'
      ? await answerStaffQuestion({ ...common,
        readTime: async period => staffViewOf(await staffHaccpRead(env, access, 'usta_staff_time_v1', { p_from: period.from, p_to: period.to }, code => new StaffReadError(code)),
          period, new Date()) })
      : await answerHaccpQuestion({ ...common,
        readOverview: async () => await staffHaccpRead(env, access, 'usta_haccp_overview_v1', {}, code => new HaccpReadError(code)) as HaccpOverview,
        readReadings: async q => await staffHaccpRead(env, access, 'usta_haccp_readings_v1', { p_from: q.from, p_to: q.to, p_device_id: q.deviceId },
          code => new HaccpReadError(code)) as HaccpReadings });
    if (!result.ok) return staffHaccpFailure(failures, result);
    if (result.proposals.length) logEvent('info', `usta_${area}_proposals`, { tenantId, proposals: result.proposals.length });
    return json({ answer: result.answer, proposals: canPropose ? result.proposals : [], ...guideOffer(access) });
  });
}

// The budget check before the first model call of a question, asked once the gates are open and next to the reads (it
// needs nothing of them): the agent code awaits it right before the call, as before; every later call asks again.
function firstBudgetCheckAhead(env: Env, tenantId: string): () => Promise<boolean | 'daily_budget_exhausted'> {
  const check = async (): Promise<boolean | 'daily_budget_exhausted'> => {
    const decision = await serviceRpcJson<{ allowed?: unknown; reason?: unknown } | null>(env, 'kitchen_agent_budget_allows_v1', { p_tenant_id: tenantId });
    if (decision?.allowed === true) return true;
    return decision?.reason === 'daily_budget_exhausted' ? 'daily_budget_exhausted' : false;
  };
  let first: Promise<boolean | 'daily_budget_exhausted'> | null = check();
  // Not awaited when the question ends before a model call (a failed read): no unhandled rejection.
  first.catch(() => undefined);
  return () => {
    const ahead = first;
    first = null;
    return ahead ?? check();
  };
}

// A request of Usta that failed at the provider for a platform reason (refused, key or credit, unavailable; the person
// sees USTA_TECHNICAL_ERROR): one warn line with our code and the provider's HTTP status, error type and request id
// (anthropic.ts providerDetail, vertex.ts errorDetail), never the message, the request, the key or the token. Without it, the refusal of 04.11.2026 (strict schemas
// at the provider's limit) showed only the code.
const logProviderError = (tenantId: string, area: 'orders' | 'sortiment' | 'import' | 'word' | 'documents' | 'hours' | 'stats' | 'staff' | 'haccp' | ChangeAgentArea | 'mail', provider: AgentAiConfig['provider']) => (failure: ProviderFailure) =>
  logEvent('warn', 'agent_provider_error', { tenantId, area, provider, outcome: failure.code, providerStatus: failure.status, providerType: failure.type,
    providerRequestId: failure.requestId });

// The AI budget of Usta in Sortiment, the same as in the orders (kitchen_agent_budget_allows_v1: the month's AI budget
// and Usta's daily budget, asked before the model call, fail closed), the billed tokens (cache writes and reads
// included) recorded per area: agent.sortiment (questions, a menu as text) or agent.import (a photo, PDF or Word file).
function sortimentUsage(env: Env, tenantId: string, feature: 'agent.sortiment' | 'agent.import') {
  const meter = aiRpcMeter((name, args) => serviceRpcJson(env, name, args));
  const calls: AgentUsage[] = [];
  return {
    calls,
    allow: firstBudgetCheckAhead(env, tenantId),
    record: (usage: AgentUsage) => { calls.push(usage); return meter.record({ tenantId, feature, ...usage }); },
  };
}

// One line per answer of Usta in Sortiment (event usta_sortiment_answer; live watch of 03.11.2026, C6): what came of it
// in counts only, never a name, price or text. area: chat, import (photo/PDF) or word; draft; proposals (checked),
// stored (in the database); open ("Preis offen"); dropped and reasons (the most frequent, "not_in_text:3/claim:1");
// products (new and changed products), described (with a description), descDropped (descriptions left out); refused: what
// record_agent_proposals_v1 refused (its hint, whether the proposal carried a description), counted in dropped, reasons
// and descDropped;
// claimRemoved (descriptions kept without their claim word); tableRows/tableTaken (a table's coverage); parts,
// outputTokens and truncated (the model calls); pinned / earlierTable (the menu of an earlier message went along / its
// table supplied rows); outcome (ok or the refusal's code); ms.
type SortimentLog = { area: 'chat' | 'import' | 'word'; started: number };
function logSortimentAnswer(tenantId: string, log: SortimentLog, result: Extract<SortimentResult, { ok: true }> | { ok: false; code: string }, stored = 0,
  refused: Array<{ reason: string; description: boolean }> = []) {
  if (!result.ok) {
    logEvent('info', 'usta_sortiment_answer', { tenantId, area: log.area, outcome: result.code, ms: Date.now() - log.started });
    return;
  }
  const byReason = new Map<string, number>();
  for (const d of [...result.dropped, ...refused]) byReason.set(String(d.reason), (byReason.get(String(d.reason)) ?? 0) + 1);
  let reasons = '';
  for (const [reason, n] of [...byReason].sort((a, b) => b[1] - a[1])) {
    const next = `${reasons ? `${reasons}/` : ''}${reason}:${n}`;
    if (next.length > 80) break;
    reasons = next;
  }
  const products = result.proposals.filter(p => p.kind === 'product.create' || p.kind === 'product.update');
  const described = products.filter(p => p.kind === 'product.create' ? !!p.payload.description : p.kind === 'product.update' && !!p.payload.changes.description).length;
  const s = result.stats;
  logEvent('info', 'usta_sortiment_answer', { tenantId, area: log.area, outcome: 'ok', draft: result.draft, proposals: result.proposals.length, stored,
    open: result.open.length, dropped: result.dropped.length + refused.length, ...(reasons ? { reasons } : {}), products: products.length, described,
    descDropped: result.dropped.filter(d => d.field === 'description' && d.reason !== 'claim_removed').length + refused.filter(d => d.description).length,
    claimRemoved: result.dropped.filter(d => d.reason === 'claim_removed').length,
    ...(result.coverage ? { tableRows: result.coverage.rows, tableTaken: result.coverage.taken } : {}),
    ...(s ? { parts: s.parts, outputTokens: s.outputTokens, truncated: s.truncated, pinned: s.pinned, earlierTable: s.earlierTable } : {}),
    ms: Date.now() - log.started });
}

// Usta-Testküche, learning from operation (docs/USTA_TESTKUECHE.md, migration 202611031701): a failed answer (an error,
// the budget, proposals left out, table rows missing) is kept as a scrubbed eval candidate. The text goes through evalCandidate.ts (pseudonymisation plus a
// scrub of names, phones, e-mails, addresses, notes) before it leaves the Worker; the database keeps the business only
// as a hash, 30 days, and only when its switch is on. Best effort: a failed record never changes the answer (one RPC).
type CandidateInput = { area: CandidateArea; result: unknown; question: unknown; history?: unknown; calls: AgentUsage[]; file?: 'image' | 'pdf' | 'docx'; pages?: number };
async function recordEvalCandidate(env: Env, tenantId: string, input: CandidateInput) {
  try {
    const candidate = evalCandidateOf(input);
    if (!candidate) return;
    await serviceRpcJson(env, 'record_usta_eval_candidate_v1', {
      p_tenant_id: tenantId, p_area: candidate.area, p_outcome: candidate.outcome, p_model: candidate.model ?? '',
      p_input_tokens: candidate.inputTokens, p_output_tokens: candidate.outputTokens, p_cache_write_tokens: candidate.cacheWriteTokens,
      p_cache_read_tokens: candidate.cacheReadTokens, p_request_text: candidate.requestText, p_history: candidate.history, p_detail: candidate.detail,
    });
  } catch (error) {
    logEvent('warn', 'usta_eval_candidate_not_recorded', { tenantId, area: input.area, errorName: error instanceof Error ? error.name : 'unknown' });
  }
}

// The answer of Usta in Sortiment (a question, a menu as text or, S3, as a file): a refusal with its message, or the
// answer with its checked proposals stored as the person who asked. candidate: what a failed answer is kept with (eval
// candidate). log: the area and start for the log line. menuText: the text of a Word file as the model read it, handed
// back so the admin can keep it with the draft (pinned).
async function sortimentAgentAnswer<C extends string>(env: Env, access: TenantAccess,
  result: Extract<SortimentResult, { ok: true }> | { ok: false; code: C; retryAfterSeconds?: number }, failures: Record<C, [number, string]>,
  candidate: Omit<CandidateInput, 'result'>, log: SortimentLog, menuText?: string) {
  const tenantId = access.tenantId;
  if (!result.ok) {
    logSortimentAnswer(tenantId, log, result);
    await recordEvalCandidate(env, tenantId, { ...candidate, result });
    const [status, message] = failures[result.code];
    const response = json({ error: message, code: result.code === 'budget_check_failed' ? 'model_unavailable' : result.code, ...(result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : {}) },
      status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', result.code);
    if (result.retryAfterSeconds) response.headers.set('retry-after', String(result.retryAfterSeconds));
    return response;
  }
  // The menu goes back with a draft or with the question whether its EKs are gross or net (the admin keeps it).
  const menu = menuText ?? result.menuText;
  const replies = [...(result.allergens?.confirmDefault || result.allergens?.legendQuestion ? [DEFAULT_LEGEND_REPLY] : []), ...(result.costBasisAsked ? COST_BASIS_REPLIES : [])];
  const extra = { questions: result.questions, ...(result.draft ? { draft: true } : {}), ...(result.open?.length ? { open: result.open } : {}),
    ...(result.coverage ? { coverage: result.coverage } : {}), ...(menu && (result.draft || result.costBasisAsked) ? { menuText: menu } : {}), ...guideOffer(access),
    ...(result.costBasis ? { costBasis: result.costBasis } : {}), ...(result.costBasisAsked ? { costBasisAsked: true } : {}),
    ...(replies.length ? { replies } : {}) };
  // An allergen list: "N von M Produkten übernommen – fehlend: …" under the answer (allergenList.ts), with the lines the
  // database refused.
  const withSummary = (answer: string) => {
    const summary = result.allergens ? allergenSummary(result.allergens) : '';
    return summary ? `${answer}\n\n${summary}` : answer;
  };
  if (!result.proposals.length) {
    logSortimentAnswer(tenantId, log, result);
    await recordEvalCandidate(env, tenantId, { ...candidate, result });
    return json({ answer: withSummary(result.answer), proposals: [], dropped: result.dropped, ...extra });
  }
  // Stored as the person who asked (service role; the database checks their release and every proposal again). An
  // optional price of a draft (menuDraft.ts) goes in a batch of its own: it changes a product the main batch changes too,
  // and "Alle annehmen" leaves it out.
  const record = (list: SortimentProposal[]) => serviceRpcJson<{ batchId?: unknown; proposals?: unknown; dropped?: unknown } | null>(env, 'record_agent_proposals_v1',
    { p_tenant_id: tenantId, p_requested_by: access.userId, p_area: 'sortiment', p_proposals: list.map(withoutCalculation) });
  const batches = [result.proposals.filter(p => !p.optional), result.proposals.filter(p => p.optional)].filter(list => list.length);
  const stored: Array<{ batchId?: unknown; proposals?: unknown; dropped?: unknown } | null> = [];
  try {
    for (const list of batches) stored.push(await record(list));
  } catch (error) {
    logEvent('warn', 'agent_proposals_not_recorded', { tenantId, errorName: error instanceof Error ? error.name : 'unknown' });
    if (!stored.length) {
      logSortimentAnswer(tenantId, log, result);
      return json({ answer: `${result.answer}\n\nDie Vorschläge konnten nicht gespeichert werden. Bitte versuche es gleich noch einmal.`, proposals: [], dropped: result.dropped, questions: result.questions,
        ...(result.open?.length ? { open: result.open } : {}) });
    }
  }
  const categoryName = new Map([...result.context.categories.values()].map(c => [c.id, c.name]));
  const productName = new Map([...result.context.products.values()].map(p => [p.id, p.name]));
  // The calculation line of a price from the formula, matched to the stored proposal by product (a change) or name (a new
  // product, a size group).
  const calculationKey = (kind: unknown, payload: any) => kind === 'product.update' ? `u:${payload?.productId}`
    : kind === 'product.create' || kind === 'option_group.create' ? `${kind === 'product.create' ? 'c' : 'g'}:${String(payload?.name ?? '').toLocaleLowerCase('de')}` : '';
  const storedLists: any[][] = stored.map(batch => Array.isArray(batch?.proposals) ? batch.proposals : []);
  // Products the batch archives or moves to another category: a category archive that waits for them goes with them.
  const leaving = new Set<string>(storedLists.flat().flatMap((p: any) => p?.kind === 'product.archive' && Array.isArray(p.payload?.productIds) ? p.payload.productIds.map(String)
    : p?.kind === 'product.update' && p.payload?.changes && ('categoryId' in p.payload.changes || 'categoryName' in p.payload.changes) ? [String(p.targetId)] : []));
  const emptiedByBatch = (categoryId: unknown) => [...result.context.products.values()].some(x => x.categoryId === categoryId && !x.isArchived && leaving.has(x.id));
  const proposals = stored.flatMap((batch, b) => {
    const calculations = new Map(batches[b].filter(p => p.calculation).map(p => [calculationKey(p.kind, p.payload), p.calculation!]));
    const grossCosts = new Map(batches[b].filter(p => p.costGrossCents !== undefined).map(p => [calculationKey(p.kind, p.payload), p.costGrossCents!]));
    const optional = batches[b][0].optional === true;
    return storedLists[b].map((p: any) => {
      const categoryId = p?.payload?.categoryId ?? p?.payload?.changes?.categoryId;
      const offered = p?.kind === 'option_group.create'
        ? [...(Array.isArray(p.payload.productIds) ? p.payload.productIds : []).map((id: unknown) => productName.get(String(id))).filter(Boolean),
          ...(Array.isArray(p.payload.productNames) ? p.payload.productNames : [])] : null;
      const key = calculationKey(p?.kind, p?.kind === 'product.update' ? { productId: p?.targetId } : p?.payload);
      const calculation = calculations.get(key);
      const costGrossCents = grossCosts.get(key);
      return {
        ...p, batchId: batch?.batchId,
        ...(typeof categoryId === 'string' && categoryName.has(categoryId) ? { categoryName: categoryName.get(categoryId) } : {}),
        ...(offered ? { offeredAt: offered } : {}),
        ...(calculation ? { calculation } : {}),
        ...(costGrossCents !== undefined ? { costGrossCents } : {}),
        ...(p?.kind === 'category.archive' && emptiedByBatch(categoryId) ? { emptiedByBatch: true } : {}),
        ...(p?.kind === 'category.delete' ? { moveTargets: [...result.context.categories.values()].filter(c => c.id !== categoryId).map(c => ({ id: c.id, name: c.name })) } : {}),
        ...(optional ? { optional: true } : {}),
      };
    });
  });
  const refused: Array<{ reason: string; description: boolean }> = [];
  const droppedHere = stored.flatMap((batch, b) => (Array.isArray(batch?.dropped) ? batch.dropped : []).flatMap((d: any) => {
    const p = Number.isSafeInteger(d?.index) ? batches[b][d.index - 1] : undefined;
    const reason = typeof d?.hint === 'string' ? d.hint : 'invalid_proposal';
    // A line of the allergen list: named in the report under the answer ("schon erfasst" when nothing changes).
    const row = p ? result.allergenRows?.get(p) : undefined;
    if (row !== undefined && result.allergens) {
      Object.assign(result.allergens.lines[row], reason === 'no_change' ? { status: 'unchanged' } : { status: 'not_taken', reason });
      return [];
    }
    refused.push({ reason, description: p?.kind === 'product.create' ? !!p.payload.description : p?.kind === 'product.update' && !!p.payload.changes.description });
    return [{ item: p ? proposalItem(p, result.context) : '', reason }];
  }));
  // Left out here or by the database: a candidate.
  const left = { ...result, dropped: [...result.dropped, ...droppedHere] };
  await recordEvalCandidate(env, tenantId, { ...candidate, result: left });
  const answer = stored.length < batches.length ? `${result.answer}\n\nDie optionalen Formelpreise konnten nicht gespeichert werden. Bitte frag bei Bedarf noch einmal danach.` : result.answer;
  logSortimentAnswer(tenantId, log, result, proposals.length, refused);
  return json({ answer: withSummary(answer), proposals, dropped: left.dropped, ...extra });
}

// Usta in Sortiment, S3 (docs/USTA_SORTIMENT.md "Speisekarte aus Foto oder PDF"): POST /api/agent/sortiment/import
// (multipart/form-data: tenantId, source, file, optional note, optional costBasis as in the chat): the menu as a photo (JPEG, PNG, WebP) or a PDF becomes
// the same draft as a menu as text. The gates and the budget of the chat; the model is AGENT_IMPORT_MODEL (Claude
// Sonnet 5.5, the chat stays AGENT_AI_MODEL). The type is decided by the bytes as for Belege (sniffDocument: HEIC, XML
// and PDFs with active content refused, at most 10 MB), a photo at most what the Messages API takes (IMAGE_BYTES; the
// admin scales larger ones down first, documentImage.ts), a PDF at most MAX_IMPORT_PAGES pages; a scanned PDF goes as
// its page images (scanPageImages, as for receipts). The file is never stored and never becomes a Beleg: it goes to
// the model once, with the note and the catalog lines of the chat, and nothing else. Answer: as /api/agent/sortiment/chat.
// A Word file (.docx, a ZIP with word/document.xml) is read here as plain text (@koefteman/documents/docx, no
// dependency) and takes the path of a menu as text (/api/agent/sortiment/chat: the chat model, the person's note
// before the text); a legacy .doc or a broken one is refused with "Bitte als PDF oder Text schicken". Net purchase
// prices (EK) in any of these become prices from the tenant's formula (usta_price_basis_v1 read next to the catalog).
const MENU_IMPORT_UPLOAD_MAX_BYTES = MAX_DOCUMENT_BYTES + 256 * 1024;
const MENU_FILE_REFUSALS = {
  missing: [400, 'Bitte ein Foto, eine PDF oder eine Word-Datei der Speisekarte auswählen.'],
  unsupported_type: [415, 'Nur ein Foto (JPG, PNG, WebP), eine PDF oder eine Word-Datei (.docx) der Speisekarte ist möglich.'],
  word_legacy: [415, 'Diese Datei kann ich nicht lesen (alte Word-Datei .doc?). Bitte als PDF oder Text schicken, oder in Word als .docx speichern.'],
  docx_unreadable: [415, 'Die Word-Datei konnte nicht gelesen werden (beschädigt oder geschützt). Bitte als PDF oder Text schicken.'],
  docx_too_large: [413, 'Die Word-Datei ist zu groß für einen Entwurf. Bitte als PDF oder die Karte in Teilen als Text schicken.'],
  docx_empty: [400, 'In der Word-Datei steht kein Text (vielleicht nur Bilder). Bitte als PDF oder Text schicken.'],
  docx_too_long: [413, `Der Text der Word-Datei ist länger als ${MAX_SORTIMENT_QUESTION_LENGTH.toLocaleString('de-DE')} Zeichen. Bitte die Karte in Teilen als Text oder als PDF schicken.`],
  image_too_large: [413, 'Das Foto ist größer als 3,7 MB. Bitte direkt hier im Admin auswählen (es wird dann verkleinert) oder als PDF schicken.'],
  too_many_pages: [413, `Die PDF hat mehr als ${MAX_IMPORT_PAGES} Seiten. Bitte schick die Karte in Teilen.`],
  pdf_unreadable: [415, 'Die PDF konnte nicht gelesen werden (beschädigt oder verschlüsselt).'],
} as const satisfies Record<string, readonly [number, string]>;
const MENU_IMPORT_FAILURES: Record<MenuImportFailureCode, [number, string]> = {
  ...SORTIMENT_AGENT_FAILURES,
  invalid_question: [400, `Bitte schreib zur Datei höchstens ${MAX_IMPORT_NOTE_LENGTH.toLocaleString('de-DE')} Zeichen.`],
  invalid_file: [400, MENU_FILE_REFUSALS.missing[1]],
  model_refused: [422, 'Der KI-Dienst hat diese Datei nicht gelesen.'],
  model_truncated: [502, 'Die Speisekarte war zu lang für einen Entwurf. Bitte schick sie in Teilen (z. B. Seite für Seite).'],
};

// The checked file as what the model reads: a photo as it is; a PDF as its page images when it is a scan whose pages
// fit, else as the document.
async function menuFiles(bytes: Uint8Array, mimeType: DocumentMime): Promise<AgentAttachment[] | keyof typeof MENU_FILE_REFUSALS> {
  if (mimeType === 'image/jpeg' || mimeType === 'image/png' || mimeType === 'image/webp') {
    return bytes.length > IMAGE_BYTES ? 'image_too_large' : [{ kind: 'image', mediaType: mimeType, data: toBase64(bytes) }];
  }
  if (mimeType !== 'application/pdf') return 'unsupported_type';
  const pages = await pdfPageCount(bytes);
  if (pages === null) return 'pdf_unreadable';
  if (pages > MAX_IMPORT_PAGES) return 'too_many_pages';
  const scan = await scanPageImages(bytes, MAX_IMPORT_PAGES);
  if (scan && scan.every(p => p.jpeg.length <= IMAGE_BYTES)) {
    return scan.map((p, i) => ({ kind: 'image', mediaType: 'image/jpeg', data: toBase64(p.jpeg), label: `Seite ${i + 1} von ${scan.length}:` }));
  }
  return [{ kind: 'pdf', data: toBase64(bytes) }];
}

async function sortimentMenuImport(req: Request, env: Env) {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not authenticated' }, 401, 'unauthorized');
  if (Number(req.headers.get('content-length') ?? '0') > MENU_IMPORT_UPLOAD_MAX_BYTES) {
    return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  }
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return json({ error: 'Bitte die Datei als multipart/form-data senden (Feld „file“).', code: 'invalid_input' }, 400, 'invalid_input');
  }
  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: 'Die Datei konnte nicht gelesen werden.', code: 'invalid_input' }, 400, 'invalid_input'); }
  const field = (name: string) => { const v = form.get(name); return typeof v === 'string' ? v : undefined; };
  const access = await authorizeTenantBody(req, env, MANAGERS, token, { tenantId: field('tenantId'), source: field('source') });
  if (access instanceof Response) return access;
  const config = agentImportConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  let gate: Awaited<ReturnType<typeof sortimentAgentGate>>;
  try {
    gate = await sortimentAgentGate(env, access);
  } catch (error) {
    return upstreamError('Der Status des Agenten konnte nicht geladen werden.', error, 503);
  }
  if (gate !== 'open') return json({ error: SORTIMENT_AGENT_FAILURES[gate][1], code: gate }, 403, 'forbidden', gate);
  const guarded = credentialReply(access, [field('note')], { proposals: [], dropped: [], questions: [] });
  if (guarded) return guarded;
  const refuse = (code: keyof typeof MENU_FILE_REFUSALS) =>
    json({ error: MENU_FILE_REFUSALS[code][1], code }, MENU_FILE_REFUSALS[code][0], 'invalid_input', code);
  const file = form.get('file');
  if (!file || typeof file === 'string') return refuse('missing');
  if (file.size > MAX_DOCUMENT_BYTES) return json({ error: FILE_REFUSALS.too_large, code: 'too_large' }, 413, 'invalid_input', 'too_large');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isZip(bytes)) {
    const doc = await docxText(bytes);
    if (!doc.ok) return refuse(doc.refusal === 'not_docx' ? 'unsupported_type' : doc.refusal);
    return sortimentWordImport(env, access, doc.text, field('note') ?? '', refuse, field('costBasis'));
  }
  if (isCompoundFile(bytes)) return refuse('word_legacy');
  const sniffed = sniffDocument(bytes);
  if (!sniffed.ok) {
    // An e-invoice or another XML is no menu; HEIC, active PDFs and the size keep the message of Belege.
    if (sniffed.refusal === 'xml_not_invoice' || sniffed.refusal === 'xml_doctype' || sniffed.refusal === 'unsupported_type') return refuse('unsupported_type');
    return json({ error: FILE_REFUSALS[sniffed.refusal], code: sniffed.refusal }, sniffed.refusal === 'too_large' ? 413 : 415, 'invalid_input', sniffed.refusal);
  }
  const files = await menuFiles(bytes, sniffed.mimeType);
  if (typeof files === 'string') return refuse(files);
  const started = Date.now();
  const usage = sortimentUsage(env, access.tenantId, 'agent.import');
  const result = await importMenu({
    files,
    note: field('note') ?? '',
    costBasis: field('costBasis'),
    read: () => readSortiment(env, access),
    readPriceBasis: () => readPriceBasis(env, access),
    model: createAgentModel(config.config, { timeoutMs: IMPORT_TIMEOUT_MS, effort: 'medium', onProviderError: logProviderError(access.tenantId, 'import', config.config.provider) }),
    usage,
  });
  // The file itself is never kept: only the person's note and the kind of file.
  return sortimentAgentAnswer(env, access, result, MENU_IMPORT_FAILURES, { area: 'import', question: field('note') ?? '', calls: usage.calls,
    file: sniffed.mimeType === 'application/pdf' ? 'pdf' : 'image', pages: files.length }, { area: 'import', started });
}

// The text of a Word file as a menu as text: the person's note first, then the text, through the chat's path (the
// chat model, the same checks; every price or EK of the draft must be in this text). The answer hands that text back
// (menuText): the admin keeps it with the draft and sends it along as pinned with later questions.
async function sortimentWordImport(env: Env, access: TenantAccess, text: string, note: string,
  refuse: (code: keyof typeof MENU_FILE_REFUSALS) => Response, costBasis?: string) {
  const trimmed = note.trim();
  if (trimmed.length > MAX_IMPORT_NOTE_LENGTH) {
    return json({ error: MENU_IMPORT_FAILURES.invalid_question[1], code: 'invalid_question' }, 400, 'invalid_input', 'invalid_question');
  }
  if (!text.trim()) return refuse('docx_empty');
  const question = wordMenuQuestion(trimmed, text);
  if (question.length > MAX_SORTIMENT_QUESTION_LENGTH) return refuse('docx_too_long');
  const config = agentAiConfig(env);
  if ('refused' in config) return json({ error: KITCHEN_AGENT_OFF, code: 'agent_disabled' }, 503, 'config_missing', config.refused);
  const started = Date.now();
  const usage = sortimentUsage(env, access.tenantId, 'agent.import');
  const result = await answerSortimentQuestion({
    question,
    costBasis,
    read: () => readSortiment(env, access),
    readPriceBasis: () => readPriceBasis(env, access),
    readAllergens: () => readAllergenInfo(env, access),
    model: createAgentModel(config.config, { timeoutMs: SORTIMENT_TIMEOUT_MS, onProviderError: logProviderError(access.tenantId, 'word', config.config.provider) }),
    usage,
  });
  return sortimentAgentAnswer(env, access, result, SORTIMENT_AGENT_FAILURES, { area: 'import', question, calls: usage.calls, file: 'docx' },
    { area: 'word', started }, question);
}

// ---------------------------------------------------------------------------------------------
// Customer mails v2: "Testmail an mich" (docs/ORDER_NOTIFICATIONS.md "Kunden-E-Mails"). Renders the template draft the
// editor shows with the shared skeleton and a synthetic order, and sends it with the tenant's sender. The recipient is
// the login address of the caller, resolved by begin_customer_mail_test_v1 under the caller's own JWT; an address in
// the request is never used. Owners and admins of an active tenant; the RPC limits and audits test mails.
// ---------------------------------------------------------------------------------------------
const TEST_MAIL_TIMEOUT_MS = 10000;
const TEST_MAIL_CHANNELS: Record<Source, string> = { admin_ui: 'admin_ui', api: 'api', ai: 'ai_agent' };
const TEST_MAIL_REFUSALS: Record<string, [number, string]> = {
  test_mail_limit: [429, 'Du hast gerade viele Testmails verschickt. Bitte warte ein paar Minuten.'],
  no_login_email: [400, 'Für dein Konto ist keine E-Mail-Adresse hinterlegt.'],
};

// POST /api/notifications/test-mail {tenantId, templateKey, subject, body, accent, showSummary, source}
async function customerTestMail(req: Request, env: Env) {
  const access = await authorizeTenant(req, env, MANAGERS);
  if (access instanceof Response) return access;
  if (!env.RESEND_API_KEY) return json({ error: 'Der E-Mail-Versand ist serverseitig noch nicht eingerichtet.' }, 503, 'config_missing');
  const { templateKey, subject, body, accent = null, showSummary = null } = access.body as Record<string, unknown>;
  if (typeof templateKey !== 'string' || !CUSTOMER_MAIL_KEYS.includes(templateKey)) return json({ error: 'Unbekannte Vorlage.' }, 400, 'invalid_input');
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject)
    || typeof body !== 'string' || !body.trim() || body.length > 5000) {
    return json({ error: 'Betreff und Text dürfen nicht leer oder zu lang sein.' }, 400, 'invalid_input');
  }
  const unknown = unknownPlaceholders(`${subject}\n${body}`);
  if (unknown.length) return json({ error: `Unbekannter Platzhalter: {{${unknown[0]}}}` }, 400, 'invalid_input');
  if (accent !== null && !(typeof accent === 'string' && accent in ACCENTS)) return json({ error: 'Unbekannte Akzentfarbe.' }, 400, 'invalid_input');
  if (showSummary !== null && typeof showSummary !== 'boolean') return json({ error: 'Ungültige Einstellung.' }, 400, 'invalid_input');

  let res: Response;
  try {
    res = await supabaseRequest(env, 'rpc/begin_customer_mail_test_v1', access.token, {
      method: 'POST', body: JSON.stringify({ p_tenant_id: access.tenantId, p_template_key: templateKey, p_channel: TEST_MAIL_CHANNELS[access.source] }),
    });
  } catch (error) {
    return upstreamError('Die Testmail konnte nicht vorbereitet werden.', error, 503);
  }
  if (!res.ok) {
    const detail = await res.text();
    let hint: unknown;
    try { hint = JSON.parse(detail).hint; } catch { hint = undefined; }
    if (typeof hint === 'string' && hint in TEST_MAIL_REFUSALS) {
      const [status, error] = TEST_MAIL_REFUSALS[hint];
      return json({ error, code: hint }, status, 'test_mail_refused', hint);
    }
    if (res.status === 401 || res.status === 403) return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    return upstreamError('Die Testmail konnte nicht vorbereitet werden.', detail);
  }
  const prepared = await res.json() as { to?: unknown; business: MailBusiness; email: SenderSettings };
  const to = typeof prepared.to === 'string' && EMAIL.test(prepared.to) ? prepared.to : null;
  if (!to) return json({ error: 'Für dein Konto ist keine E-Mail-Adresse hinterlegt.' }, 400, 'test_mail_refused', 'no_login_email');
  const from = mailSender(prepared.email, prepared.business, env.INVITATION_FROM);
  if (!from) return json({ error: 'Es ist noch kein Absender eingerichtet (Reiter „Absender“).' }, 409, 'sender_missing');
  const mail = composeCustomerMail({
    template: { key: templateKey, subject: `Test: ${subject}`, body, accent: accent as string | null, showSummary: showSummary as boolean | null },
    order: sampleOrder(), business: { ...prepared.business, brandName: from.brand },
  });
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: from.from, to: [to], subject: mail.subject, text: mail.text, html: mail.html, ...(from.replyTo ? { reply_to: from.replyTo } : {}) }),
    signal: AbortSignal.timeout(TEST_MAIL_TIMEOUT_MS),
  }).catch(() => null);
  if (!response?.ok) return json({ error: 'Die Testmail konnte nicht verschickt werden. Bitte später erneut versuchen.' }, 502, 'upstream_error', response ? `resend_${response.status}` : 'resend_unreachable');
  return json({ sent: true, to });
}

const API_ROUTES = ['/api/config', '/api/stripe/connect', '/api/stripe/status', '/api/paypal/connect', '/api/paypal/complete', '/api/paypal/status',
  '/api/paypal/direct', '/api/paypal/disconnect', '/api/ads/token', '/api/ads/test',
  '/api/hellocash/status', '/api/hellocash/connect', '/api/hellocash/check', '/api/hellocash/disconnect', '/api/hellocash/catalog',
  '/api/hellocash/import', '/api/hellocash/link', '/api/hellocash/create', '/api/hellocash/unlink', '/api/hellocash/category', '/api/hellocash/sync',
  '/api/hellocash/bulk', '/api/hellocash/receipts/run', '/api/hellocash/receipts/print', '/api/hellocash/receipts/print-file',
  ...Object.keys(SUMUP_ROUTES),
  ...Object.keys(KIOSK_ROUTES),
  ...Object.keys(USTA_APP.routes),
  ...Object.keys(USTA_MAIL.routes),
  ...Object.keys(USTA_LETTERS.routes),
  ...Object.keys(BANNER_PHOTO_ROUTES),
  ...Object.keys(STAFF_ROUTES),
  ...Object.keys(HACCP_SENSOR_ROUTES),
  '/api/documents/status', '/api/documents/upload', '/api/documents/run',
  '/api/team/invitations', '/api/team/invitations/resend', '/api/platform/tenants', '/api/platform/tenants/invitation', '/api/invitations/preview', '/api/invitations/accept', '/api/knowledge/chat', '/api/agent/kitchen/status', '/api/agent/kitchen/chat', '/api/agent/sortiment/status', '/api/agent/sortiment/chat', '/api/agent/sortiment/import', '/api/agent/belege/status', '/api/agent/belege/upload', '/api/agent/belege/chat', '/api/agent/promotions/status', '/api/agent/promotions/chat', '/api/agent/loyalty/status', '/api/agent/loyalty/chat', '/api/agent/delivery/status', '/api/agent/delivery/chat', '/api/agent/hours/status', '/api/agent/hours/chat', '/api/agent/stats/status', '/api/agent/stats/chat', '/api/agent/staff/status', '/api/agent/staff/chat', '/api/agent/haccp/status', '/api/agent/haccp/chat', '/api/notifications/test-mail', SDP_PATH, ...LEGAL_TEXT_PROVIDERS.keys(), KITCHEN_LOGIN_PATH];

const HELLOCASH_ROUTES: Record<string, (req: Request, env: Env) => Promise<Response>> = {
  '/api/hellocash/status': helloCashStatus, '/api/hellocash/connect': helloCashConnect, '/api/hellocash/check': helloCashCheck,
  '/api/hellocash/disconnect': helloCashDisconnect, '/api/hellocash/catalog': helloCashCatalogRoute, '/api/hellocash/import': helloCashImport,
  '/api/hellocash/link': helloCashLink, '/api/hellocash/create': helloCashCreate, '/api/hellocash/unlink': helloCashUnlink,
  '/api/hellocash/category': helloCashCategory, '/api/hellocash/sync': helloCashSync, '/api/hellocash/bulk': helloCashBulk,
  '/api/hellocash/receipts/run': helloCashReceiptsRun, '/api/hellocash/receipts/print': helloCashReceiptsPrint,
};

async function route(req: Request, env: Env, url: URL, ctx: WorkerContext): Promise<Response> {
  if (url.pathname === '/api/config') {
    return json({
      supabaseUrl: env.VITE_SUPABASE_URL,
      supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY,
    });
  }
  const configError = isPaymentPath(url.pathname) ? paymentConfigError(env) : null;
  if (configError) {
    return json({ error: 'Zahlungskonfiguration fehlt.' }, 503, configError.startsWith('PAYMENT_MODE') ? 'config_payment_mode' : 'config_stripe_key_mode');
  }
  if (url.pathname === '/api/stripe/connect') return stripeConnect(req, env);
  if (url.pathname === '/api/stripe/status') return stripeStatus(req, env);
  if (url.pathname === '/api/paypal/connect') return paypalConnect(req, env);
  if (url.pathname === '/api/paypal/complete') return paypalComplete(req, env);
  if (url.pathname === '/api/paypal/status') return paypalStatus(req, env);
  if (url.pathname === '/api/paypal/direct') return paypalDirectSave(req, env);
  if (url.pathname === '/api/paypal/disconnect') return paypalDisconnect(req, env);
  if (url.pathname === '/api/ads/token') return adTokenSave(req, env);
  if (url.pathname === '/api/ads/test') return adTestEvent(req, env);
  if (url.pathname === '/api/hellocash/receipts/print-file') return helloCashReceiptsPrintFile(req, env);
  if (url.pathname === SDP_PATH) return printSdp(req, env);
  const helloCash = HELLOCASH_ROUTES[url.pathname];
  if (helloCash) return helloCash(req, env);
  const sumup = SUMUP_ROUTES[url.pathname as keyof typeof SUMUP_ROUTES];
  if (sumup) return sumup(req, env);
  const kiosk = KIOSK_ROUTES[url.pathname as keyof typeof KIOSK_ROUTES];
  if (kiosk) return kiosk(req, env);
  const ustaApp = USTA_APP.routes[url.pathname as keyof typeof USTA_APP.routes];
  if (ustaApp) return ustaApp(req, env);
  const ustaMail = USTA_MAIL.routes[url.pathname as keyof typeof USTA_MAIL.routes];
  if (ustaMail) return ustaMail(req, env);
  const ustaLetter = USTA_LETTERS.routes[url.pathname as keyof typeof USTA_LETTERS.routes];
  if (ustaLetter) return ustaLetter(req, env);
  if (url.pathname === '/api/documents/status') return documentsStatus(req, env);
  if (url.pathname === '/api/documents/upload') return documentsUpload(req, env, ctx);
  if (url.pathname === '/api/documents/run') return documentsRun(req, env);
  if (url.pathname === '/api/team/invitations') return createInvitation(req, env);
  if (url.pathname === '/api/team/invitations/resend') return resendInvitation(req, env);
  const staff = STAFF_ROUTES[url.pathname as keyof typeof STAFF_ROUTES];
  if (staff) return staff(req, env);
  const haccpSensor = HACCP_SENSOR_ROUTES[url.pathname as keyof typeof HACCP_SENSOR_ROUTES];
  if (haccpSensor) return haccpSensor(req, env);
  if (url.pathname === '/api/platform/tenants') return platformCreateTenant(req, env);
  if (url.pathname === '/api/platform/tenants/invitation') return platformResendOwnerInvitation(req, env);
  if (url.pathname === '/api/invitations/preview') return previewInvitation(req, env);
  if (url.pathname === '/api/invitations/accept') return acceptInvitation(req, env);
  if (url.pathname === '/api/knowledge/chat') return knowledgeChat(req, env);
  if (url.pathname === '/api/agent/kitchen/status') return kitchenAgentStatus(req, env);
  if (url.pathname === '/api/agent/kitchen/chat') return kitchenAgentChat(req, env);
  if (url.pathname === '/api/agent/sortiment/status') return sortimentAgentStatus(req, env);
  if (url.pathname === '/api/agent/sortiment/chat') return sortimentAgentChat(req, env);
  if (url.pathname === '/api/agent/sortiment/import') return sortimentMenuImport(req, env);
  if (url.pathname === '/api/agent/belege/status') return belegeAgentStatus(req, env);
  if (url.pathname === '/api/agent/belege/upload') return belegeUpload(req, env, ctx);
  if (url.pathname === '/api/agent/belege/chat') return belegeAgentChat(req, env);
  if (url.pathname === '/api/agent/hours/status') return hoursAgentStatus(req, env);
  if (url.pathname === '/api/agent/hours/chat') return hoursAgentChat(req, env);
  if (url.pathname === '/api/agent/stats/status') return statsAgentStatus(req, env);
  if (url.pathname === '/api/agent/stats/chat') return statsAgentChat(req, env);
  if (url.pathname === '/api/agent/staff/status') return staffHaccpAgentStatus(req, env, 'staff');
  if (url.pathname === '/api/agent/staff/chat') return staffHaccpAgentChat(req, env, 'staff');
  if (url.pathname === '/api/agent/haccp/status') return staffHaccpAgentStatus(req, env, 'haccp');
  if (url.pathname === '/api/agent/haccp/chat') return staffHaccpAgentChat(req, env, 'haccp');
  const changeArea = /^\/api\/agent\/(promotions|loyalty|delivery)\/(status|chat)$/.exec(url.pathname);
  if (changeArea) return changeArea[2] === 'status' ? changeAgentStatus(req, env, changeArea[1] as ChangeAgentArea) : changeAgentChat(req, env, changeArea[1] as ChangeAgentArea);
  if (url.pathname === '/api/notifications/test-mail') return customerTestMail(req, env);
  const bannerPhoto = BANNER_PHOTO_ROUTES[url.pathname as keyof typeof BANNER_PHOTO_ROUTES];
  if (bannerPhoto) return bannerPhoto(req, env);
  const legalProvider = LEGAL_TEXT_PROVIDERS.get(url.pathname);
  if (legalProvider) return legalProvider.handle(req, env);
  return env.ASSETS.fetch(req);
}

const kitchenLogin = createKitchenLogin(json);

// An API request on the kitchen host (kitchenHost.ts): only the allowlisted routes; a kitchen action (receipt kick, receipt
// print URL, the Theke's Solo checkout) only for a session whose role in that business is kitchen, checked before the
// admin route runs.
async function kitchenApi(req: Request, env: Env, url: URL, ctx: WorkerContext, kitchenRoute: KitchenRoute | null): Promise<Response> {
  if (kitchenRoute === 'login') return kitchenLogin(req, env);
  // The public configuration, and the receipt HTML for PassPRNT, which checks its own signed token.
  if (kitchenRoute === 'config' || kitchenRoute === 'printFile') return route(req, env, url, ctx);
  if (kitchenRoute === 'kitchenApi') {
    const access = await authorizeTenant(req.clone(), env, ['kitchen']);
    if (access instanceof Response) return access;
    return route(req, env, url, ctx);
  }
  if (kitchenRoute === 'kitchenSumUp') {
    // Counted per client network before anything else (consume_rate_limit_v1): starting a checkout puts an amount on
    // the Solo, so it has its own, tighter limit than the reader status, the status poll and cancel.
    const limited = await rateLimited(req, env, url.pathname === '/api/sumup/checkout' ? 'kitchen_sumup_start' : 'kitchen_sumup_poll');
    if (limited) return limited;
    const access = await authorizeTenant(req.clone(), env, ['kitchen']);
    if (access instanceof Response) return access;
    return KITCHEN_SUMUP_ROUTES[url.pathname as KitchenSumUpPath](req, env);
  }
  if (kitchenRoute === 'kioskCheckout') {
    // The kiosk (docs/KIOSK.md): no session, its token in the body. Counted per client network first; starting a payment
    // puts an amount on the kiosk's Solo, so it has the tighter limit. The kiosk route checks the token itself.
    const limited = await rateLimited(req, env, url.pathname === '/api/kiosk/checkout' ? 'kiosk_sumup_start' : 'kiosk_sumup_poll');
    if (limited) return limited;
    if (!(KIOSK_CHECKOUT_PATHS as readonly string[]).includes(url.pathname)) return json({ error: 'Nicht gefunden.' }, 404, 'not_found', 'kitchen_host');
    return KIOSK_ROUTES[url.pathname as KioskCheckoutPath](req, env);
  }
  return json({ error: 'Nicht gefunden.' }, 404, 'not_found', 'kitchen_host');
}

export default {
  // Every /api request ends in one log line; an exception becomes a logged 503 instead of a Cloudflare error page.
  async fetch(req: Request, env: Env, ctx: WorkerContext = { waitUntil: () => {} }): Promise<Response> {
    const url = new URL(req.url);
    // The kitchen host answers its allowlist only (kitchenHost.ts); everything else is refused before any admin code runs.
    const kitchen = isKitchenHost(env, url);
    const kitchenRoute = kitchen ? kitchenRouteOf(req.method, url.pathname) : null;
    if (kitchen && !kitchenRoute && !url.pathname.startsWith('/api/')) return kitchenNotFound();
    // Favicon and home-screen icon of the restaurant in ?tenant= (docs/MANDANTEN_ICON.md).
    const icon = !kitchen || kitchenRoute === 'icon' ? await iconResponse(req, { app: 'admin', supabaseUrl: env.VITE_SUPABASE_URL, serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
      cache: (globalThis as { caches?: { default?: IconConfig['cache'] } }).caches?.default }) : null;
    if (icon) return icon;
    if (kitchen && (kitchenRoute === 'page' || kitchenRoute === 'asset' || kitchenRoute === 'displayPage' || kitchenRoute === 'kioskPage' || kitchenRoute === 'boardPage')) return kitchenAsset(req, env, url, kitchenRoute);
    // The Kundendisplay's manifest (docs/KUNDENDISPLAY.md); on the admin host too, where the page is behind Access.
    if (kitchenRoute === 'displayManifest' || (!kitchen && url.pathname === CUSTOMER_DISPLAY_MANIFEST_PATH && (req.method === 'GET' || req.method === 'HEAD'))) return customerDisplayManifest(req);
    // The kiosk's manifest (docs/KIOSK.md), on both hosts like the Kundendisplay's.
    if (kitchenRoute === 'kioskManifest' || (!kitchen && url.pathname === KIOSK_MANIFEST_PATH && (req.method === 'GET' || req.method === 'HEAD'))) return kioskManifest(req);
    // The manifest of the owner's app "Usta" (docs/USTA_APP.md): admin host only, like its page.
    if (!kitchen && url.pathname === USTA_MANIFEST_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
      return new Response(req.method === 'HEAD' ? null : JSON.stringify(ustaManifestBody()), {
        headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
      });
    }
    // The TV-Speisekarte's manifest (docs/TV_SPEISEKARTE.md), on both hosts like the kiosk's.
    if (kitchenRoute === 'boardManifest' || (!kitchen && url.pathname === MENU_BOARD_MANIFEST_PATH && (req.method === 'GET' || req.method === 'HEAD'))) return menuBoardManifest(req);
    if (kitchen && kitchenRoute === 'icon') return kitchenNotFound();
    if (!url.pathname.startsWith('/api/')) return adminAsset(req, env, url);
    const started = Date.now();
    let response: Response;
    let exception: unknown;
    try {
      response = kitchen ? await kitchenApi(req, env, url, ctx, kitchenRoute) : await route(req, env, url, ctx);
    } catch (error) {
      exception = error;
      response = json({ error: 'Vorübergehender Fehler. Bitte erneut versuchen.' }, 503, 'exception');
    }
    const status = response.status;
    const outcome = status >= 500 ? 'server_error' : status >= 400 ? 'client_error' : 'ok';
    const failure = responseErrors.get(response);
    logEvent(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'api_request', {
      requestId: req.headers.get('cf-ray') ?? crypto.randomUUID(),
      route: API_ROUTES.includes(url.pathname) ? url.pathname : 'unknown',
      method: req.method,
      status,
      outcome,
      errorClass: failure?.errorClass ?? (outcome === 'ok' ? undefined : outcome),
      errorName: exception === undefined ? undefined : exception instanceof Error ? exception.name : typeof exception,
      reason: failure?.reason,
      tenantId: requestTenants.get(req),
      ms: Date.now() - started,
    });
    return response;
  },
  // Cron trigger (wrangler.jsonc): the integration outbox. HelloCash when INTEGRATION_SYNC_ENABLED is "true"; document
  // mails and extractions when mail or AI is configured (jobs exist only after a human's action or opt-in; see
  // runDocumentJobs); server purchase events of the ad channels when ADS_EVENTS_ENABLED is "true"; the Z-Berichte from
  // HelloCash once a day from 06:00 Berlin time for tenants with HelloCash connected; the Chef-Briefing from each tenant's
  // morning hour for the owners and admins who opted in; the app "Usta" (ustaAppApi.ts); the Funk-Thermometer (SwitchBot
  // polls, alarms and alarm mails) for restaurants that connected an account (nothing happens without one).
  async scheduled(controller: { scheduledTime?: number } | undefined, env: Env, ctx: WorkerContext) {
    if (missingServiceConfig(env)) return;
    // The tick's own time (Cloudflare's ScheduledController always carries it): the Z-Berichte run from 06:00 Berlin time.
    const tick = typeof controller?.scheduledTime === 'number' ? new Date(controller.scheduledTime) : null;
    if (tick && zReportRunDate(tick)) ctx.waitUntil(scheduledZReports(env, tick));
    if (env.INTEGRATION_SYNC_ENABLED === 'true') ctx.waitUntil(scheduledIntegrationSync(env));
    if (env.ADS_EVENTS_ENABLED === 'true') ctx.waitUntil(scheduledAdEvents(env));
    if (env.RESEND_API_KEY || documentAiConfig(env)) ctx.waitUntil(scheduledDocumentJobs(env));
    // The Chef-Briefing every morning (docs/CHEF_BRIEFING.md); only with the mail service and a sender.
    if (env.RESEND_API_KEY && briefingSender(env)) ctx.waitUntil(scheduledOwnerBriefings(env));
    // The app "Usta" (docs/USTA_APP.md): the retention purge once an hour; the events' push only with the VAPID settings.
    if (USTA_APP.due(env, tick)) ctx.waitUntil(USTA_APP.scheduled(env, tick));
    if (env.HACCP_SENSORS_ENABLED === 'true') ctx.waitUntil(runHaccpSensors(env, HACCP_SENSOR_DEPS));
    // Usta's mailbox (docs/USTA_MAIL.md): the retention purge once an hour.
    if (USTA_MAIL.due(tick)) ctx.waitUntil(USTA_MAIL.scheduled(env));
  },
  // Cloudflare Email Routing: a business's own mailbox when USTA_MAIL_FORWARD names a delivery address for the
  // recipient's domain (docs/USTA_MAIL.md: forwarded unchanged first, then a copy for Usta), else the inbound receipt
  // addresses (docs/BELEGE.md; off until DOCUMENT_INBOUND_DOMAIN is set and a tenant switched its address on). Which
  // addresses reach this Worker at all is decided in the Cloudflare dashboard (Email Routing), not here.
  async email(message: InboundEmailMessage, env: Env) {
    if (forwardTarget(env.USTA_MAIL_FORWARD, message.to) && !isDocumentAddress(env, message.to)) return USTA_MAIL.receive(message, env);
    await receiveDocumentMail(message, env);
  },
};
