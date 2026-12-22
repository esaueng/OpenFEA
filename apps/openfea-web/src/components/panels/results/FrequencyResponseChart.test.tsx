// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { frequencyResponse } from "../../../newAnalysisFixtures";
import { FrequencyResponseChart } from "./FrequencyResponseChart";

afterEach(cleanup);

test("goes back to the peak when a new sweep has fewer points than the one being read", () => {
  // The chart read a point that was no longer there, and the whole app stopped.
  const { rerender } = render(<FrequencyResponseChart response={frequencyResponse} />);
  const reading = () => screen.getByRole("status").textContent;
  fireEvent.keyDown(screen.getByRole("slider"), { key: "End" });
  expect(reading()).toMatch(/ at 600.Hz$/);
  const count = frequencyResponse.frequenciesHz.length - 7;
  rerender(<FrequencyResponseChart response={{
    ...frequencyResponse,
    frequenciesHz: frequencyResponse.frequenciesHz.slice(0, count),
    displacementAmplitudes: frequencyResponse.displacementAmplitudes.slice(0, count)
  }} />);
  expect(reading()).toMatch(/^Peak .* at 120.Hz$/);
});
