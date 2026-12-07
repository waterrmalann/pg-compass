/**
 * Hover affordance that opens the row editor.
 *
 * The gating contract mirrors `EditableCell`: when read-only mode is on or
 * the row has no identity (no primary key and no row location), this
 * component returns `null` outright — no wrapping element, no hidden
 * placeholder, no event handlers. Callers can render it unconditionally and
 * trust that nothing reaches the DOM in the gated states.
 */

import { useState } from "react";
import { Pencil } from "lucide-react";
import { RowEditDialog } from "@/components/workspace/table-viewer/row-edit-dialog";
import type {
  ColumnInfo,
  RowLocation,
  RowLocationChange,
} from "@/shared/types/table-data";

export interface RowEditButtonProps {
  columns: ColumnInfo[];
  row: Record<string, unknown>;
  /** When true, the button is not rendered. */
  readOnly: boolean;
  /** `null` (or empty) when the source relation has no PK. */
  primaryKey: string[] | null;
  /**
   * The row's location, for a table without a primary key
   * (`TableRowsResult.rowLocations`). Ignored when `primaryKey` is set.
   */
  rowLocation?: RowLocation | null;
  schema: string;
  table: string;
  connectionId: string;
  /** Called with the post-update row (from RETURNING *). */
  onRowUpdated: (
    row: Record<string, unknown>,
    location?: RowLocationChange,
  ) => void;
  /** Optional className for the wrapping span (positioning, sizing). */
  className?: string;
}

export function RowEditButton(props: Readonly<RowEditButtonProps>) {
  const [open, setOpen] = useState(false);

  const pk = props.primaryKey ?? [];
  const hasPrimaryKey = pk.length > 0;
  const rowLocation = hasPrimaryKey ? null : (props.rowLocation ?? null);
  const editable = !props.readOnly && (hasPrimaryKey || rowLocation !== null);

  if (!editable) return null;

  const pkValues = pk.map((col) => props.row[col]);

  return (
    <>
      <button
        type="button"
        data-testid="row-edit-button"
        aria-label="Edit row"
        onClick={() => setOpen(true)}
        className={
          props.className ??
          "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        }
      >
        <Pencil className="size-3" />
      </button>
      {open ? (
        <RowEditDialog
          columns={props.columns}
          row={props.row}
          primaryKey={pk}
          pkValues={pkValues}
          rowLocation={rowLocation}
          schema={props.schema}
          table={props.table}
          connectionId={props.connectionId}
          onRowUpdated={props.onRowUpdated}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
