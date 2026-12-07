import { useCallback, useEffect, useState } from 'react';
import { CONFIG, isConfigured } from '../config';
import { accessFor } from '../lib/access';
import { disconnect, getToken, initAuth, returnedSignIn, signIn, signOut } from '../lib/auth';
import { parseSheetId, pickSpreadsheet, rememberSheet, rememberedSheet } from '../lib/picker';
import { forgetAllTabs } from '../lib/tabCache';
import { AccessError, AuthError, GoogleSheets, type SheetsBackend } from '../lib/sheets';
import { execute, loadAll, type Loaded, type Plan } from '../lib/writer';

export type Phase = 'booting' | 'setup' | 'signin' | 'pick' | 'loading' | 'ready';

export interface Identity { email: string; canEdit: boolean }
/** `syncedAt`: when the data was last read from the sheet, in ms */
export interface Session { backend: SheetsBackend; loaded: Loaded; syncedAt: number }

type Toast = (message: string, kind?: 'ok' | 'err' | 'info') => void;

const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
/** Dev-only: ?demo loads a local fixture. Compiled out of production builds. */
export const DEMO = import.meta.env.DEV && isLocal && new URLSearchParams(window.location.search).has('demo');
const EXPIRED = 'Your session expired — sign in again to continue.';

export function useSession(toast: Toast) {
  const [phase, setPhase] = useState<Phase>('booting');
  const [setupMessage, setSetupMessage] = useState<string>();
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [busy, setBusy] = useState(false);

  /** Drop the token and every trace of the data from the page. */
  const lock = useCallback((message?: string) => {
    signOut();
    setSession(null);
    setIdentity(null);
    if (DEMO) { window.location.reload(); return; }
    setPhase('signin');
    if (message) toast(message, 'info');
  }, [toast]);

  const fail = useCallback((e: unknown) => {
    console.error(e);
    if (e instanceof AuthError) { lock(EXPIRED); return; }
    toast(e instanceof Error ? e.message : String(e), 'err');
  }, [lock, toast]);

  const open = useCallback(async (backend: SheetsBackend, email: string, deniedMessage?: string) => {
    setPhase('loading');
    try {
      const loaded = await loadAll(backend);
      setSession({ backend, loaded, syncedAt: Date.now() });
      setPhase('ready');
    } catch (e) {
      if (e instanceof AccessError) {
        rememberSheet(email, null);
        setPhase('pick');
        toast(deniedMessage ?? e.message, 'err');
        return;
      }
      setPhase(getToken() ? 'pick' : 'signin');
      fail(e);
    }
  }, [fail, toast]);

  /** An account Google has just confirmed: check it may use the app, then open its sheet, or ask for one. */
  const finishSignIn = useCallback(async (email: string) => {
    const access = accessFor(email, { allowed: CONFIG.allowedEmails, editors: CONFIG.editorEmails });
    if (!access.allowed) {
      signOut();
      throw new Error(`${email} isn't set up for this app.`);
    }
    setIdentity({ email, canEdit: access.canEdit });
    const sheet = rememberedSheet(email);
    if (sheet) await open(new GoogleSheets(sheet.id, getToken), email);
    else setPhase('pick');
  }, [open]);

  // Boot: demo fixture in development, otherwise sign-in (or finishing one Google has just returned from)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (DEMO) {
        try {
          const { DemoSheets } = await import('../lib/demoSheets');
          const backend = await DemoSheets.load(`${import.meta.env.BASE_URL}__demo/fixture.json`);
          if (cancelled) return;
          setIdentity({ email: 'demo', canEdit: !new URLSearchParams(window.location.search).has('viewer') });
          await open(backend, 'demo');
        } catch (e) {
          setSetupMessage(`Demo mode: ${(e as Error).message}`);
          setPhase('setup');
        }
        return;
      }
      if (!isConfigured()) { setPhase('setup'); return; }
      // Only for revoking access later; sign-in doesn't wait for it
      initAuth().catch(() => { /* revoke falls back to forgetting the token */ });
      setAuthReady(true);
      // Back from Google's sign-in: finish it, then open the sheet as usual
      const back = returnedSignIn();
      if (back) {
        try {
          const email = await back;
          if (email && !cancelled) await finishSignIn(email);
          return;
        } catch (e) {
          if (!cancelled) { setPhase('signin'); fail(e); }
          return;
        }
      }
      setPhase('signin');
    })();
    return () => { cancelled = true; };
  }, [open, fail, finishSignIn]);

  // The tab goes to Google's sign-in and comes back to the boot step above
  const startSignIn = useCallback(() => {
    setBusy(true);
    signIn(CONFIG.clientId);
  }, []);

  const pick = useCallback(async () => {
    const token = getToken();
    if (!token || !identity) { lock(EXPIRED); return; }
    try {
      const sheet = await pickSpreadsheet({ apiKey: CONFIG.apiKey, appId: CONFIG.appId, token });
      if (!sheet) return;
      rememberSheet(identity.email, sheet);
      await open(new GoogleSheets(sheet.id, getToken), identity.email);
    } catch (e) {
      fail(e);
    }
  }, [identity, lock, open, fail]);

  // For devices where the Picker can't run (Safari blocks its cookies). The
  // drive.file grant from picking the sheet once, on any device, still applies.
  const openLink = useCallback(async (input: string) => {
    if (!getToken() || !identity) { lock(EXPIRED); return; }
    const id = parseSheetId(input);
    if (!id) { toast('That doesn’t look like a Google Sheets link.', 'err'); return; }
    rememberSheet(identity.email, { id, name: '' });
    await open(new GoogleSheets(id, getToken), identity.email,
      'This account hasn’t opened that sheet in the app yet. Pick it once with “Choose from Google Drive” on a computer, then paste the link here.');
  }, [identity, lock, open, toast]);

  const refresh = useCallback(async () => {
    if (!session) return false;
    if (!DEMO && !getToken()) { lock(EXPIRED); return false; }
    try {
      const loaded = await loadAll(session.backend);
      setSession({ ...session, loaded, syncedAt: Date.now() });
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  }, [session, lock, fail]);

  /** Errors propagate to the editor dialog, which explains them. */
  const write = useCallback(async (plan: Plan) => {
    if (!session) throw new Error('Nothing is loaded');
    await execute(session.backend, plan);
    const loaded = await loadAll(session.backend);
    // No toast: the dialog that wrote it shows the confirmation itself
    setSession((s) => (s ? { ...s, loaded, syncedAt: Date.now() } : s));
  }, [session]);

  const switchSheet = useCallback(() => {
    if (!identity) return;
    rememberSheet(identity.email, null);
    setSession(null);
    setPhase('pick');
  }, [identity]);

  const revoke = useCallback(() => {
    if (!window.confirm('Revoke this app’s access to your Google account? You will need to sign in and pick the sheet again.')) return;
    if (identity) rememberSheet(identity.email, null);
    forgetAllTabs();
    disconnect();
    lock('Access revoked.');
  }, [identity, lock]);

  const tokenValid = useCallback(() => DEMO || getToken() !== null, []);

  return {
    phase, setupMessage, identity, session, authReady, busy,
    startSignIn, pick, openLink, refresh, write, switchSheet, revoke, lock, tokenValid,
  };
}
