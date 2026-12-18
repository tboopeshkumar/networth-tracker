/**
 * @OnlyCurrentDoc
 *
 * The monthly review: a short note on each finished month, written by Claude.
 *
 * Paste into the same Apps Script project as NavFeed.gs (Extensions → Apps
 * Script → + → Script); NavFeed.gs's Net Worth menu has the items for it.
 *
 * The web app works out a month's figures (saving against income, what moved,
 * the monthly record) and writes them into an "AI Review" tab when you ask it
 * to. This script sends those figures to Claude and writes the note beside
 * them, for the app to show:
 *   A Month (yyyy-mm)   B Facts (JSON, from the app)   C Review   D Written   E Model
 * A row with figures and no review is waiting: the scheduled check (every 5
 * minutes) writes it. Clear a review to have it written again.
 *
 * Key: Net Worth → Set Claude key, with an API key from the Claude Console
 * (console.anthropic.com → API keys). It also asks when the key expires, and
 * puts that date (only the date) in a "Keys" tab, so the app's Worth a look
 * can remind you two weeks ahead. The key is kept in this script's user
 * properties, private to your Google account: never in the sheet, the repo or
 * the web app. Only the figures in the Facts column are sent; the reply is
 * written to the sheet and nothing else. API use is billed to the Console
 * account, separately from any Claude subscription: a review costs a few cents.
 */

const REVIEW_TAB = 'AI Review';
const REVIEW_HEADERS = ['Month', 'Facts', 'Review', 'Written', 'Model'];
const REVIEW_FEED = 'Claude review';
const CLAUDE_API = 'https://api.anthropic.com/v1/messages';
const CLAUDE_MODEL = 'claude-opus-5-5';
// The most reviews one run writes, to stay well inside a run's time limit
const REVIEWS_PER_RUN = 2;

const REVIEW_SYSTEM = [
  'You write a short monthly money note for the person whose personal net-worth tracker this is.',
  'They earn in AED and hold money in the UAE and in India, and read the note on their phone, on the app’s dashboard.',
  '',
  'Use only the figures in the JSON you are given. Don’t work out new totals; compare figures that are given (more or less than their average, the biggest lines). If a figure is missing or null, leave that topic out rather than guess.',
  '',
  'Write:',
  '- One opening sentence: the month in a line, with what was saved and its share of income.',
  '- Then 3 to 5 short bullet points, each starting with "- ", on what stands out: how saving compared with previous months, where money went or came from (the biggest lines), and how much of any change in value was the market or the AED → INR rate rather than saving. Mention something flagged in the app only if it bears on these figures.',
  '',
  'Plain English, no headings and no bold, under 110 words. Write amounts as AED 53,400 or in Indian units such as ₹13.4 L and ₹1.2 Cr, with a sign on changes (+AED 53,400, −₹2.1 L).',
  'Describe what happened; don’t give financial or investment advice, or say what to buy, sell or change.',
].join('\n');

/* ---------- key and tab ---------- */

function setClaudeKey() {
  const ui = SpreadsheetApp.getUi();
  const r = ui.prompt('Claude API key', 'An API key from the Claude Console (console.anthropic.com → API keys). It is kept privately in this script, never in the sheet:', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) throw new Error('Cancelled; nothing changed.');
  const key = r.getResponseText().trim();
  // Asked before anything is saved, so a mistyped date changes nothing
  const expires = askKeyExpiry_(ui, 'Claude key');
  PropertiesService.getUserProperties().setProperty('CLAUDE_API_KEY', key);
  recordKeyExpiry_('Claude key', expires);
  reviewSheet_();
  ui.alert('Claude key saved privately, and the AI Review tab is ready.' + (expires ? ' The app will remind you two weeks before it expires on ' + expires + '.' : '')
    + ' Now use Net Worth → Write monthly reviews automatically, then ask for a review in the app.');
}

/** The AI Review tab, set up if it isn't there. */
function reviewSheet_() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(REVIEW_TAB);
  if (!sh) {
    sh = ss.insertSheet(REVIEW_TAB);
    sh.getRange(1, 1, 1, REVIEW_HEADERS.length).setValues([REVIEW_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
    sh.getRange('D:D').setNumberFormat('d mmm yyyy h:mm');
  }
  return sh;
}

/* ---------- writing ---------- */

/**
 * Writes the reviews that are waiting: rows with figures and no review. Run
 * every 5 minutes by its trigger; a run with nothing waiting does nothing.
 */
function writeReviews() {
  const sh = SpreadsheetApp.getActive().getSheetByName(REVIEW_TAB);
  if (!sh) return;
  const rows = sh.getDataRange().getValues();
  const head = rows.findIndex((r) => r.map((v) => String(v).trim().toLowerCase()).includes('facts'));
  if (head < 0) return;
  const col = (name) => rows[head].findIndex((v) => String(v).trim().toLowerCase() === name);
  const [month, facts, review, written, model] = ['month', 'facts', 'review', 'written', 'model'].map(col);
  const waiting = [];
  rows.forEach((r, i) => {
    if (i > head && String(r[month]).trim() && String(r[facts]).trim() && !String(r[review]).trim()) waiting.push(i);
  });
  if (!waiting.length) return;

  runFeed_(REVIEW_FEED, () => {
    for (const i of waiting.slice(0, REVIEWS_PER_RUN)) {
      const reply = claudeReview_(String(rows[i][facts]));
      sh.getRange(i + 1, review + 1).setValue(reply.text);
      if (written >= 0) sh.getRange(i + 1, written + 1).setValue(new Date());
      if (model >= 0) sh.getRange(i + 1, model + 1).setValue(reply.model);
    }
  });
}

/** One month's note from its figures. Throws with a message for Feed Status. */
function claudeReview_(facts) {
  const key = PropertiesService.getUserProperties().getProperty('CLAUDE_API_KEY');
  if (!key) throw new Error('No Claude key yet. Use Net Worth → Set Claude key.');
  const res = UrlFetchApp.fetch(CLAUDE_API, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      'x-api-key': key,
      'anthropic-version': '2026-10-21',
      // If Claude declines for safety reasons, the API retries on another model in the same call
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    payload: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 4000,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      system: REVIEW_SYSTEM,
      messages: [{ role: 'user', content: 'The figures for the month, as JSON:\n' + facts }],
    }),
  });
  const code = res.getResponseCode();
  let body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) { /* not JSON: reported below */ }
  if (code !== 200) {
    const said = (body.error && body.error.message) || res.getContentText().slice(0, 200);
    if (code === 401) throw new Error('Claude didn’t accept the key (401). Set a new one with Net Worth → Set Claude key.');
    if (code === 429 || code === 529 || code >= 500) throw new Error('Claude is busy (' + code + '); the next check tries again.');
    throw new Error('Claude refused the request (' + code + '): ' + said);
  }
  if (body.stop_reason === 'refusal') throw new Error('Claude declined to write this review.');
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new Error('Claude sent back an empty review (' + (body.stop_reason || 'no reason given') + ').');
  return { text, model: body.model || CLAUDE_MODEL };
}

function installReviewTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'writeReviews')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('writeReviews').timeBased().everyMinutes(5).create();
  reviewSheet_();
  SpreadsheetApp.getActive().toast('Reviews you ask for in the app will be written within about 5 minutes.', 'Net Worth', 6);
}
