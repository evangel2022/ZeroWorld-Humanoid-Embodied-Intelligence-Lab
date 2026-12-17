/* ==========================================================================
   ZW-PRODUCT-READINESS-001 · Import / Export preview data dialog (P10).

   Export: serialises the browser-local preview state into a single portable
   JSON file. Import: reads a file (or pasted JSON), validates it with the
   persistence schema, and replaces local preview state only after validation.
   Invalid files are rejected without changing anything.
   ========================================================================== */
import { useRef, useState } from 'react';
import { AlertTriangle, Database, Download, Upload } from 'lucide-react';
import { useAppState } from '../../lib/store';
import { downloadTextFile, exportTimestamp } from '../../lib/evaluationExport';
import { Modal } from './Modal';
import { Button } from './Button';
import { InlineNote } from './DataDisplay';

export function DataTransferDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { exportPreviewData, importPreviewData, experiments, runs, savedEnvironments, toast } = useAppState();
  const [pasteText, setPasteText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const close = () => {
    setPasteText('');
    setError(null);
    setSummary(null);
    setConfirmReplace(false);
    onClose();
  };

  const doExport = () => {
    const text = exportPreviewData();
    const ok = downloadTextFile(`zeroworld-preview-data-${exportTimestamp()}.json`, text, 'application/json');
    if (ok) {
      toast('Preview data exported', { description: 'Browser-local preview state downloaded as a portable JSON file.', tone: 'success' });
    } else {
      toast('Export failed', { description: 'The browser blocked the download.', tone: 'error' });
    }
  };

  const applyImport = (text: string) => {
    setError(null);
    const res = importPreviewData(text);
    if (!res.ok) {
      setError(res.error ?? 'Import failed validation.');
      setConfirmReplace(false);
      return;
    }
    setSummary(`${res.summary?.experiments ?? 0} experiment(s), ${res.summary?.runs ?? 0} run(s), ${res.summary?.environments ?? 0} saved environment(s).`);
    setPasteText('');
    setConfirmReplace(false);
  };

  const onFile = async (file: File | null) => {
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) {
      setError('File is larger than 8 MB — that is not a ZeroWorld preview export.');
      return;
    }
    try {
      const text = await file.text();
      applyImport(text);
    } catch {
      setError('Could not read the selected file.');
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      title="Import / export preview data"
      description="Move the browser-local preview state (experiments, runs, saved environments, forms) in or out as a portable JSON file. No backend or remote service is involved."
      icon={<Database aria-hidden="true" />}
      iconTone="accent"
      testId="data-transfer-dialog"
      footer={
        <Button variant="ghost" onClick={close}>
          Close
        </Button>
      }
    >
      <div className="zw-stack" style={{ gap: 14 }}>
        {/* Export */}
        <section>
          <div className="zw-eyebrow zw-mb-2">Export current preview state</div>
          <div className="zw-muted" style={{ fontSize: 12, marginBottom: 8 }}>
            {experiments.length} experiment(s) · {runs.length} run(s) · {savedEnvironments.length} saved environment(s). Preview-tagged
            JSON; importable back into this or another browser profile.
          </div>
          <Button variant="default" icon={<Download aria-hidden="true" />} onClick={doExport} data-testid="export-preview-data">
            Export preview data (JSON)
          </Button>
        </section>

        <div className="zw-divider" />

        {/* Import */}
        <section>
          <div className="zw-eyebrow zw-mb-2">Import preview data</div>
          <div className="zw-muted" style={{ fontSize: 12, marginBottom: 8 }}>
            Select an exported JSON file, or paste its contents below. Validation runs first; a rejected file changes nothing.
          </div>
          <div className="zw-row-flex" style={{ gap: 8, marginBottom: 10 }}>
            <Button variant="default" icon={<Upload aria-hidden="true" />} onClick={() => fileRef.current?.click()} data-testid="import-preview-file-button">
              Choose JSON file…
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              aria-label="Choose preview data file"
              onChange={(e) => {
                void onFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
              data-testid="import-preview-file"
            />
          </div>
          <textarea
            className="zw-input"
            style={{ width: '100%', minHeight: 96, fontFamily: 'var(--zw-font-mono)', fontSize: 11 }}
            placeholder='Paste exported JSON here — { "format": "zeroworld-preview-export", "data": { … } }'
            aria-label="Paste preview data JSON"
            value={pasteText}
            onChange={(e) => {
              setPasteText(e.target.value);
              if (error) setError(null);
            }}
            data-testid="import-preview-paste"
          />
          <div className="zw-row-flex" style={{ gap: 8, marginTop: 10 }}>
            {confirmReplace ? (
              <>
                <Button variant="danger-solid" onClick={() => applyImport(pasteText)} data-testid="import-preview-confirm">
                  Replace preview state
                </Button>
                <Button variant="ghost" onClick={() => setConfirmReplace(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="default"
                disabled={pasteText.trim().length === 0}
                onClick={() => {
                  setConfirmReplace(true);
                  setError(null);
                  setSummary(null);
                }}
                data-testid="import-preview-validate"
              >
                Validate &amp; import pasted JSON
              </Button>
            )}
          </div>
          {error ? (
            <div className="zw-inline-note zw-inline-note--danger zw-mt-2" role="alert" data-testid="import-preview-error">
              <AlertTriangle aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}
          {summary ? (
            <div className="zw-inline-note zw-mt-2" role="status" data-testid="import-preview-success">
              <Database aria-hidden="true" />
              <span>
                Imported preview state replaced: <strong>{summary}</strong>
              </span>
            </div>
          ) : null}
          <InlineNote>
            Replacing discards current browser-local preview state (experiments, runs, saved environments, forms). Export first if you want
            to keep it. No backend data is affected.
          </InlineNote>
        </section>
      </div>
    </Modal>
  );
}
