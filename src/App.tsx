import { useCallback, useEffect, useState } from 'react';
import { EditorDialog } from './components/EditorDialog';
import { ExportDialog } from './components/export/ExportDialog';
import { CasImportDialog } from './components/cas/CasImportDialog';
import { Header } from './components/Header';
import { LoadingScreen, PickScreen, SetupScreen, SignInScreen } from './components/Screens';
import { useToast } from './components/Toast';
import { Dashboard } from './components/dashboard/Dashboard';
import { CONFIG } from './config';
import { useIdleLock } from './hooks/useIdleLock';
import { reloadApp, useUpdateCheck } from './hooks/useUpdateCheck';
import { DEMO, useSession } from './hooks/useSession';
import type { EditRequest } from './lib/editors';
import { sheetUrl } from './lib/sheets';

export function App() {
  const toast = useToast();
  const s = useSession(toast);
  const [editing, setEditing] = useState<EditRequest | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const canEdit = s.identity?.canEdit ?? false;
  const { stale: updateReady, live, checkNow } = useUpdateCheck();
  // A newer version is live while you're still at the sign-in screen, where nothing is lost:
  // reload into it now, so the session runs on the current version. Once per version, so it can't loop.
  useEffect(() => {
    if (!updateReady || !live || s.phase !== 'signin' || DEMO) return;
    try {
      if (sessionStorage.getItem('networth.updatedTo') === live) return;
      sessionStorage.setItem('networth.updatedTo', live);
    } catch { return; }
    void reloadApp();
  }, [updateReady, live, s.phase]);

  useIdleLock(s.phase === 'ready' && !DEMO, CONFIG.idleMinutes, () => {
    setEditing(null);
    s.lock(`Signed out after ${CONFIG.idleMinutes} minutes of inactivity.`);
  });

  const onEdit = useCallback((req: EditRequest) => {
    if (!canEdit) { toast('This account has view-only access.', 'err'); return; }
    if (!s.tokenValid()) { s.lock('Your session expired — sign in again to continue.'); return; }
    setEditing(req);
  }, [canEdit, s, toast]);

  const session = s.phase === 'ready' ? s.session : null;

  return (
    <>
      {DEMO && <div className="bg-warn py-1 text-center text-xs font-semibold text-[#0b0b0b]">Demo mode — local fixture, nothing is sent to Google</div>}
      <Header
        sheetTitle={session?.backend.title}
        // The demo's fixture has no spreadsheet to open
        sheetUrl={session && !DEMO ? sheetUrl(session.backend.id) : undefined}
        syncedAt={session?.syncedAt}
        email={s.identity?.email}
        canEdit={canEdit}
        demo={DEMO}
        showActions={!!session}
        updateReady={updateReady}
        // Refreshing the data is also a good moment to look for a newer app
        onRefresh={() => { checkNow(); return s.refresh(); }}
        onSwitchSheet={s.switchSheet}
        onDisconnect={s.revoke}
        onSignOut={() => { setEditing(null); s.lock('Signed out.'); }}
        onExport={() => setExporting(true)}
        onImportCas={() => { if (s.tokenValid()) setImporting(true); else s.lock('Your session expired — sign in again to continue.'); }}
      />
      {updateReady && (
        <div role="status" className="flex items-center justify-center gap-3 border-b border-line bg-accent-soft px-4 py-1.5 text-[13px]">
          <span>A newer version of the app is available.</span>
          <button type="button" className="cursor-pointer rounded-md bg-accent px-2.5 py-0.5 text-xs font-semibold text-white" onClick={() => void reloadApp()}>Reload</button>
        </div>
      )}
      <main className="safe-main mx-auto max-w-[1180px] pt-3 sm:pt-5">
        {s.phase === 'setup' && <SetupScreen message={s.setupMessage} />}
        {s.phase === 'signin' && <SignInScreen ready={s.authReady} busy={s.busy} onSignIn={s.startSignIn} />}
        {s.phase === 'pick' && <PickScreen onPick={() => void s.pick()} onLink={(link) => void s.openLink(link)} />}
        {(s.phase === 'loading' || s.phase === 'booting') && <LoadingScreen />}
        {session && <Dashboard loaded={session.loaded} canEdit={canEdit} onEdit={onEdit} />}
      </main>
      {importing && session && (
        <CasImportDialog model={session.loaded.model} onWrite={s.write} onClose={() => setImporting(false)} />
      )}
      {exporting && session && (
        <ExportDialog
          model={session.loaded.model}
          values={session.loaded.data.values}
          sheetTitle={session.backend.title}
          onClose={() => setExporting(false)}
        />
      )}
      {editing && session && (
        <EditorDialog
          request={editing}
          model={session.loaded.model}
          data={session.loaded.data}
          sheetTitle={session.backend.title}
          onWrite={s.write}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
