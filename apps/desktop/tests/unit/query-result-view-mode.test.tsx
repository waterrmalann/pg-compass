import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryTab } from "@/components/workspace/table-viewer/query-tab";

vi.mock("@/hooks/use-workspace", () => ({
  useWorkspace: () => ({ schemaCache: {} }),
}));

vi.mock("@/hooks/use-density", () => ({
  useDensity: () => "compact",
}));

vi.mock("@/components/sql-editor/sql-editor", () => ({
  SqlEditor: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (value: string) => void;
  }) => (
    <textarea
      aria-label="SQL"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

vi.mock("@/components/workspace/export-dropdown", () => ({
  ExportDropdown: () => null,
}));

const COLUMNS = [
  { name: "id", dataTypeId: 23, dataType: "int4" },
  { name: "email", dataTypeId: 25, dataType: "text" },
];

function rowsFor(page: number, pageSize: number) {
  const first = (page - 1) * pageSize + 1;
  return Array.from({ length: 2 }, (_, index) => ({
    id: first + index,
    email: `user${String(first + index)}@example.com`,
  }));
}

function renderQueryTab() {
  return render(
    <TooltipProvider>
      <QueryTab connectionId="conn-1" schema="app" table="users" />
    </TooltipProvider>,
  );
}

describe("QueryTab result view mode", () => {
  beforeEach(() => {
    Object.assign(window, {
      tableDataApi: {
        executeQuery: vi.fn(
          async (params: { page: number; pageSize: number }) => ({
            success: true,
            data: {
              columns: COLUMNS,
              rows: rowsFor(params.page, params.pageSize),
              totalCount: 120,
              primaryKey: null,
            },
          }),
        ),
        cancelQuery: vi.fn(),
      },
    });
  });

  it("shows results as a grid by default and switches to cards and back", async () => {
    const user = userEvent.setup();
    renderQueryTab();
    await user.click(screen.getByRole("button", { name: "Run query" }));
    await screen.findByText("user1@example.com");

    const tableToggle = screen.getByRole("button", { name: "Table view" });
    const cardToggle = screen.getByRole("button", { name: "Card view" });
    expect(tableToggle).toHaveAttribute("aria-pressed", "true");
    expect(cardToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText("Document 1")).toBeNull();

    await user.click(cardToggle);
    expect(cardToggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("Document 1")).toBeInTheDocument();
    expect(screen.getByText("Document 2")).toBeInTheDocument();
    expect(screen.getByText("user2@example.com")).toBeInTheDocument();

    await user.click(tableToggle);
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.queryByText("Document 1")).toBeNull();
  });

  it("keeps the card view while paging without re-running in another mode", async () => {
    const user = userEvent.setup();
    renderQueryTab();
    await user.click(screen.getByRole("button", { name: "Run query" }));
    await screen.findByText("user1@example.com");

    await user.click(screen.getByRole("button", { name: "Card view" }));
    await user.click(screen.getByRole("button", { name: "Next page" }));

    await screen.findByText("user51@example.com");
    expect(screen.getByText("Document 1")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText("2 / 3")).toBeInTheDocument();
    expect(window.tableDataApi.executeQuery).toHaveBeenCalledTimes(2);
  });

  it("shows no view toggle before a query has run", () => {
    renderQueryTab();
    expect(screen.queryByRole("button", { name: "Card view" })).toBeNull();
    expect(
      screen.getByText("Write a query and press Run query to see results."),
    ).toBeInTheDocument();
  });

  it("disables paging while the next page loads", async () => {
    const user = userEvent.setup();
    let resolveNext: (() => void) | undefined;
    vi.mocked(window.tableDataApi.executeQuery).mockImplementation(
      async (params) => {
        if (params.page > 1) {
          await new Promise<void>((resolve) => {
            resolveNext = resolve;
          });
        }
        return {
          success: true,
          data: {
            columns: COLUMNS,
            rows: rowsFor(params.page, params.pageSize),
            totalCount: 120,
            primaryKey: null,
          },
        };
      },
    );
    renderQueryTab();
    await user.click(screen.getByRole("button", { name: "Run query" }));
    await screen.findByText("user1@example.com");

    await user.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled(),
    );
    expect(screen.getByRole("combobox")).toBeDisabled();

    resolveNext?.();
    await screen.findByText("user51@example.com");
    expect(screen.getByRole("button", { name: "Next page" })).toBeEnabled();
  });
});
