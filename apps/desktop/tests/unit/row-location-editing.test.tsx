import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { registerDefaultRenderers } from "@/components/workspace/renderers/default-renderers";
import { registerDefaultEditors } from "@/components/workspace/renderers/edit-registry";
import { CardDataView } from "@/components/workspace/table-viewer/card-data-view";
import type { EditContext } from "@/components/workspace/table-viewer/data-tab";
import { EditableCell } from "@/components/workspace/table-viewer/editable-cell";
import { RowEditDialog } from "@/components/workspace/table-viewer/row-edit-dialog";
import { TableDataView } from "@/components/workspace/table-viewer/table-data-view";
import type { ColumnInfo, RowLocation } from "@/shared/types/table-data";

/**
 * A table without a primary key is edited by row location (ctid plus a
 * content hash). These tests cover the renderer side: when the affordances
 * appear, and that every write carries the location the row was last seen
 * at, including an Undo after the save moved the row.
 */

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/hooks/use-density", () => ({
  useDensity: () => "comfortable",
}));

beforeAll(() => {
  registerDefaultRenderers();
  registerDefaultEditors();
});

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
});

/** Clicks Undo on the most recent success toast that offered one. */
function clickUndoOnLastToast() {
  const withUndo = vi
    .mocked(toast.success)
    .mock.calls.filter(([, options]) => options?.action);
  const options = withUndo.at(-1)?.[1] as unknown as {
    action: { onClick: () => void };
  };
  options.action.onClick();
}

const loaded: RowLocation = { ctid: "(0,1)", rowHash: "a".repeat(64) };
const saved: RowLocation = { ctid: "(0,4)", rowHash: "b".repeat(64) };
const restored: RowLocation = { ctid: "(0,5)", rowHash: "c".repeat(64) };

const columns: ColumnInfo[] = [
  { name: "label", dataTypeId: 25, dataType: "text", isNullable: false },
  { name: "qty", dataTypeId: 23, dataType: "int4", isNullable: true },
];
const row = { label: "twin", qty: 1 };

function noKeyContext(overrides: Partial<EditContext> = {}): EditContext {
  return {
    connectionId: "c1",
    schema: "app",
    table: "no_key_rows",
    readOnly: false,
    primaryKey: null,
    rowLocations: [loaded],
    onRowUpdated: () => undefined,
    ...overrides,
  };
}

function renderView(view: "table" | "card", editContext: EditContext) {
  const View = view === "table" ? TableDataView : CardDataView;
  return render(
    <TooltipProvider>
      <View columns={columns} rows={[row]} editContext={editContext} />
    </TooltipProvider>,
  );
}

describe.each(["table", "card"] as const)("%s view gating", (view) => {
  it("offers cell and row editing when rows have locations", () => {
    renderView(view, noKeyContext());
    expect(screen.getAllByTestId("cell-editor-target")).toHaveLength(2);
    expect(screen.getByTestId("row-edit-button")).toBeInTheDocument();
  });

  it("offers no editing without a key or locations (a view)", () => {
    renderView(view, noKeyContext({ rowLocations: null }));
    expect(screen.queryByTestId("cell-editor-target")).toBeNull();
    expect(screen.queryByTestId("row-edit-button")).toBeNull();
  });

  it("offers no editing in read-only mode, even with locations", () => {
    renderView(view, noKeyContext({ readOnly: true }));
    expect(screen.queryByTestId("cell-editor-target")).toBeNull();
    expect(screen.queryByTestId("row-edit-button")).toBeNull();
  });

  it("never shows the location as a column", () => {
    renderView(view, noKeyContext());
    expect(screen.queryByText("ctid")).toBeNull();
    expect(screen.queryByText(loaded.ctid)).toBeNull();
    expect(screen.queryByText(loaded.rowHash)).toBeNull();
  });
});

describe("EditableCell with a row location", () => {
  function mockUpdateCell() {
    const updateCell = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: { row: { label: "twin", qty: 9 }, rowLocation: saved },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { row, rowLocation: restored },
      });
    Object.defineProperty(globalThis.window, "tableDataApi", {
      configurable: true,
      value: { updateCell },
    });
    return updateCell;
  }

  it("ignores a location when the row has a primary key", () => {
    render(
      <EditableCell
        col={columns[1]!}
        value={1}
        readOnly={false}
        primaryKey={["qty"]}
        pkValues={[1]}
        rowLocation={loaded}
        schema="app"
        table="t"
        connectionId="c1"
        variant="cell"
      />,
    );
    // The key column stays locked; the location doesn't unlock it.
    expect(screen.queryByTestId("cell-editor-target")).toBeNull();
  });

  it("saves by location, then undoes at the location the save returned", async () => {
    const updateCell = mockUpdateCell();
    const onRowUpdated = vi.fn();
    render(
      <EditableCell
        col={columns[1]!}
        value={1}
        readOnly={false}
        primaryKey={null}
        pkValues={[]}
        rowLocation={loaded}
        schema="app"
        table="no_key_rows"
        connectionId="c1"
        variant="cell"
        onRowUpdated={onRowUpdated}
      />,
    );
    fireEvent.doubleClick(screen.getByTestId("cell-editor-target"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(updateCell).toHaveBeenCalledTimes(1));
    expect(updateCell).toHaveBeenCalledWith({
      connectionId: "c1",
      schema: "app",
      table: "no_key_rows",
      pkColumns: [],
      pkValues: [],
      rowLocation: loaded,
      column: "qty",
      pgCast: "int4",
      newValue: 9,
      setNull: false,
    });
    await waitFor(() =>
      expect(onRowUpdated).toHaveBeenCalledWith(
        { label: "twin", qty: 9 },
        { from: loaded, to: saved },
      ),
    );

    clickUndoOnLastToast();

    await waitFor(() => expect(updateCell).toHaveBeenCalledTimes(2));
    expect(updateCell).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowLocation: saved, newValue: 1 }),
    );
    await waitFor(() =>
      expect(onRowUpdated).toHaveBeenLastCalledWith(row, {
        from: saved,
        to: restored,
      }),
    );
  });
});

describe("RowEditDialog with a row location", () => {
  function mockUpdateRow() {
    const updateRow = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        data: { row: { label: "solo", qty: 1 }, rowLocation: saved },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { row, rowLocation: restored },
      });
    Object.defineProperty(globalThis.window, "tableDataApi", {
      configurable: true,
      value: { updateRow },
    });
    return updateRow;
  }

  function renderDialog(onRowUpdated = vi.fn()) {
    render(
      <RowEditDialog
        columns={columns}
        row={row}
        primaryKey={[]}
        pkValues={[]}
        rowLocation={loaded}
        schema="app"
        table="no_key_rows"
        connectionId="c1"
        onRowUpdated={onRowUpdated}
        onClose={() => {}}
      />,
    );
    return onRowUpdated;
  }

  it("explains that the row is found by its physical location", () => {
    renderDialog();
    expect(screen.getByTestId("row-editor-location-hint")).toHaveTextContent(
      /no primary key.*physical location/i,
    );
    // Every column is editable: there are no key columns to lock.
    expect(
      screen.getByTestId("row-field-label").querySelector("input, textarea"),
    ).not.toBeNull();
  });

  it("has no location hint for a row with a primary key", () => {
    render(
      <RowEditDialog
        columns={columns}
        row={row}
        primaryKey={["label"]}
        pkValues={["twin"]}
        schema="app"
        table="t"
        connectionId="c1"
        onRowUpdated={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId("row-editor-location-hint")).toBeNull();
  });

  it("saves by location, then undoes at the location the save returned", async () => {
    const updateRow = mockUpdateRow();
    const onRowUpdated = renderDialog();
    fireEvent.change(
      screen.getByTestId("row-field-label").querySelector("input, textarea")!,
      { target: { value: "solo" } },
    );
    fireEvent.click(screen.getByTestId("row-editor-save"));

    await waitFor(() => expect(updateRow).toHaveBeenCalledTimes(1));
    expect(updateRow).toHaveBeenCalledWith({
      connectionId: "c1",
      schema: "app",
      table: "no_key_rows",
      pkColumns: [],
      pkValues: [],
      rowLocation: loaded,
      changes: [
        { column: "label", pgCast: "text", newValue: "solo", setNull: false },
      ],
    });
    expect(onRowUpdated).toHaveBeenCalledWith(
      { label: "solo", qty: 1 },
      { from: loaded, to: saved },
    );

    clickUndoOnLastToast();

    await waitFor(() => expect(updateRow).toHaveBeenCalledTimes(2));
    expect(updateRow).toHaveBeenLastCalledWith(
      expect.objectContaining({ rowLocation: saved }),
    );
    await waitFor(() =>
      expect(onRowUpdated).toHaveBeenLastCalledWith(row, {
        from: saved,
        to: restored,
      }),
    );
  });
});
