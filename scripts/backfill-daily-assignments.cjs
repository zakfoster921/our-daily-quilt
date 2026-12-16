#!/usr/bin/env node
/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');

try {
  require('dotenv').config();
} catch (_) {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      let value = match[2];
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[match[1]] == null) process.env[match[1]] = value;
    }
  }
}

const admin = require('firebase-admin');
const { addDays, getAppDateKey, resolveStartDateKey } = require('./lib/app-date-key.cjs');
const { speakerCutoutUrlForPortrait } = require('./lib/speaker-cutout-portrait-match.cjs');
const {
  authorCooldownDays,
  authorFromAssignment,
  authorIsUsed,
  addUsedAuthor,
  usedAuthorKeysFromAssignments,
  buildLastUsedByAuthor,
  orderFillPool,
  takeNextSpacedQuote,
  sourceIdsFromAssignments,
  sourceIdsAlreadyUsed,
  takeNextQuotePreferringFresh
} = require('./lib/schedule-quote-pool.cjs');
const { spawn } = require('child_process');
const DAILY_QUOTE_CAMEL_FIELDS_TO_DELETE = [
  'artRecs',
  'artRecsType',
  'communityPrompt',
  'whatIf',
  'igCaption',
  'speakerImageUrl',
  'speakerCutoutUrl',
  'speakerCutoutSourceUrl',
  'speakerCutoutUpdatedAt',
  'speakerDates',
  'speakerBorn',
  'speakerDied',
  'speakerGuideLine',
  'speakerKeywords',
  'imageAttribution'
];

function camelCaseDeletePayload() {
  const deleteField = admin.firestore.FieldValue.delete();
  return Object.fromEntries(DAILY_QUOTE_CAMEL_FIELDS_TO_DELETE.map((key) => [key, deleteField]));
}

function requireDateArg(value, name) {
  const v = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    throw new Error(`${name} must be YYYY-MM-DD`);
  }
  return v;
}

function parseArgs(argv) {
  const args = {
    start: '',
    cadence: 1,
    window: 9,
    minCount: null,
    appendOnly: false,
    fillGapsOnly: false,
    dryRun: false,
    syncNotion: false
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--sync-notion') args.syncNotion = true;
    else if (a === '--append-only') args.appendOnly = true;
    else if (a === '--fill-gaps-only') args.fillGapsOnly = true;
    else if (a.startsWith('--start=')) args.start = a.slice('--start='.length);
    else if (a.startsWith('--cadence=')) args.cadence = Number(a.slice('--cadence='.length));
    else if (a.startsWith('--window=')) args.window = Number(a.slice('--window='.length));
    else if (a.startsWith('--min-count=')) args.minCount = Number(a.slice('--min-count='.length));
  }
  if (!args.start) throw new Error('Missing --start=YYYY-MM-DD, today, tomorrow, or opening');
  args.start = requireDateArg(resolveStartDateKey(args.start), '--start');
  if (!Number.isInteger(args.cadence) || args.cadence < 1) {
    throw new Error('--cadence must be an integer >= 1');
  }
  if (!Number.isInteger(args.window) || args.window < 1) {
    throw new Error('--window must be an integer >= 1');
  }
  if (args.minCount != null && (!Number.isInteger(args.minCount) || args.minCount < 1)) {
    throw new Error('--min-count must be an integer >= 1');
  }
  if (args.appendOnly && args.fillGapsOnly) {
    throw new Error('Use --append-only or --fill-gaps-only, not both');
  }
  return args;
}

function isDateKey(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim());
}

function artRecsSnapshotValue(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  try {
    return JSON.stringify(value);
  } catch (_) {
    return '';
  }
}

function assignmentPayloadForQuote(q, dateKey, assignedBy) {
  const artRecs = q.artRecs ?? q.art_recs ?? '';
  const artRecsType = String(q.artRecsType ?? q.art_recs_type ?? '').trim().toLowerCase();
  const smallAct = String(q.small_act ?? q.smallAct ?? '').trim();
  const watchFor = String(q.watch_for ?? '').trim();
  const goodDay = String(q.good_day ?? q.goodDay ?? '').trim();
  const roughDay = String(q.rough_day ?? q.roughDay ?? '').trim();
  return {
    dateKey,
    sourceId: q.sourceId || null,
    embeddedStableKey: null,
    textSnapshot: q.text.slice(0, 160),
    authorSnapshot: q.author.slice(0, 120),
    blessingSnapshot: q.blessing.slice(0, 240),
    communityPromptSnapshot: String(q.community_prompt ?? q.communityPrompt ?? '').slice(0, 500),
    smallActSnapshot: smallAct.slice(0, 240),
    watch_for_snapshot: watchFor.slice(0, 280),
    goodDaySnapshot: goodDay.slice(0, 240),
    roughDaySnapshot: roughDay.slice(0, 240),
    whatIfSnapshot: String(q.what_if ?? q.whatIf ?? '').slice(0, 240),
    artRecsSnapshot: artRecsSnapshotValue(artRecs).slice(0, 1200),
    artRecsTypeSnapshot: artRecsType.slice(0, 40),
    igCaptionSnapshot: q.igCaption.slice(0, 400),
    fortuneSnapshot: q.fortune.slice(0, 400),
    speakerImageUrlSnapshot: q.speakerImageUrl.slice(0, 500),
    speakerCutoutUrlSnapshot: speakerCutoutUrlForPortrait(q.speakerCutoutUrl, q.speakerImageUrl).slice(0, 500),
    speakerDatesSnapshot: q.speakerDates.slice(0, 120),
    speakerBornSnapshot: q.speakerBorn.slice(0, 80),
    speakerDiedSnapshot: q.speakerDied.slice(0, 80),
    speakerGuideLineSnapshot: q.speakerGuideLine.slice(0, 260),
    speakerKeywordsSnapshot: String(q.speakerKeywords ?? q.speaker_keywords ?? '').slice(0, 200),
    imageAttributionSnapshot: q.imageAttribution.slice(0, 260),
    submittedViaSnapshot: String(q.submittedVia ?? q.submitted_via ?? '').slice(0, 40),
    assignedAt: new Date().toISOString(),
    assignedBy
  };
}

function dailyQuotePayloadForQuote(q, dateKey, assignedBy, updatedAt) {
  const artRecs = q.artRecs ?? q.art_recs ?? '';
  const artRecsType = String(q.artRecsType ?? q.art_recs_type ?? '').trim().toLowerCase();
  const smallAct = String(q.small_act ?? q.smallAct ?? '').trim();
  const watchFor = String(q.watch_for ?? q.watchFor ?? '').trim();
  const goodDay = String(q.good_day ?? q.goodDay ?? '').trim();
  const roughDay = String(q.rough_day ?? q.roughDay ?? '').trim();
  return {
    ...camelCaseDeletePayload(),
    dateKey,
    text: q.text,
    quote: q.text,
    author: q.author,
    sourceId: q.sourceId || null,
    blessing: q.blessing || '',
    community_prompt: q.communityPrompt || q.community_prompt || '',
    what_if: q.whatIf || q.what_if || '',
    small_act: smallAct,
    watch_for: watchFor,
    good_day: goodDay,
    rough_day: roughDay,
    art_recs: artRecs,
    art_recs_type: artRecsType,
    ig_caption: q.igCaption || q.ig_caption || '',
    fortune: q.fortune || '',
    speaker_image_url: q.speakerImageUrl || '',
    speaker_cutout_url: speakerCutoutUrlForPortrait(q.speakerCutoutUrl, q.speakerImageUrl) || '',
    speaker_dates: q.speakerDates || '',
    speaker_born: q.speakerBorn || '',
    speaker_died: q.speakerDied || '',
    speaker_guide_line: q.speakerGuideLine || '',
    speaker_keywords: String(q.speakerKeywords ?? q.speaker_keywords ?? '').trim(),
    image_attribution: q.imageAttribution || '',
    submitted_via: String(q.submittedVia ?? q.submitted_via ?? '').trim(),
    assignedBy,
    assignedAt: updatedAt,
    updatedAt
  };
}

function firstOpenDateAfter(dateKey, assignedDateKeys) {
  let next = addDays(dateKey, 1);
  while (assignedDateKeys.has(next)) next = addDays(next, 1);
  return next;
}

const SCHEDULER_OWNED_SOURCES = new Set([
  'approved-app-submission-append-scheduler',
  'approved-app-submission-swap-scheduler',
  'near-term-gap-fill-scheduler',
  'rolling-7-day-scheduler',
  'rolling-append-scheduler'
]);

function isSchedulerOwnedAssignment(row, quoteBySourceId) {
  const assignedBy = String(row?.data?.assignedBy || '').trim();
  if (!SCHEDULER_OWNED_SOURCES.has(assignedBy)) return false;
  const sourceId = String(row?.data?.sourceId || '').trim();
  if (!sourceId) return true;
  const quote = quoteBySourceId.get(sourceId);
  const scheduleSource = String(quote?.scheduleSource || '').trim();
  return !scheduleSource || SCHEDULER_OWNED_SOURCES.has(scheduleSource);
}

function isCommunitySubmittedQuote(q) {
  if (String(q?.submittedVia || '').trim().toLowerCase() === 'app') return true;
  if (String(q?.submittedBy || '').trim()) return true;
  if (String(q?.submittedAt || '').trim()) return true;
  return false;
}

function compareSchedulingPoolQuotes(a, b) {
  const aCommunity = isCommunitySubmittedQuote(a);
  const bCommunity = isCommunitySubmittedQuote(b);
  if (aCommunity !== bCommunity) return aCommunity ? -1 : 1;
  if (aCommunity && bCommunity) {
    const aPriority = a.schedulePriorityAt || a.submittedAt || '';
    const bPriority = b.schedulePriorityAt || b.submittedAt || '';
    if (aPriority !== bPriority) return aPriority.localeCompare(bPriority);
    const aSubmitted = a.submittedAt || '';
    const bSubmitted = b.submittedAt || '';
    if (aSubmitted !== bSubmitted) return aSubmitted.localeCompare(bSubmitted);
  }
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.sourceId.localeCompare(b.sourceId);
}

function commitBatchIfNeeded(db, state, threshold = 450) {
  if (state.ops < threshold) return Promise.resolve();
  const batch = state.batch;
  state.batch = db.batch();
  state.ops = 0;
  return batch.commit();
}

function initFirestore() {
  if (admin.apps.length) return admin.firestore();
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON) {
    const sa = JSON.parse(process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON);
    admin.initializeApp({
      credential: admin.credential.cert(sa),
      projectId: sa.project_id || process.env.FIREBASE_PROJECT_ID
    });
  } else {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    if (!projectId) {
      throw new Error(
        'Missing GOOGLE_APPLICATION_CREDENTIALS_JSON or FIREBASE_PROJECT_ID (load .env from project root)'
      );
    }
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId
    });
  }
  return admin.firestore();
}

function runNodeScript(scriptPath) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [scriptPath], {
      stdio: 'inherit',
      env: process.env
    });
    child.on('close', (code) => resolve(code || 0));
  });
}

async function main() {
  const opts = parseArgs(process.argv);
  const db = initFirestore();
  const quotesCollection = process.env.FIRESTORE_QUOTES_COLLECTION || 'quotes';
  const assignmentsCollection = process.env.FIRESTORE_ASSIGNMENTS_COLLECTION || 'dailyQuoteAssignments';
  const windowDates = Array.from({ length: opts.window }, (_, idx) => addDays(opts.start, idx * opts.cadence));
  const windowEnd = windowDates[windowDates.length - 1];
  const appTodayKey = getAppDateKey();
  const protectTodayFromAppSubmissions = opts.start === appTodayKey;
  const firstAppSubmissionInsertIndex = protectTodayFromAppSubmissions ? Math.min(1, Math.max(0, opts.window - 1)) : 0;

  const snap = await db.collection(quotesCollection).get();
  const notionQuotes = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data() || {};
    if (d.source !== 'notion') return;
    if (d.notionPageRemoved === true) return;
    const approved =
      typeof d.approved === 'boolean'
        ? d.approved
        : typeof d.active === 'boolean'
          ? d.active
          : String(d.approved ?? d.active ?? '').trim().toLowerCase() !== 'false';
    if (!approved) return;
    const text = String(d.text || '').trim();
    const author = String(d.author || '').trim();
    if (!text || !author) return;
    notionQuotes.push({
      sourceId: String(d.sourceId || docSnap.id).trim(),
      sortOrder: Number.isFinite(d.sortOrder) ? d.sortOrder : Number.MAX_SAFE_INTEGER,
      text,
      author,
      blessing: String(d.blessing ?? d.dailyBlessing ?? d.daily_blessing ?? '').trim(),
      communityPrompt: String(d.communityPrompt ?? d.community_prompt ?? '').trim(),
      whatIf: String(d.whatIf ?? d.what_if ?? '').trim(),
      what_if: String(d.what_if ?? d.whatIf ?? '').trim(),
      watch_for: String(d.watch_for ?? '').trim(),
      small_act: String(d.small_act ?? d.smallAct ?? '').trim(),
      good_day: String(d.good_day ?? d.goodDay ?? '').trim(),
      rough_day: String(d.rough_day ?? d.roughDay ?? '').trim(),
      artRecs: d.artRecs ?? d.art_recs ?? '',
      art_recs: d.art_recs ?? d.artRecs ?? '',
      artRecsType: String(d.artRecsType ?? d.art_recs_type ?? '').trim().toLowerCase(),
      art_recs_type: String(d.art_recs_type ?? d.artRecsType ?? '').trim().toLowerCase(),
      igCaption: String(d.igCaption ?? d.ig_caption ?? '').trim(),
      fortune: String(d.fortune ?? d.Fortune ?? '').trim(),
      speakerImageUrl: String(d.speakerImageUrl ?? d.speaker_image_url ?? '').trim(),
      speakerCutoutUrl: String(d.speakerCutoutUrl ?? d.speaker_cutout_url ?? '').trim(),
      speakerDates: String(d.speakerDates ?? d.speaker_dates ?? '').trim(),
      speakerBorn: String(d.speakerBorn ?? d.speaker_born ?? '').trim(),
      speakerDied: String(d.speakerDied ?? d.speaker_died ?? '').trim(),
      speakerGuideLine: String(d.speakerGuideLine ?? d.speaker_guide_line ?? '').trim(),
      speakerKeywords: String(d.speakerKeywords ?? d.speaker_keywords ?? '').trim(),
      imageAttribution: String(d.imageAttribution ?? d.image_attribution ?? '').trim(),
      submittedAt: String(d.submittedAt || '').trim(),
      submittedVia: String(d.submittedVia || d.submitted_via || '').trim(),
      submittedBy: String(d.submittedBy || d.submitted_by || '').trim(),
      dateScheduled: String(d.dateScheduled || d.date_scheduled || '').trim(),
      lastUsedDate: String(d.lastUsedDate || d.last_used_date || '').trim(),
      scheduleSource: String(d.scheduleSource || '').trim(),
      schedulePriorityAt: String(d.schedulePriorityAt || '').trim()
    });
  });

  notionQuotes.sort(compareSchedulingPoolQuotes);

  if (!notionQuotes.length) {
    throw new Error('No Notion-backed quotes found in Firestore');
  }

  const quoteBySourceId = new Map(notionQuotes.map((q) => [q.sourceId, q]));
  const assignmentsSnap = await db.collection(assignmentsCollection).get();
  const cooldownDays = authorCooldownDays();
  const lookbackStart = addDays(opts.start, -cooldownDays);
  const futureAssignments = [];
  const recentAssignments = [];
  assignmentsSnap.forEach((docSnap) => {
    if (!isDateKey(docSnap.id)) return;
    const row = { dateKey: docSnap.id, data: docSnap.data() || {} };
    if (docSnap.id >= lookbackStart) recentAssignments.push(row);
    if (docSnap.id >= opts.start) futureAssignments.push(row);
  });
  futureAssignments.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  recentAssignments.sort((a, b) => a.dateKey.localeCompare(b.dateKey));
  const lastUsedByAuthor = buildLastUsedByAuthor(recentAssignments, notionQuotes, quoteBySourceId);

  if (opts.fillGapsOnly) {
    const GAP_FILL_ASSIGNED_BY = 'near-term-gap-fill-scheduler';
    const explicitDateToSourceId = new Map();
    for (const q of notionQuotes) {
      if (!isDateKey(q.dateScheduled)) continue;
      if (q.dateScheduled < opts.start || q.dateScheduled > windowEnd) continue;
      if (
        protectTodayFromAppSubmissions &&
        q.dateScheduled === opts.start &&
        q.submittedVia.toLowerCase() === 'app'
      ) {
        continue;
      }
      if (!explicitDateToSourceId.has(q.dateScheduled)) {
        explicitDateToSourceId.set(q.dateScheduled, q.sourceId);
      }
    }

    const assignmentByDate = new Map(futureAssignments.map((row) => [row.dateKey, row]));
    const gapDates = windowDates.filter(
      (dateKey) => !assignmentByDate.has(dateKey) && !explicitDateToSourceId.has(dateKey)
    );

    // Occupied slots in the near window — do not steal quotes pinned on these days.
    const usedSourceIds = new Set();
    for (const dateKey of windowDates) {
      const explicitSid = explicitDateToSourceId.get(dateKey);
      if (explicitSid) usedSourceIds.add(explicitSid);
      const row = assignmentByDate.get(dateKey);
      const sid = String(row?.data?.sourceId || '').trim();
      if (sid) usedSourceIds.add(sid);
    }

    const pinnedElsewhereInWindow = new Set();
    for (const q of notionQuotes) {
      if (!isDateKey(q.dateScheduled)) continue;
      if (!windowDates.includes(q.dateScheduled)) continue;
      if (usedSourceIds.has(q.sourceId)) continue;
      pinnedElsewhereInWindow.add(q.sourceId);
    }

    const seenWindowAuthors = new Set();
    const duplicateDates = [];
    for (const dateKey of windowDates) {
      const explicitSid = explicitDateToSourceId.get(dateKey);
      const row = assignmentByDate.get(dateKey);
      const sid = explicitSid || String(row?.data?.sourceId || '').trim();
      if (!sid) continue;
      const author = quoteBySourceId.get(sid)?.author || authorFromAssignment(row, quoteBySourceId);
      const canReplace = dateKey !== opts.start;
      if (authorIsUsed(author, seenWindowAuthors) && canReplace) {
        duplicateDates.push(dateKey);
        continue;
      }
      addUsedAuthor(seenWindowAuthors, author);
    }

    const replaceDateKeys = new Set(duplicateDates);
    const datesToFill = [...new Set([...gapDates, ...duplicateDates])].sort();

    const fillQueue = orderFillPool(
      notionQuotes.filter((q) => {
        if (usedSourceIds.has(q.sourceId)) return false;
        if (pinnedElsewhereInWindow.has(q.sourceId)) return false;
        if (isDateKey(q.dateScheduled) && q.dateScheduled < opts.start) return false;
        if (protectTodayFromAppSubmissions && q.submittedVia.toLowerCase() === 'app') return false;
        return true;
      }),
      isCommunitySubmittedQuote
    );

    const keptWindowRows = windowDates
      .filter((dateKey) => !replaceDateKeys.has(dateKey) && assignmentByDate.has(dateKey))
      .map((dateKey) => assignmentByDate.get(dateKey));
    const pastRows = recentAssignments.filter((row) => row.dateKey < opts.start);
    const usedAuthors = usedAuthorKeysFromAssignments([...pastRows, ...keptWindowRows], quoteBySourceId);
    for (const dateKey of windowDates) {
      if (replaceDateKeys.has(dateKey) || assignmentByDate.has(dateKey)) continue;
      const sid = explicitDateToSourceId.get(dateKey);
      const quote = sid ? quoteBySourceId.get(sid) : null;
      if (quote) addUsedAuthor(usedAuthors, quote.author);
    }

    const avoidSourceIds = sourceIdsAlreadyUsed([...futureAssignments, ...recentAssignments], notionQuotes);
    const scheduled = [];
    for (const dateKey of datesToFill) {
      const quote = takeNextQuotePreferringFresh(fillQueue, avoidSourceIds, usedAuthors, lastUsedByAuthor, seenWindowAuthors);
      if (!quote) break;
      usedSourceIds.add(quote.sourceId);
      addUsedAuthor(usedAuthors, quote.author);
      addUsedAuthor(seenWindowAuthors, quote.author);
      const replacedRow = replaceDateKeys.has(dateKey) ? assignmentByDate.get(dateKey) : null;
      scheduled.push({
        dateKey,
        quote,
        previousDateScheduled: isDateKey(quote.dateScheduled) ? quote.dateScheduled : '',
        replacedSourceId: String(replacedRow?.data?.sourceId || '').trim(),
        payload: assignmentPayloadForQuote(quote, dateKey, GAP_FILL_ASSIGNED_BY)
      });
    }

    if (opts.dryRun) {
      console.log(
        `[backfill] dry-run fill-gaps-only gaps=${gapDates.length} authorRepeats=${duplicateDates.length} filling=${scheduled.length} start=${opts.start} windowEnd=${windowEnd} authorCooldownDays=${cooldownDays}`
      );
      if (datesToFill.length && !scheduled.length) {
        console.log('[backfill] fill-gaps-only: no unscheduled quotes available for empty slots');
      }
      scheduled.forEach((row) => {
        const from = row.previousDateScheduled ? ` (was ${row.previousDateScheduled})` : '';
        const repeat = row.replacedSourceId ? ' [replace repeat author]' : '';
        console.log(`  ${row.dateKey} -> ${row.payload.textSnapshot} — ${row.payload.authorSnapshot}${from}${repeat}`);
      });
      return;
    }

    if (!scheduled.length) {
      console.log(
        `[backfill] fill-gaps-only no-op gaps=${gapDates.length} authorRepeats=${duplicateDates.length} filled=0 (${assignmentsCollection} / ${quotesCollection}, start=${opts.start}, window=${opts.window})`
      );
      return;
    }

    const batchState = { batch: db.batch(), ops: 0 };
    let writes = 0;
    let quoteWrites = 0;
    let clearedOldSlots = 0;
    const updatedAt = new Date().toISOString();
    for (const row of scheduled) {
      batchState.batch.set(db.collection(assignmentsCollection).doc(row.dateKey), row.payload, { merge: true });
      batchState.ops += 1;
      writes += 1;

      batchState.batch.set(
        db.collection(quotesCollection).doc(row.dateKey),
        dailyQuotePayloadForQuote(row.quote, row.dateKey, row.payload.assignedBy, updatedAt),
        { merge: true }
      );
      batchState.ops += 1;

      const sid = String(row.quote.sourceId || '').trim();
      if (sid) {
        batchState.batch.set(
          db.collection(quotesCollection).doc(sid),
          {
            dateScheduled: row.dateKey,
            date_scheduled: row.dateKey,
            scheduleUpdatedAt: updatedAt,
            scheduleSource: GAP_FILL_ASSIGNED_BY
          },
          { merge: true }
        );
        batchState.ops += 1;
        quoteWrites += 1;
      }

      const oldDate = row.previousDateScheduled;
      if (oldDate && oldDate !== row.dateKey) {
        const oldRow = assignmentByDate.get(oldDate);
        const oldSid = String(oldRow?.data?.sourceId || '').trim();
        if (oldSid && oldSid === sid) {
          batchState.batch.delete(db.collection(assignmentsCollection).doc(oldDate));
          batchState.ops += 1;
          batchState.batch.delete(db.collection(quotesCollection).doc(oldDate));
          batchState.ops += 1;
          clearedOldSlots += 1;
        }
      }

      const replacedSid = String(row.replacedSourceId || '').trim();
      if (replacedSid && replacedSid !== sid) {
        const deleteField = admin.firestore.FieldValue.delete();
        batchState.batch.set(
          db.collection(quotesCollection).doc(replacedSid),
          {
            dateScheduled: deleteField,
            date_scheduled: deleteField,
            scheduleUpdatedAt: updatedAt,
            scheduleSource: deleteField,
            notionDateClearPending: true
          },
          { merge: true }
        );
        batchState.ops += 1;
      }

      await commitBatchIfNeeded(db, batchState);
    }

    if (batchState.ops > 0) await batchState.batch.commit();
    console.log(
      `[backfill] fill-gaps-only wrote ${writes} assignments + ${quoteWrites} quote date fields, cleared ${clearedOldSlots} vacated slots for ${scheduled.length}/${datesToFill.length} days (${assignmentsCollection} / ${quotesCollection}, start=${opts.start}, window=${opts.window})`
    );

    if (opts.syncNotion) {
      const code = await runNodeScript('scripts/sync-usage-firestore-to-notion.cjs');
      if (code !== 0) {
        throw new Error(`sync-usage-firestore-to-notion.cjs failed with exit code ${code}`);
      }
      console.log('[backfill] synced date_scheduled back to Notion');
    }
    return;
  }

  if (opts.appendOnly) {
    const assignedDateKeys = new Set(futureAssignments.map((row) => row.dateKey));
    const usedSourceIds = new Set(
      futureAssignments
        .map((row) => String(row.data.sourceId || '').trim())
        .filter(Boolean)
    );
    const windowAssignments = futureAssignments.filter((row) => row.dateKey <= windowEnd);
    const pruneAssignments = futureAssignments.filter(
      (row) => row.dateKey > windowEnd && isSchedulerOwnedAssignment(row, quoteBySourceId)
    );
    const targetCount = opts.minCount || opts.window;
    const appendCount = Math.max(0, targetCount - windowAssignments.length);
    const lastDate =
      windowAssignments.length > 0
        ? windowAssignments[windowAssignments.length - 1].dateKey
        : addDays(opts.start, -1);

    const fillQueue = orderFillPool(
      notionQuotes.filter((q) => {
        if (usedSourceIds.has(q.sourceId)) return false;
        if (isDateKey(q.dateScheduled) && q.dateScheduled < opts.start) return false;
        return true;
      }),
      isCommunitySubmittedQuote
    );
    const usedAuthors = usedAuthorKeysFromAssignments(
      recentAssignments.filter((row) => row.dateKey <= (windowAssignments[windowAssignments.length - 1]?.dateKey || opts.start)),
      quoteBySourceId
    );
    const windowAuthors = usedAuthorKeysFromAssignments(windowAssignments, quoteBySourceId);

    const avoidSourceIds = sourceIdsAlreadyUsed([...futureAssignments, ...recentAssignments], notionQuotes);
    const scheduled = [];
    let cursorDate = lastDate;
    while (scheduled.length < appendCount && fillQueue.length) {
      const quote = takeNextQuotePreferringFresh(fillQueue, avoidSourceIds, usedAuthors, lastUsedByAuthor, windowAuthors);
      if (!quote) break;
      const dateKey = firstOpenDateAfter(cursorDate, assignedDateKeys);
      if (dateKey > windowEnd) break;
      assignedDateKeys.add(dateKey);
      usedSourceIds.add(quote.sourceId);
      addUsedAuthor(usedAuthors, quote.author);
      addUsedAuthor(windowAuthors, quote.author);
      cursorDate = dateKey;
      scheduled.push({
        dateKey,
        quote,
        payload: assignmentPayloadForQuote(quote, dateKey, 'rolling-append-scheduler')
      });
    }

    if (opts.dryRun) {
      console.log(
        `[backfill] dry-run append-only existing=${windowAssignments.length} target=${targetCount} appending=${scheduled.length} pruning=${pruneAssignments.length} start=${opts.start} authorCooldownDays=${cooldownDays}`
      );
      console.log('[backfill] appended assignments:');
      scheduled.forEach((row) => {
        console.log(`  ${row.dateKey} -> ${row.payload.textSnapshot} — ${row.payload.authorSnapshot}`);
      });
      if (pruneAssignments.length) {
        console.log('[backfill] scheduler-owned assignments to prune:');
        pruneAssignments.forEach((row) => {
          console.log(`  ${row.dateKey} -> ${String(row.data?.sourceId || '').trim() || '(no sourceId)'}`);
        });
      }
      return;
    }

    if (!scheduled.length && !pruneAssignments.length) {
      console.log(
        `[backfill] append-only no-op existing=${windowAssignments.length} target=${targetCount} (${assignmentsCollection} / ${quotesCollection}, start=${opts.start})`
      );
      return;
    }

    const batchState = { batch: db.batch(), ops: 0 };
    let writes = 0;
    let quoteWrites = 0;
    let pruned = 0;
    const updatedAt = new Date().toISOString();
    for (const row of scheduled) {
      batchState.batch.set(db.collection(assignmentsCollection).doc(row.dateKey), row.payload, { merge: true });
      batchState.ops += 1;
      writes += 1;

      batchState.batch.set(
        db.collection(quotesCollection).doc(row.dateKey),
        dailyQuotePayloadForQuote(row.quote, row.dateKey, row.payload.assignedBy, updatedAt),
        { merge: true }
      );
      batchState.ops += 1;

      const sid = String(row.quote.sourceId || '').trim();
      if (sid) {
        batchState.batch.set(
          db.collection(quotesCollection).doc(sid),
          {
            dateScheduled: row.dateKey,
            date_scheduled: row.dateKey,
            scheduleUpdatedAt: updatedAt,
            scheduleSource: 'rolling-append-scheduler'
          },
          { merge: true }
        );
        batchState.ops += 1;
        quoteWrites += 1;
      }

      await commitBatchIfNeeded(db, batchState);
    }

    const deleteField = admin.firestore.FieldValue.delete();
    for (const row of pruneAssignments) {
      batchState.batch.delete(db.collection(assignmentsCollection).doc(row.dateKey));
      batchState.ops += 1;
      batchState.batch.delete(db.collection(quotesCollection).doc(row.dateKey));
      batchState.ops += 1;
      const sid = String(row.data?.sourceId || '').trim();
      if (sid) {
        batchState.batch.set(
          db.collection(quotesCollection).doc(sid),
          {
            dateScheduled: deleteField,
            date_scheduled: deleteField,
            scheduleUpdatedAt: updatedAt,
            scheduleSource: deleteField,
            notionDateClearPending: true
          },
          { merge: true }
        );
        batchState.ops += 1;
      }
      pruned += 1;
      await commitBatchIfNeeded(db, batchState);
    }

    if (batchState.ops > 0) await batchState.batch.commit();
    console.log(
      `[backfill] append-only wrote ${writes} assignments + ${quoteWrites} quote date fields, pruned ${pruned} scheduler-owned tail assignments, preserved ${futureAssignments.length - pruned} existing assignments (${assignmentsCollection} / ${quotesCollection}, start=${opts.start}, target=${targetCount})`
    );

    if (opts.syncNotion) {
      const code = await runNodeScript('scripts/sync-usage-firestore-to-notion.cjs');
      if (code !== 0) {
        throw new Error(`sync-usage-firestore-to-notion.cjs failed with exit code ${code}`);
      }
      console.log('[backfill] synced date_scheduled back to Notion');
    }
    return;
  }

  const explicitDateToSourceId = new Map();
  for (const q of notionQuotes) {
    if (!isDateKey(q.dateScheduled)) continue;
    if (q.dateScheduled < opts.start || q.dateScheduled > windowEnd) continue;
    // App submissions should never replace the current live quote. If one was
    // accidentally scheduled for today's app day, let the rolling insert logic
    // place it in the first future slot instead.
    if (
      protectTodayFromAppSubmissions &&
      q.dateScheduled === opts.start &&
      q.submittedVia.toLowerCase() === 'app'
    ) {
      continue;
    }
    if (!explicitDateToSourceId.has(q.dateScheduled)) {
      explicitDateToSourceId.set(q.dateScheduled, q.sourceId);
    }
  }

  const dateToExistingSourceId = new Map();
  for (const row of futureAssignments) {
    if (row.dateKey > windowEnd) continue;
    if (explicitDateToSourceId.has(row.dateKey)) continue;
    const sourceId = String(row.data.sourceId || '').trim();
    const quote = sourceId ? quoteBySourceId.get(sourceId) : null;
    if (
      protectTodayFromAppSubmissions &&
      row.dateKey === opts.start &&
      quote?.submittedVia?.toLowerCase?.() === 'app'
    ) {
      continue;
    }
    if (sourceId && quoteBySourceId.has(sourceId)) {
      dateToExistingSourceId.set(row.dateKey, sourceId);
    }
  }

  const windowSourceIds = windowDates.map(
    (dateKey) => explicitDateToSourceId.get(dateKey) || dateToExistingSourceId.get(dateKey) || null
  );
  const originalWindowSourceIds = new Set(windowSourceIds.filter(Boolean));

  const submittedToInsert = notionQuotes.filter((q) => {
    if (q.submittedVia.toLowerCase() !== 'app') return false;
    if (originalWindowSourceIds.has(q.sourceId)) return false;
    if (isDateKey(q.dateScheduled) && q.dateScheduled < opts.start) return false;
    return true;
  });

  let insertAt = firstAppSubmissionInsertIndex;
  for (const q of submittedToInsert) {
    if (windowSourceIds.includes(q.sourceId)) continue;
    windowSourceIds.splice(insertAt, 0, q.sourceId);
    insertAt += 1;
    windowSourceIds.length = opts.window;
  }

  const usedSourceIds = new Set(windowSourceIds.filter(Boolean));
  const fillQueue = orderFillPool(
    notionQuotes.filter((q) => {
      if (usedSourceIds.has(q.sourceId)) return false;
      if (isDateKey(q.dateScheduled) && q.dateScheduled < opts.start) return false;
      if (protectTodayFromAppSubmissions && q.submittedVia.toLowerCase() === 'app') return false;
      return true;
    }),
    isCommunitySubmittedQuote
  );
  const usedAuthors = usedAuthorKeysFromAssignments(
    recentAssignments.filter((row) => row.dateKey < opts.start),
    quoteBySourceId
  );
  const windowAuthors = new Set();
  for (const sid of windowSourceIds) {
    if (!sid) continue;
    const quote = quoteBySourceId.get(sid);
    if (quote) {
      addUsedAuthor(usedAuthors, quote.author);
      addUsedAuthor(windowAuthors, quote.author);
    }
  }
  const avoidSourceIds = sourceIdsAlreadyUsed([...futureAssignments, ...recentAssignments], notionQuotes);
  for (let i = 0; i < windowSourceIds.length; i += 1) {
    if (windowSourceIds[i]) continue;
    const next = takeNextQuotePreferringFresh(fillQueue, avoidSourceIds, usedAuthors, lastUsedByAuthor, windowAuthors);
    if (!next) break;
    windowSourceIds[i] = next.sourceId;
    usedSourceIds.add(next.sourceId);
    addUsedAuthor(usedAuthors, next.author);
    addUsedAuthor(windowAuthors, next.author);
  }

  const scheduled = windowDates
    .map((dateKey, idx) => {
      const sourceId = windowSourceIds[idx];
      const quote = sourceId ? quoteBySourceId.get(sourceId) : null;
      if (!quote) return null;
      return {
        dateKey,
        quote,
        payload: assignmentPayloadForQuote(quote, dateKey, 'rolling-7-day-scheduler')
      };
    })
    .filter(Boolean);

  const scheduledSourceIdToDate = new Map(scheduled.map((row) => [row.quote.sourceId, row.dateKey]));
  const staleFutureAssignments = futureAssignments.filter((row) => row.dateKey > windowEnd);
  const clearDateQuotes = notionQuotes.filter((q) => {
    if (scheduledSourceIdToDate.has(q.sourceId)) return false;
    return isDateKey(q.dateScheduled) && q.dateScheduled >= opts.start;
  });

  if (opts.dryRun) {
    console.log(
      `[backfill] dry-run rolling window scheduled=${scheduled.length}/${opts.window} start=${opts.start} windowEnd=${windowEnd} cadence=${opts.cadence}`
    );
    console.log(
      `[backfill] exact Notion dates=${explicitDateToSourceId.size} app submissions inserted=${submittedToInsert.length} staleFutureAssignments=${staleFutureAssignments.length} clearQuoteDates=${clearDateQuotes.length}`
    );
    console.log('[backfill] assignments:');
    scheduled.forEach((row) => {
      console.log(`  ${row.dateKey} -> ${row.payload.textSnapshot} — ${row.payload.authorSnapshot}`);
    });
    return;
  }

  const batchState = { batch: db.batch(), ops: 0 };
  let writes = 0;
  let quoteWrites = 0;
  let deletes = 0;
  let clearedQuoteDates = 0;
  const updatedAt = new Date().toISOString();
  for (const row of scheduled) {
    const ref = db.collection(assignmentsCollection).doc(row.dateKey);
    batchState.batch.set(ref, row.payload, { merge: true });
    batchState.ops += 1;
    writes += 1;

    batchState.batch.set(
      db.collection(quotesCollection).doc(row.dateKey),
      dailyQuotePayloadForQuote(row.quote, row.dateKey, row.payload.assignedBy, updatedAt),
      { merge: true }
    );
    batchState.ops += 1;

    const sid = String(row.quote.sourceId || '').trim();
    if (sid) {
      batchState.batch.set(
        db.collection(quotesCollection).doc(sid),
        {
          dateScheduled: row.dateKey,
          date_scheduled: row.dateKey,
          scheduleUpdatedAt: updatedAt
        },
        { merge: true }
      );
      batchState.ops += 1;
      quoteWrites += 1;
    }

    await commitBatchIfNeeded(db, batchState);
  }

  for (const row of staleFutureAssignments) {
    batchState.batch.delete(db.collection(assignmentsCollection).doc(row.dateKey));
    batchState.ops += 1;
    deletes += 1;
    await commitBatchIfNeeded(db, batchState);
  }

  const deleteField = admin.firestore.FieldValue.delete();
  for (const q of clearDateQuotes) {
    batchState.batch.set(
      db.collection(quotesCollection).doc(q.sourceId),
      {
        dateScheduled: deleteField,
        date_scheduled: deleteField,
        scheduleUpdatedAt: updatedAt,
        // Notion may still show the old date_scheduled for this page; force the
        // usage-sync script to patch it clear regardless of sync window.
        notionDateClearPending: true
      },
      { merge: true }
    );
    batchState.ops += 1;
    clearedQuoteDates += 1;
    await commitBatchIfNeeded(db, batchState);
  }

  if (batchState.ops > 0) await batchState.batch.commit();

  console.log(
    `[backfill] rolling window wrote ${writes} assignments + ${quoteWrites} quote date fields, deleted ${deletes} stale assignments, cleared ${clearedQuoteDates} quote dates (${assignmentsCollection} / ${quotesCollection}, start=${opts.start}, window=${opts.window}, cadence=${opts.cadence})`
  );

  if (opts.syncNotion) {
    const code = await runNodeScript('scripts/sync-usage-firestore-to-notion.cjs');
    if (code !== 0) {
      throw new Error(`sync-usage-firestore-to-notion.cjs failed with exit code ${code}`);
    }
    console.log('[backfill] synced date_scheduled back to Notion');
  }
}

main().catch((err) => {
  console.error('[backfill] failed:', err.message);
  process.exit(1);
});

