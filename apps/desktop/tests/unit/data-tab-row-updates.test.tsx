import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DataTab,
  type EditContext,
} from "@/components/workspace/table-viewer/data-tab";
import type { RowLocation } from "@/shared/types/table-data";

/**
 * A save or Undo reports the updated row back to the Data tab by index. It
 * can land after a page change or refresh, so the tab must only replace the
 * row when the one at that index is still the row the write targeted (same
 * location for tables without a key, same primary key otherwise).
 */

vi.mock("@/hooks/use-workspace", () => ({
  useWorkspace: () => ({ schemaCache: {} }),
}));
vi.mock("@/hooks/use-settings", () => ({
  useSettings: () => ({
    settings: { general: { readOnlyMode: false } },
  }),
}));
vi.mock("@/components/sql-editor/sql-editor", () => ({
  SqlEditor: () => <div />,
}));
vi.mock("@/components/workspace/export-dropdown", () => ({
  ExportDropdown: () => null,
}));
vi.mock("@/components/workspace/table-viewer/card-data-view", () => ({
  CardDataView: () => null,
}));
vi.mock("@/components/workspace/table-viewer/delete-data-dialog", () => ({
  DeleteDataDialog: () => null,
}));

// The latest edit context the Data tab handed its view; the tests call its
// update callback the way a save or Undo would.
let latestContext: EditContext | null = null;

vi.mock("@/components/workspace/table-viewer/table-data-view", () => ({
  TableDataView: ({
    rows,
    editContext,
  }: {
    rows: Record<string, unknown>[];
    editContext?: EditContext;
  }) => {
    latestContext = editContext ?? null;
    return (
      <ul>
        {rows.map((row, index) => (
          <li key={index} data-testid="visible-row">
            {String(row.label)} at{" "}
            {editContext?.rowLocations?.[index]?.ctid ?? "no location"}
          </li>
        ))}
      </ul>
    );
  },
}));

const columns = [
  { name: "id", dataTypeId: 23, dataType: "int4", isNullable: false },
  { name: "label", dataTypeId: 25, dataType: "text", isNullable: true },
];

const loaded: RowLocation = { ctid: "(0,1)", rowHash: "a".repeat(64) };
const saved: RowLocation = { ctid: "(0,4)", rowHash: "b".repeat(64) };
const other: RowLocation = { ctid: "(0,9)", rowHash: "c".repeat(64) };

function rowsResult(
  rows: Record<string, unknown>[],
  rowLocations: RowLocation[] | null,
  primaryKey: string[] | null,
) {
  return {
    success: true,
    data: { columns, rows, totalCount: rows.length, primaryKey, rowLocations },
  };
}

function mockGetRows(...results: ReturnType<typeof rowsResult>[]) {
  const getRows = vi.fn();
  for (const result of results) getRows.mockResolvedValueOnce(result);
  Object.assign(window, {
    tableDataApi: {
      getQueryColumns: vi.fn().mockResolvedValue({ success: true, data: [] }),
      getRows,
    },
  });
}

function renderDataTab(refreshSignal = 0) {
  return render(
    <DataTab
      connectionId="conn-1"
      schema="app"
      table="items"
      relationType="table"
      refreshSignal={refreshSignal}
    />,
  );
}

/** Refreshes the tab and waits until the given row text is visible. */
async function refresh(view: ReturnType<typeof renderDataTab>, text: string) {
  view.rerender(
    <DataTab
      connectionId="conn-1"
      schema="app"
      table="items"
      relationType="table"
      refreshSignal={1}
    />,
  );
  await screen.findByText(text);
}

function reportRowUpdated(
  row: Record<string, unknown>,
  location?: { from: RowLocation; to: RowLocation },
) {
  act(() => {
    latestContext!.onRowUpdated(0, row, location);
  });
}

beforeEach(() => {
  latestContext = null;
});

describe("DataTab row updates by location (no primary key)", () => {
  it("replaces the row and stores the new location while the old one is held", async () => {
    mockGetRows(rowsResult([{ id: 1, label: "before" }], [loaded], null));
    renderDataTab();
    await screen.findByText("before at (0,1)");

    reportRowUpdated({ id: 1, label: "after" }, { from: loaded, to: saved });

    expect(screen.getByTestId("visible-row")).toHaveTextContent(
      "after at (0,4)",
    );
    expect(latestContext!.rowLocations).toEqual([saved]);
  });

  it("leaves a different row alone after a refresh moved the locations", async () => {
    mockGetRows(
      rowsResult([{ id: 1, label: "before" }], [loaded], null),
      rowsResult([{ id: 2, label: "someone else" }], [other], null),
    );
    const view = renderDataTab();
    await screen.findByText("before at (0,1)");
    await refresh(view, "someone else at (0,9)");

    reportRowUpdated({ id: 1, label: "after" }, { from: loaded, to: saved });

    expect(screen.getByTestId("visible-row")).toHaveTextContent(
      "someone else at (0,9)",
    );
    expect(latestContext!.rowLocations).toEqual([other]);
  });
});

describe("DataTab row updates by primary key", () => {
  it("replaces the row while the same key sits at that index", async () => {
    mockGetRows(rowsResult([{ id: 1, label: "before" }], null, ["id"]));
    renderDataTab();
    await screen.findByText("before at no location");

    reportRowUpdated({ id: 1, label: "after" });

    expect(screen.getByTestId("visible-row")).toHaveTextContent(
      "after at no location",
    );
  });

  it("leaves a different row alone after a refresh changed the rows", async () => {
    mockGetRows(
      rowsResult([{ id: 1, label: "before" }], null, ["id"]),
      rowsResult([{ id: 2, label: "someone else" }], null, ["id"]),
    );
    const view = renderDataTab();
    await screen.findByText("before at no location");
    await refresh(view, "someone else at no location");

    reportRowUpdated({ id: 1, label: "after" });

    expect(screen.getByTestId("visible-row")).toHaveTextContent(
      "someone else at no location",
    );
  });
});
