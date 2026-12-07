import { useEffect, useState, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { useSettings } from "@/hooks/use-settings";
import { MAX_QUERY_TIMEOUT_SECONDS } from "@/shared/types/settings";

/** Parse a whole number of seconds in range, or null when the draft is invalid. */
export function parseQueryTimeoutSeconds(draft: string): number | null {
  const trimmed = draft.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seconds = Number.parseInt(trimmed, 10);
  if (seconds > MAX_QUERY_TIMEOUT_SECONDS) return null;
  return seconds;
}

const QUERY_TIMEOUT_HINT = `Whole seconds from 0 to ${MAX_QUERY_TIMEOUT_SECONDS.toLocaleString("en-US")}`;

/**
 * Settings → General row for the statement timeout applied to Data tab and
 * Query tab reads. Saved on blur or Enter. An invalid entry stays in the
 * field, marked invalid with a hint, and is not saved; Escape reverts it.
 */
export function QueryTimeoutSetting() {
  const { settings, updateSettings } = useSettings();
  const savedSeconds = settings.general.queryTimeoutSeconds;
  const [draft, setDraft] = useState(String(savedSeconds));
  const draftSeconds = parseQueryTimeoutSeconds(draft);
  const invalid = draftSeconds === null;

  useEffect(
    function syncDraftWithSavedTimeout() {
      setDraft(String(savedSeconds));
    },
    [savedSeconds],
  );

  function save() {
    if (draftSeconds === null) return;
    setDraft(String(draftSeconds));
    if (draftSeconds === savedSeconds) return;
    void updateSettings({ general: { queryTimeoutSeconds: draftSeconds } });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      save();
      return;
    }
    if (event.key === "Escape") {
      setDraft(String(savedSeconds));
    }
  }

  return (
    <div className="flex items-center justify-between gap-6 py-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor="query-timeout" className="text-[13px] font-medium">
          Query timeout
        </label>
        <p className="max-w-[52ch] text-xs leading-5 text-muted-foreground">
          Stop a Data tab or Query tab read that runs longer than this, so a
          slow query cannot tie up the database. Exports, imports and backups
          are not limited. Use 0 for no limit.
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <div className="flex items-center gap-1.5">
          <Input
            id="query-timeout"
            inputMode="numeric"
            aria-invalid={invalid ? true : undefined}
            aria-describedby={invalid ? "query-timeout-hint" : undefined}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={handleKeyDown}
            spellCheck={false}
            className="h-7 w-20 text-right font-mono text-xs tabular-nums"
          />
          <span className="text-xs text-muted-foreground">seconds</span>
        </div>
        {invalid && (
          <p
            id="query-timeout-hint"
            className="text-xs text-destructive-foreground"
          >
            {QUERY_TIMEOUT_HINT}
          </p>
        )}
      </div>
    </div>
  );
}
