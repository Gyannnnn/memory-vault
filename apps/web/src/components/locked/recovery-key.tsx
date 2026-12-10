'use client';

import { Check, Copy, Printer } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * Prints the recovery key from a frame of its own: nothing leaves the browser, and the rest of
 * the page isn't printed with it.
 */
function printKey(folderName: string, recoveryKey: string) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  const groups = recoveryKey.split('-');
  const lines = [groups.slice(0, 7).join('-'), groups.slice(7).join('-')];
  frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><title>Recovery key</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; margin: 48px; color: #111; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .key { font: 600 22px/1.6 ui-monospace, Menlo, Consolas, monospace; letter-spacing: .04em;
         border: 2px solid #111; border-radius: 8px; padding: 16px 20px; margin: 24px 0; }
  p { max-width: 36em; margin: 0 0 10px; }
  .small { color: #444; font-size: 12px; }
</style></head><body>
<h1>Memory Vault — recovery key</h1>
<p>Locked folder: <strong>${escapeHtml(folderName)}</strong></p>
<div class="key">${lines.map(escapeHtml).join('<br>')}</div>
<p>This key opens the folder if its passphrase is forgotten. Anyone holding it, and access to
your account or a copy of your files, can open the folder: keep it somewhere safe, apart
from your devices.</p>
<p>Nobody else can recover this folder: not Memory Vault, not anyone with access to the server.</p>
<p class="small">Printed ${escapeHtml(new Date().toLocaleString())}. A new recovery key, made later in the
folder's menu, replaces this one.</p>
</body></html>`;
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 1000);
  };
  document.body.append(frame);
}

/** The recovery key, shown once, with what to do with it. `onSaved` follows the confirmation tick. */
export function RecoveryKeyPanel({
  folderName,
  recoveryKey,
  onDone,
  doneLabel = 'Done',
}: {
  folderName: string;
  recoveryKey: string;
  onDone: () => void;
  doneLabel?: string;
}) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const tickId = useId();
  const groups = recoveryKey.split('-');

  return (
    <div className="grid gap-5">
      <p className="text-sm text-ink-muted">
        If the passphrase is ever forgotten, this key is the only way into “{folderName}”. Print it or write
        it down, and keep it apart from your devices. It won’t be shown again.
      </p>
      <p
        className="rounded-lg border-2 border-ink/80 bg-surface px-4 py-3 font-mono text-[15px] leading-relaxed font-semibold tracking-wide break-all select-all sm:text-base"
        aria-label={`Recovery key: ${groups.join(' ')}`}
      >
        {groups.slice(0, 7).join('-')}
        <br />
        {groups.slice(7).join('-')}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => printKey(folderName, recoveryKey)}>
          <Printer aria-hidden="true" /> Print
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void navigator.clipboard.writeText(recoveryKey).then(
              () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              },
              () => toast.error('Couldn’t copy it: select the key and copy it instead'),
            );
          }}
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <label htmlFor={tickId} className="flex min-h-11 items-start gap-3 text-sm">
        <input
          id={tickId}
          type="checkbox"
          checked={saved}
          onChange={(event) => setSaved(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-ink"
        />
        <span>I’ve printed or written down the recovery key, and it’s somewhere safe.</span>
      </label>
      <div className="flex justify-end">
        <Button type="button" disabled={!saved} onClick={onDone}>
          {doneLabel}
        </Button>
      </div>
    </div>
  );
}
