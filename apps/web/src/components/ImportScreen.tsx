import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import type { Workspace } from "../store";
import { IMPORT_ACCEPT, importFiles, type ImportStatus } from "../importer/importFiles";

// The native app's Import screen (/import, nativeShell.ts): the app's account
// menu has Import, but a web view only opens the file picker from a tap, so
// the screen asks for one.
export function ImportScreen(props: { ws: Workspace; onOpen: (id: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<ImportStatus | null>(null);
  return (
    <div className="import-screen">
      <FileUp size={30} strokeWidth={1.6} className="dim" />
      <h2>Import pages</h2>
      <p className="dim">Markdown, text, or HTML files, a .zip archive, or a KestraVault backup. Each file becomes a page. A CSV becomes a database.</p>
      <button className="btn btn-primary" disabled={status?.busy} onClick={() => input.current?.click()}>
        Choose files
      </button>
      {status && (
        <p className="import-screen-status" role="status">
          {status.busy && <span className="import-spinner" />}
          {status.message}
        </p>
      )}
      <input
        ref={input}
        type="file"
        accept={IMPORT_ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (!files.length) return;
          void importFiles(props.ws, files, setStatus).then((last) => last && props.onOpen(last.id));
        }}
      />
    </div>
  );
}
