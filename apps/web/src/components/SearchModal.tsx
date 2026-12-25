import { useEffect, useRef, useState } from "react";
import { FileText, Search } from "lucide-react";
import { api, type Page } from "../api";
import { pageTitle } from "../store";
import { AiAvatar } from "./AiAvatar";
import { PageIcon } from "./PageIcon";

type Result = Page & { snippet?: string };

// ⌘K: jump to a page by title/content, or hand the query to Kestra AI.
export function SearchModal(props: {
  recent: Page[];
  onOpen: (id: string) => void;
  onAskAi: (q: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResults([]);
      return;
    }
    let current = true; // a slower reply for an earlier keystroke mustn't replace this one's
    const t = setTimeout(() => {
      api
        .get<{ results: Result[] }>(`/api/search?q=${encodeURIComponent(query)}`)
        .then((r) => current && setResults(r.results))
        .catch(() => {});
    }, 120);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [q]);

  const items: Result[] = q.trim() ? results : props.recent;
  const total = items.length + (q.trim() ? 1 : 0);
  useEffect(() => setSel(0), [q]);

  const choose = (i: number) => {
    if (q.trim() && i === items.length) props.onAskAi(q.trim());
    else if (items[i]) props.onOpen(items[i]!.id);
  };

  return (
    <div className="modal-backdrop" onMouseDown={props.onClose}>
      <div className="modal search-modal" onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-input">
          <Search size={16} />
          <input
            ref={inputRef}
            value={q}
            placeholder="Search pages or ask AI…"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") props.onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel((s) => Math.min(total - 1, s + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel((s) => Math.max(0, s - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(sel);
              }
            }}
          />
        </div>
        <div className="search-results">
          {!q.trim() && <div className="search-group">Recent</div>}
          {items.map((p, i) => (
            <button
              key={p.id}
              className={`search-row${i === sel ? " is-sel" : ""}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => choose(i)}
            >
              <span className="search-icon">
                <PageIcon icon={p.icon} size={15} fallback={<FileText size={15} />} />
              </span>
              <span className="search-text">
                <span>
                  {pageTitle(p)}
                  {p.archivedAt && <span className="dim small"> · Archived</span>}
                </span>
                {p.snippet && <span className="dim small">{p.snippet}</span>}
              </span>
            </button>
          ))}
          {q.trim() && !results.length && <div className="dim pad">No matching pages.</div>}
          {q.trim() && (
            <button
              className={`search-row${sel === items.length ? " is-sel" : ""}`}
              onMouseEnter={() => setSel(items.length)}
              onClick={() => choose(items.length)}
            >
              <span className="search-icon">
                <AiAvatar size={17} />
              </span>
              <span className="search-text">
                <span>Ask Kestra AI: “{q.trim()}”</span>
                <span className="dim small">Answers from across your workspace, with sources</span>
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
