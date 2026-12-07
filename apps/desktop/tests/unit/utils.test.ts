import { describe, expect, it } from "vitest";
import { formatEstimatedRowCount } from "@/lib/utils";

describe("formatEstimatedRowCount", () => {
  it("returns null when there is no estimate", () => {
    expect(formatEstimatedRowCount(null)).toBeNull();
    expect(formatEstimatedRowCount(undefined)).toBeNull();
  });

  it("formats zero and large counts with locale grouping", () => {
    const format = new Intl.NumberFormat().format;

    expect(formatEstimatedRowCount(0)).toBe("0");
    expect(formatEstimatedRowCount(1234567)).toBe(format(1234567));
  });
});
