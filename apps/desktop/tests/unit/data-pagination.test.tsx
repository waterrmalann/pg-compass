import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DataPagination } from "@/components/workspace/table-viewer/data-pagination";

function renderPagination(
  overrides: Partial<Parameters<typeof DataPagination>[0]> = {},
) {
  const onPageChange = vi.fn();
  const onPageSizeChange = vi.fn();
  render(
    <DataPagination
      page={1}
      pageSize={50}
      totalCount={120}
      onPageChange={onPageChange}
      onPageSizeChange={onPageSizeChange}
      {...overrides}
    />,
  );
  return { onPageChange, onPageSizeChange };
}

function button(name: string) {
  return screen.getByRole("button", { name });
}

describe("DataPagination", () => {
  it("shows the row range and page count for the first page", () => {
    renderPagination();
    expect(screen.getByText("1–50 of 120")).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(button("First page")).toBeDisabled();
    expect(button("Previous page")).toBeDisabled();
    expect(button("Next page")).toBeEnabled();
    expect(button("Last page")).toBeEnabled();
  });

  it("clamps the range on the last, partial page", () => {
    renderPagination({ page: 3 });
    expect(screen.getByText("101–120 of 120")).toBeInTheDocument();
    expect(screen.getByText("3 / 3")).toBeInTheDocument();
    expect(button("Next page")).toBeDisabled();
    expect(button("Last page")).toBeDisabled();
    expect(button("Previous page")).toBeEnabled();
  });

  it("requests the neighbouring, first and last pages", async () => {
    const user = userEvent.setup();
    const { onPageChange } = renderPagination({ page: 2 });

    await user.click(button("Next page"));
    await user.click(button("Previous page"));
    await user.click(button("First page"));
    await user.click(button("Last page"));

    expect(onPageChange.mock.calls).toEqual([[3], [1], [1], [3]]);
  });

  it("reports a new page size from the selector", async () => {
    const user = userEvent.setup();
    const { onPageSizeChange } = renderPagination();
    const select = screen.getByRole("combobox");
    expect(select).toHaveValue("50");
    expect(
      Array.from((select as HTMLSelectElement).options, (o) => o.value),
    ).toEqual(["25", "50", "75", "100"]);

    await user.selectOptions(select, "100");
    expect(onPageSizeChange).toHaveBeenCalledWith(100);
  });

  it("shows an empty result as one page with nothing to navigate", () => {
    renderPagination({ totalCount: 0 });
    expect(screen.getByText("0–0 of 0")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    for (const name of [
      "First page",
      "Previous page",
      "Next page",
      "Last page",
    ]) {
      expect(button(name)).toBeDisabled();
    }
  });

  it("disables every control while disabled", () => {
    renderPagination({ page: 2, disabled: true });
    for (const name of [
      "First page",
      "Previous page",
      "Next page",
      "Last page",
    ]) {
      expect(button(name)).toBeDisabled();
    }
    expect(screen.getByRole("combobox")).toBeDisabled();
  });

  it("formats large counts with digit grouping", () => {
    renderPagination({ page: 2, pageSize: 100, totalCount: 1_234_567 });
    expect(
      screen.getByText(
        `${(101).toLocaleString()}–${(200).toLocaleString()} of ${(1_234_567).toLocaleString()}`,
      ),
    ).toBeInTheDocument();
  });
});
