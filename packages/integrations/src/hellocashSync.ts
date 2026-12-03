// HelloCash module on the integration outbox (docs/HELLOCASH.md): the job handlers for linked online articles, the
// bulk actions, the periodic deviation check and the reconcile of a whole catalog. Storage and HelloCash access come in
// from the caller (the admin Worker wires them to the service-role RPCs and to createHelloCashClient), so this file
// holds the rules only.
// * article.push: reads our product and the article, sends only the fields that differ. Before writing it compares
//   the article with the baseline of the last push; when HelloCash changed one of our fields meanwhile, nothing is
//   written, the link turns 'deviation' and the job waits for a human.
// * An article that is inactive in HelloCash is never set active again automatically, whatever the baseline says:
//   the push holds as a deviation (origin 'inactive') and writes nothing. Only an owner's or admin's explicit
//   decision ("Unseren Stand übertragen" on that deviation, or linking the article with our state) records the
//   approval `reactivate` on the link; the next push then may set it active, and the approval is used up.
// * The one exception is a coming-soon product ("Bald verfügbar", migration 202611032001): the push (or create) that
//   set its article inactive because of it records the marker `comingSoonInactive` with the state it left. From the
//   product's day on, the push sets the article active again without a click while HelloCash still holds exactly that
//   state; an article changed at the till since then is held as above.
// * article.deactivate: a linked product was deleted in our admin; its article is set inactive (never deleted).
// * Bulk ("Alles auf einmal"): category.create links a category to the active HelloCash category of the same name or
//   creates it; article.create links the product's article when HelloCash already has it (article number or EAN),
//   leaves a same-named article to a human and creates the article otherwise, so no retry ever creates a duplicate;
//   article.link links an article found by article number or EAN. A found article that holds other values than ours
//   is linked as 'review': a human decides which state applies, nothing is overwritten.
// * Reconcile: reads all articles of a tenant, marks links whose article is gone, checks the ones whose name or
//   status moved and queues a push for products whose values never reached HelloCash.
// * Error handling follows the HelloCash answer: rate limit and rejected token pause the tenant, outages are
//   retried with backoff, missing scope / validation / missing article stop the job with a German explanation.
//   A push that stops for good (also after its last retry) marks the link 'error' with that explanation.
import {
  HelloCashError, helloCashErrorMessage, helloCashGaveUpMessage, type HelloCashArticle, type HelloCashArticleSummary, type HelloCashCategory, type HelloCashClient,
} from './hellocash';
import {
  MATCH_LABELS, STATE_FIELDS, articleCreate, articleState, articleUpdate, categoriesNamed, changedFields, desiredState, deviationFields, driftFields, existingArticle,
  linkDifferences, reactivates, toCents, type ArticleState, type CatalogProduct, type StateField,
} from './hellocashCatalog';
import type { ClaimedJob, JobHandler, JobResult } from './outbox';

export const HELLOCASH = 'hellocash';

export interface ArticleJobContext {
  product: CatalogProduct | null;
  category: { id: string; name: string } | null;
  categoryExternalId: string | null;
  // metadata.reactivate: an owner or admin decided that our state applies although the article is inactive in
  // HelloCash (set by resolve_hellocash_deviation_v1 / link_hellocash_article_v1, cleared by the next record).
  // metadata.comingSoonInactive: the state our push left when it set the article inactive because the product is coming
  // soon (record_hellocash_article_sync_v1 of 202611032001).
  mapping: { externalId: string; syncStatus: string; metadata?: { baseline?: ArticleState | null; remoteUpdatedAt?: string | null; reactivate?: boolean;
    comingSoonInactive?: { baseline?: ArticleState | null; remoteUpdatedAt?: string | null } | null } | null } | null;
  // For creating or linking: a 'category.create' job for the product's category is still open, and the articles
  // linked to other products.
  categoryJobOpen?: boolean;
  linkedExternalIds?: string[];
}

export interface CategoryJobContext {
  category: { id: string; name: string } | null;
  externalId: string | null;
}

export interface Deviation {
  detectedAt: string;
  remoteUpdatedAt: string | null;
  remote: ArticleState;
  fields: StateField[];
  // 'link': the values differed when a found article was linked (bulk), not a change made in HelloCash.
  // 'inactive': the article is inactive in HelloCash and our push would have set it active again.
  origin?: 'link' | 'inactive';
}

// A link the bulk handlers record in the name of the person who started the bulk action ('none': as it is, 'review':
// with differing values that wait for that person's decision).
export interface ArticleLink {
  externalId: string;
  code: string;
  remote: ArticleState;
  remoteUpdatedAt: string | null;
  direction: 'none' | 'review';
  deviation?: Deviation;
  actorUserId: string;
  source: string;
}

// The database refused a write of a handler (the starter lost the role, the article serves another product, ...).
export class StoreRefusal extends Error {
  override name = 'StoreRefusal';
  constructor(readonly reason: 'forbidden' | 'conflict' | 'not_found' | 'invalid') {
    super(`store refused: ${reason}`);
  }
}

export type ArticleSyncState = 'synced' | 'checked' | 'deviation' | 'error';

// The state of a link the periodic check compared against; its result only counts while the link still holds it.
export interface CheckedState {
  baseline: ArticleState | null;
  remoteUpdatedAt: string | null;
}

export interface HelloCashSyncStore {
  articleContext(tenantId: string, productId: string): Promise<ArticleJobContext>;
  recordArticle(tenantId: string, productId: string, externalId: string, state: ArticleSyncState,
    data: { baseline?: ArticleState; remoteUpdatedAt?: string | null; deviation?: Deviation; error?: string; expected?: CheckedState; comingSoonInactive?: boolean }): Promise<boolean>;
  recordCategory(tenantId: string, categoryId: string, externalId: string, name: string): Promise<string | null>;
  tokenRejected(tenantId: string): Promise<void>;
  categoryContext(tenantId: string, categoryId: string): Promise<CategoryJobContext>;
  linkArticle(tenantId: string, productId: string, link: ArticleLink): Promise<unknown>;
}

// The tenant's client, or null when HelloCash is not connected (no token).
export type ClientFor = (tenantId: string) => Promise<HelloCashClient | null>;

const DEVIATION_MESSAGE = 'In HelloCash geändert. Bitte im Admin entscheiden, welcher Stand gilt.';
const INACTIVE_MESSAGE = 'In HelloCash inaktiv. Der Artikel wird nicht automatisch wieder aktiviert; bitte im Admin entscheiden, welcher Stand gilt.';
const ARTICLE_MISSING = 'Den verknüpften Artikel gibt es in HelloCash nicht mehr.';
const NOT_CONNECTED: JobResult = { outcome: 'deferred', errorCode: 'not_connected', message: 'HelloCash ist nicht verbunden.', retryAfterSeconds: 300, pauseTenant: true };

// The job outcome for an error, with the scope to check named for a refused request.
export function errorResult(error: unknown, scope?: string): JobResult {
  const message = helloCashErrorMessage(error, scope);
  if (!(error instanceof HelloCashError)) return { outcome: 'retry', errorCode: 'unexpected', message };
  switch (error.kind) {
    case 'rate_limited': return { outcome: 'deferred', errorCode: 'rate_limited', message, retryAfterSeconds: error.retryAfterSeconds ?? 60, pauseTenant: true };
    case 'unauthorized': return { outcome: 'deferred', errorCode: 'token_invalid', message, retryAfterSeconds: 300, pauseTenant: true };
    case 'unavailable': case 'network': case 'invalid_response': return { outcome: 'retry', errorCode: error.code, message };
    case 'forbidden': return { outcome: 'failed', errorCode: 'forbidden', message, detail: scope ? { scope } : undefined };
    case 'not_found': return { outcome: 'failed', errorCode: 'remote_missing', message };
    case 'conflict': return { outcome: 'failed', errorCode: 'conflict', message };
    case 'validation': return { outcome: 'failed', errorCode: `validation:${error.code}`.slice(0, 64), message, detail: { fields: error.fields } };
    case 'tse_required': return { outcome: 'failed', errorCode: 'tse_required', message };
  }
}

// The job outcome for an error of a job on its last attempt: a retry outcome ends the job, so its message must not
// promise another automatic attempt.
function jobErrorResult(job: ClaimedJob, error: unknown, scope?: string): JobResult {
  const result = errorResult(error, scope);
  return result.outcome === 'retry' && job.attempts >= job.maxAttempts ? { ...result, message: helloCashGaveUpMessage(error) } : result;
}

// The German sentence for a database refusal of a bulk handler.
const REFUSALS: Record<StoreRefusal['reason'], string> = {
  forbidden: 'Wer die Aktion gestartet hat, ist nicht mehr Inhaber oder Admin. Bitte die Aktion erneut starten.',
  conflict: 'Dieser HelloCash-Artikel ist inzwischen mit einem anderen Produkt verknüpft.',
  not_found: 'Das Produkt gibt es nicht mehr.',
  invalid: 'Die Daten für HelloCash sind ungültig.',
};

const summaryOf = (article: HelloCashArticle): HelloCashArticleSummary => ({
  id: article.id, name: article.name, code: article.code, ean: article.ean, grossSellingPrice: article.grossSellingPrice, taxRate: article.taxRate, status: article.status,
});

// The person and channel a bulk job acts for (set by start_hellocash_batch_v1), or null.
function starter(job: ClaimedJob): { actorUserId: string; source: string } | null {
  const actorUserId = job.payload.actorUserId, source = job.payload.source;
  return typeof actorUserId === 'string' && /^[0-9a-f-]{36}$/i.test(actorUserId) && typeof source === 'string' ? { actorUserId, source } : null;
}

export function helloCashHandlers({ clientFor, store }: { clientFor: ClientFor; store: HelloCashSyncStore }): Record<string, JobHandler> {
  // HelloCash's categories and articles of a tenant, read once per run and kept up to date with what this run
  // creates, so a bulk action of 50 products reads the list once instead of 50 times.
  const categoryLists = new Map<string, Promise<HelloCashCategory[]>>();
  const articleLists = new Map<string, Promise<HelloCashArticleSummary[]>>();
  const categoriesOf = (client: HelloCashClient, tenantId: string) => {
    if (!categoryLists.has(tenantId)) categoryLists.set(tenantId, client.listCategories('all').catch(error => { categoryLists.delete(tenantId); throw error; }));
    return categoryLists.get(tenantId)!;
  };
  const articlesOf = (client: HelloCashClient, tenantId: string) => {
    if (!articleLists.has(tenantId)) articleLists.set(tenantId, client.listArticles('all').catch(error => { articleLists.delete(tenantId); throw error; }));
    return articleLists.get(tenantId)!;
  };

  // A HelloCash category for our category: the one active one with the same name, or a new one when there is none.
  // Several with that name: none (null), the category stays for a human to assign. The link is stored before
  // anything else uses it, so a retry finds it instead of creating a second category.
  async function ensureCategory(client: HelloCashClient, tenantId: string, category: { id: string; name: string }, stage: { scope: string }) {
    stage.scope = 'article_categories:read';
    const list = await categoriesOf(client, tenantId);
    const named = categoriesNamed(list, category.name);
    if (named.length > 1) return null;
    stage.scope = 'article_categories:write';
    const remote = named[0] ?? await client.createCategory(category.name.trim().slice(0, 80));
    if (!named.length) list.push(remote);
    return store.recordCategory(tenantId, category.id, String(remote.id), remote.name);
  }

  // The job outcome for an error of a bulk job: a refusal of the database stops it with the reason, a rejected
  // token pauses the tenant, everything else follows the HelloCash answer.
  async function bulkError(job: ClaimedJob, error: unknown, scope: string): Promise<JobResult> {
    if (error instanceof StoreRefusal) return { outcome: 'failed', errorCode: `refused:${error.reason}`, message: REFUSALS[error.reason] };
    if (error instanceof HelloCashError && error.kind === 'unauthorized') await store.tokenRejected(job.tenantId);
    return jobErrorResult(job, error, scope);
  }

  // Links a found article to the product: as it is when it holds our values, otherwise as 'review' for a human.
  async function linkFound(job: ClaimedJob, context: ArticleJobContext, client: HelloCashClient, externalId: string,
    categoryExternalId: string | null | undefined, how: string, actor: { actorUserId: string; source: string }, stage: { scope: string }): Promise<JobResult> {
    stage.scope = 'articles:read';
    const article = await client.getArticle(externalId);
    const remote = articleState(article);
    const fields = linkDifferences(context.product!, categoryExternalId, remote);
    await store.linkArticle(job.tenantId, job.subjectId!, {
      externalId, code: article.code.slice(0, 64), remote, remoteUpdatedAt: article.updatedAt, direction: fields.length ? 'review' : 'none', ...actor,
      ...(fields.length ? { deviation: { detectedAt: new Date().toISOString(), remoteUpdatedAt: article.updatedAt, remote, fields, origin: 'link' as const } } : {}),
    });
    return fields.length
      ? { outcome: 'succeeded', message: `Mit „${article.name}“ verknüpft (${how}). Die Werte weichen ab; bitte entscheiden, welcher Stand gilt.`, detail: { action: 'review', externalId, fields } }
      : { outcome: 'succeeded', message: `Mit „${article.name}“ verknüpft (${how}).`, detail: { action: 'linked', externalId } };
  }

  // category.create: the category's HelloCash counterpart, found by name or created.
  async function createCategory(job: ClaimedJob): Promise<JobResult> {
    if (!job.subjectId) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Kategorie.' };
    const context = await store.categoryContext(job.tenantId, job.subjectId);
    if (!context.category) return { outcome: 'skipped', message: 'Die Kategorie gibt es nicht mehr.', detail: { action: 'gone' } };
    if (context.externalId) return { outcome: 'skipped', message: 'Die Kategorie ist schon verknüpft.', detail: { action: 'already_linked', externalId: context.externalId } };
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const stage = { scope: 'article_categories:read' };
    try {
      const list = await categoriesOf(client, job.tenantId);
      const named = categoriesNamed(list, context.category.name);
      if (named.length > 1) {
        return { outcome: 'skipped', message: `In HelloCash gibt es ${named.length} Kategorien „${context.category.name}“. Bitte im Abgleich selbst zuordnen.`, detail: { action: 'unclear' } };
      }
      if (named.length === 1) {
        const linked = await store.recordCategory(job.tenantId, context.category.id, String(named[0].id), named[0].name);
        return { outcome: 'succeeded', message: `Mit der HelloCash-Kategorie „${named[0].name}“ verknüpft.`, detail: { action: 'linked', externalId: linked } };
      }
      stage.scope = 'article_categories:write';
      const created = await client.createCategory(context.category.name.trim().slice(0, 80));
      list.push(created);
      const linked = await store.recordCategory(job.tenantId, context.category.id, String(created.id), created.name);
      return { outcome: 'succeeded', message: 'In HelloCash angelegt.', detail: { action: 'created', externalId: linked } };
    } catch (error) {
      return bulkError(job, error, stage.scope);
    }
  }

  // article.create: the product's article. Found by article number or EAN: linked. A same-named or unclear one: left
  // to a human. None: created with our values and linked as it is.
  async function createArticle(job: ClaimedJob): Promise<JobResult> {
    const actor = starter(job);
    if (!job.subjectId || !actor) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Produkt.' };
    const context = await store.articleContext(job.tenantId, job.subjectId);
    if (!context.product) return { outcome: 'skipped', message: 'Das Produkt gibt es nicht mehr.', detail: { action: 'gone' } };
    if (context.mapping) return { outcome: 'skipped', message: 'Das Produkt ist schon verknüpft.', detail: { action: 'already_linked', externalId: context.mapping.externalId } };
    if (context.product.isArchived) return { outcome: 'skipped', message: 'Das Produkt ist archiviert. Nicht in HelloCash angelegt.', detail: { action: 'archived' } };
    if (context.category && !context.categoryExternalId && context.categoryJobOpen) {
      return { outcome: 'deferred', errorCode: 'waiting_for_category', message: 'Wartet, bis die Kategorie in HelloCash angelegt ist.', retryAfterSeconds: 5 };
    }
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const stage = { scope: 'articles:read' };
    let created: HelloCashArticle | null = null;
    try {
      const categoryExternalId = context.category ? context.categoryExternalId ?? await ensureCategory(client, job.tenantId, context.category, stage) : null;
      stage.scope = 'articles:read';
      const list = await articlesOf(client, job.tenantId);
      const existing = existingArticle(context.product, list, context.linkedExternalIds ?? []);
      if (existing?.kind === 'match') {
        return await linkFound(job, context, client, String(existing.article.id), categoryExternalId, MATCH_LABELS[existing.reason], actor, stage);
      }
      if (existing) {
        return { outcome: 'skipped', message: `In HelloCash gibt es schon „${existing.article.name}“. Nicht angelegt; bitte im Abgleich selbst zuordnen.`,
          detail: { action: 'unclear', externalId: String(existing.article.id) } };
      }
      stage.scope = 'articles:write';
      created = await client.createArticle(articleCreate(context.product, categoryExternalId ?? null));
      list.push(summaryOf(created));
      await store.linkArticle(job.tenantId, job.subjectId, {
        externalId: String(created.id), code: created.code.slice(0, 64), remote: articleState(created), remoteUpdatedAt: created.updatedAt, direction: 'none', ...actor });
      if (context.product.comingSoon && created.status === 'inactive') {
        await store.recordArticle(job.tenantId, job.subjectId, String(created.id), 'synced',
          { baseline: articleState(created), remoteUpdatedAt: created.updatedAt, comingSoonInactive: true });
      }
      return { outcome: 'succeeded', message: 'In HelloCash angelegt und verknüpft.', detail: { action: 'created', externalId: String(created.id) } };
    } catch (error) {
      const result = await bulkError(job, error, stage.scope);
      // Created but not linked: the next attempt finds the article by name (or number) instead of creating it again.
      return created && result.outcome === 'failed'
        ? { ...result, message: `Der Artikel wurde in HelloCash angelegt (ID ${created.id}), aber nicht verknüpft: ${result.message} Bitte im Abgleich zuordnen.` }
        : result;
    }
  }

  // article.link: links the article the bulk link found by article number or EAN.
  async function linkArticle(job: ClaimedJob): Promise<JobResult> {
    const actor = starter(job);
    const externalId = String(job.payload.externalId ?? '');
    const reason = job.payload.reason === 'ean' ? 'ean' : 'sku';
    if (!job.subjectId || !actor || !/^[0-9]{1,20}$/.test(externalId)) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Produkt oder Artikel.' };
    const context = await store.articleContext(job.tenantId, job.subjectId);
    if (!context.product) return { outcome: 'skipped', message: 'Das Produkt gibt es nicht mehr.', detail: { action: 'gone' } };
    if (context.mapping) return { outcome: 'skipped', message: 'Das Produkt ist schon verknüpft.', detail: { action: 'already_linked', externalId: context.mapping.externalId } };
    if (context.linkedExternalIds?.includes(externalId)) return { outcome: 'skipped', message: REFUSALS.conflict, detail: { action: 'unclear', externalId } };
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const stage = { scope: 'articles:read' };
    try {
      return await linkFound(job, context, client, externalId, context.categoryExternalId ?? undefined, MATCH_LABELS[reason], actor, stage);
    } catch (error) {
      if (error instanceof HelloCashError && error.kind === 'not_found') {
        return { outcome: 'failed', errorCode: 'remote_missing', message: 'Diesen Artikel gibt es in HelloCash nicht mehr. Bitte neu einlesen.' };
      }
      return bulkError(job, error, stage.scope);
    }
  }

  async function pushArticle(job: ClaimedJob): Promise<JobResult> {
    if (!job.subjectId) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Produkt.' };
    const context = await store.articleContext(job.tenantId, job.subjectId);
    if (!context.product || !context.mapping) return { outcome: 'skipped', message: 'Das Produkt ist gelöscht oder nicht mehr verknüpft.' };
    if (context.mapping.syncStatus === 'deviation') return { outcome: 'held', errorCode: 'deviation', message: DEVIATION_MESSAGE };
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const externalId = context.mapping.externalId;
    const stage = { scope: 'articles:read' };
    try {
      const categoryExternalId = context.category
        ? context.categoryExternalId ?? await ensureCategory(client, job.tenantId, context.category, stage) ?? undefined
        : undefined;
      const desired = desiredState(context.product, categoryExternalId);
      stage.scope = 'articles:read';
      const current = await client.getArticle(externalId);
      const remote = articleState(current);
      const change = articleUpdate(desired, remote);
      const metadata = context.mapping.metadata ?? {};
      const marker = metadata.comingSoonInactive;
      const untouchedSinceComingSoon = remote.status === 'inactive' && !!marker?.baseline && !!marker.remoteUpdatedAt
        && !!current.updatedAt && Date.parse(marker.remoteUpdatedAt) === Date.parse(current.updatedAt) && !changedFields(marker.baseline, remote).length;
      if (!change) {
        await store.recordArticle(job.tenantId, job.subjectId, externalId, 'synced', {
          baseline: remote, remoteUpdatedAt: current.updatedAt, ...(context.product.comingSoon && untouchedSinceComingSoon ? { comingSoonInactive: true } : {}) });
        return { outcome: 'skipped', message: 'HelloCash ist bereits auf diesem Stand.' };
      }
      const changed = deviationFields(metadata.baseline, metadata.remoteUpdatedAt, remote, current.updatedAt).filter(f => f in desired);
      // Inactive in HelloCash and not approved for reactivation: held, even when the baseline already holds the
      // inactive state (a change HelloCash made without a new updated_at, or a state accepted earlier).
      const inactive = reactivates(desired, remote) && metadata.reactivate !== true && !untouchedSinceComingSoon;
      const fields = inactive ? STATE_FIELDS.filter(f => f === 'status' || changed.includes(f)) : changed;
      if (fields.length) {
        await store.recordArticle(job.tenantId, job.subjectId, externalId, 'deviation', {
          deviation: { detectedAt: new Date().toISOString(), remoteUpdatedAt: current.updatedAt, remote, fields, ...(inactive ? { origin: 'inactive' as const } : {}) } });
        return { outcome: 'held', errorCode: 'deviation', message: inactive ? INACTIVE_MESSAGE : DEVIATION_MESSAGE, detail: { fields } };
      }
      stage.scope = 'articles:write';
      const updated = await client.updateArticle(externalId, change);
      const comingSoonInactive = context.product.comingSoon && (change.status === 'inactive' || untouchedSinceComingSoon) && updated.status === 'inactive';
      await store.recordArticle(job.tenantId, job.subjectId, externalId, 'synced', {
        baseline: articleState(updated), remoteUpdatedAt: updated.updatedAt, ...(comingSoonInactive ? { comingSoonInactive: true } : {}) });
      return { outcome: 'succeeded', message: 'An HelloCash übertragen.', detail: { externalId, fields: changedFields(desired, remote) } };
    } catch (error) {
      if (error instanceof HelloCashError && error.kind === 'unauthorized') await store.tokenRejected(job.tenantId);
      const result = jobErrorResult(job, error, stage.scope);
      if (result.outcome === 'failed' || (result.outcome === 'retry' && job.attempts >= job.maxAttempts)) {
        const reason = error instanceof HelloCashError && error.kind === 'not_found' ? ARTICLE_MISSING : result.message!;
        await store.recordArticle(job.tenantId, job.subjectId, externalId, 'error', { error: reason });
      }
      return result;
    }
  }

  async function deactivateArticle(job: ClaimedJob): Promise<JobResult> {
    const externalId = String(job.payload.externalId ?? '');
    if (!/^[0-9]{1,20}$/.test(externalId)) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne HelloCash-Artikel.' };
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    let scope = 'articles:read';
    try {
      const current = await client.getArticle(externalId);
      if (current.status === 'inactive') return { outcome: 'skipped', message: 'Der Artikel ist in HelloCash bereits inaktiv.' };
      scope = 'articles:write';
      await client.updateArticle(externalId, { status: 'inactive' });
      return { outcome: 'succeeded', message: 'Artikel in HelloCash auf inaktiv gesetzt.', detail: { externalId } };
    } catch (error) {
      if (error instanceof HelloCashError && error.kind === 'not_found') return { outcome: 'skipped', message: 'Den Artikel gibt es in HelloCash nicht mehr.' };
      if (error instanceof HelloCashError && error.kind === 'unauthorized') await store.tokenRejected(job.tenantId);
      return jobErrorResult(job, error, scope);
    }
  }

  return {
    'article.push': pushArticle, 'article.deactivate': deactivateArticle,
    'category.create': createCategory, 'article.create': createArticle, 'article.link': linkArticle,
  };
}

export interface DueMapping {
  tenantId: string;
  productId: string;
  externalId: string;
  baseline: ArticleState | null;
  remoteUpdatedAt: string | null;
  // Whether our product has a category (otherwise HelloCash's category is not ours to watch).
  managesCategory: boolean;
}

// The periodic check of linked articles nobody pushed recently: an article whose updated_at moved and whose values
// in our fields differ from the baseline becomes a deviation; otherwise the check time and baseline are refreshed.
// Each result is recorded only while the link still holds the state read here (a push meanwhile wins).
// A rejected token or a rate limit stops the tenant for this run; other errors leave the link for the next run.
export async function checkDeviations({ clientFor, store, due, deadline }: { clientFor: ClientFor; store: HelloCashSyncStore; due: DueMapping[]; deadline?: number }) {
  const result = { checked: 0, deviations: 0, errors: 0 };
  const stopped = new Set<string>();
  const clients = new Map<string, HelloCashClient | null>();
  for (const item of due) {
    if (stopped.has(item.tenantId) || (deadline !== undefined && Date.now() >= deadline)) continue;
    if (!clients.has(item.tenantId)) clients.set(item.tenantId, await clientFor(item.tenantId));
    const client = clients.get(item.tenantId);
    if (!client) { stopped.add(item.tenantId); continue; }
    const expected: CheckedState = { baseline: item.baseline, remoteUpdatedAt: item.remoteUpdatedAt };
    try {
      const current = await client.getArticle(item.externalId);
      const remote = articleState(current);
      const fields = deviationFields(item.baseline, item.remoteUpdatedAt, remote, current.updatedAt).filter(f => item.managesCategory || f !== 'categoryId');
      if (fields.length) {
        const recorded = await store.recordArticle(item.tenantId, item.productId, item.externalId, 'deviation', {
          deviation: { detectedAt: new Date().toISOString(), remoteUpdatedAt: current.updatedAt, remote, fields }, expected });
        if (recorded) result.deviations++;
      } else {
        await store.recordArticle(item.tenantId, item.productId, item.externalId, 'checked', { baseline: remote, remoteUpdatedAt: current.updatedAt, expected });
      }
      result.checked++;
    } catch (error) {
      result.errors++;
      if (!(error instanceof HelloCashError)) continue;
      if (error.kind === 'unauthorized') { await store.tokenRejected(item.tenantId); stopped.add(item.tenantId); }
      else if (error.kind === 'rate_limited' || error.kind === 'forbidden') stopped.add(item.tenantId);
      else if (error.kind === 'not_found') {
        await store.recordArticle(item.tenantId, item.productId, item.externalId, 'error', { error: ARTICLE_MISSING, expected });
      }
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Reconcile
// ---------------------------------------------------------------------------------------------
// A link as the reconcile compares it: our product with its category's HelloCash link, the baseline, and whether a
// push is open or stopped (then a difference is already on screen and nothing is queued).
export interface ReconcileLink {
  productId: string;
  externalId: string;
  syncStatus: string;
  baseline: ArticleState | null;
  remoteUpdatedAt: string | null;
  product: CatalogProduct;
  categoryExternalId: string | null;
  pushOpen: boolean;
  pushStopped: boolean;
}

export interface SnapshotItem { type: 'article' | 'category' | 'tax_rate'; id: string; data: Record<string, unknown> }

export interface ReconcileResult {
  articles: number;
  linked: number;
  missing: number;
  deviations: number;
  drift: number;
  checked: number;
}

export interface ReconcileStore {
  reconcileState(tenantId: string): Promise<ReconcileLink[]>;
  recordReconcile(tenantId: string, data: { items: SnapshotItem[]; missing: Array<{ productId: string; externalId: string }>; drift: string[]; result: ReconcileResult }): Promise<unknown>;
}

// The snapshot of a HelloCash catalog as the matching screen stores it (integration_remote_items).
export function snapshotItems(articles: HelloCashArticleSummary[], categories: HelloCashCategory[], taxRates: Array<{ id: number; taxRate: number; status: string; isDefault: boolean }>): SnapshotItem[] {
  return [
    ...articles.map(a => ({ type: 'article' as const, id: String(a.id), data: { name: a.name, code: a.code, ean: a.ean, grossCents: toCents(a.grossSellingPrice), taxRate: a.taxRate, status: a.status } })),
    ...categories.map(c => ({ type: 'category' as const, id: String(c.id), data: { name: c.name, status: c.status } })),
    ...taxRates.map(t => ({ type: 'tax_rate' as const, id: String(t.id), data: { taxRate: t.taxRate, status: t.status, isDefault: t.isDefault } })),
  ];
}

// Reads the tenant's whole HelloCash catalog and brings the admin's picture of it up to date, so admin and HelloCash
// stay on the same state without anybody clicking:
// * the snapshot for the matching screen is replaced (new articles show up as proposals);
// * a linked article that is gone from HelloCash (absent from the list and answered with 404) marks its link
//   'error', so the admin shows it;
// * a linked article whose name or status in the list moved away from the baseline is read in full and checked
//   with the deviation rule (the list carries no take-away price, rate or category; those are checked article by
//   article in the periodic check);
// * a linked product whose current values differ from the baseline without an open or stopped push gets a push
//   (our admin is the master; the push itself checks HelloCash first and never overwrites a change made there).
// Nothing in HelloCash is changed here. A rejected token, a rate limit or a missing scope ends the pass with that
// error (the caller logs it; the next run tries again).
export async function reconcileCatalog({ client, tenantId, store, reconcile, deadline }: {
  client: HelloCashClient; tenantId: string; store: HelloCashSyncStore; reconcile: ReconcileStore; deadline?: number;
}): Promise<ReconcileResult> {
  const articles = await client.listArticles('all');
  const categories = await client.listCategories('all');
  const taxRates = await client.listTaxRates().catch(error => {
    if (error instanceof HelloCashError && error.kind === 'forbidden') return [];
    throw error;
  });
  const links = await reconcile.reconcileState(tenantId);
  const listed = new Map(articles.map(a => [String(a.id), a]));
  const missing: Array<{ productId: string; externalId: string }> = [];
  const suspects: DueMapping[] = [];
  const drift: string[] = [];
  for (const link of links) {
    const article = listed.get(link.externalId);
    const due: DueMapping = { tenantId, productId: link.productId, externalId: link.externalId, baseline: link.baseline,
      remoteUpdatedAt: link.remoteUpdatedAt, managesCategory: Boolean(link.product.categoryId) };
    if (!article) {
      if (deadline !== undefined && Date.now() >= deadline) continue;
      try {
        await client.getArticle(link.externalId);
        if (link.syncStatus === 'synced') suspects.push(due);
      } catch (error) {
        if (error instanceof HelloCashError && error.kind === 'not_found') missing.push({ productId: link.productId, externalId: link.externalId });
        else throw error;
      }
      continue;
    }
    if (link.syncStatus === 'synced' && link.baseline && (article.name !== link.baseline.name || article.status !== link.baseline.status)) suspects.push(due);
    else if (link.syncStatus === 'synced' && !link.pushOpen && !link.pushStopped && driftFields(link.product, link.categoryExternalId, link.baseline).length) {
      drift.push(link.productId);
    }
  }
  const checks = await checkDeviations({ clientFor: async () => client, store, due: suspects, deadline });
  const result: ReconcileResult = { articles: articles.length, linked: links.length, missing: missing.length, deviations: checks.deviations, drift: drift.length, checked: checks.checked };
  await reconcile.recordReconcile(tenantId, { items: snapshotItems(articles, categories, taxRates), missing, drift, result });
  return result;
}
