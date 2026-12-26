import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureApi } from "../lib/api";
import { appState, json, mockApi, renderWithApp, report, TOKEN } from "../test-utils";
import { Configure } from "./Configure";

let fetchMock: ReturnType<typeof mockApi>;
beforeEach(() => {
  vi.stubGlobal("scrollTo", () => {}); // the router scrolls after navigating; jsdom can't
  fetchMock = mockApi({ "POST /api/conversions": json({ id: "f".repeat(32) }, 201) });
  configureApi(TOKEN, () => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

function open(requiresOptIn = false) {
  renderWithApp(<Configure />, appState({ report: report({ requires_opt_in: requiresOptIn }) }));
  return {
    name: screen.getByLabelText("Target model name") as HTMLInputElement,
    length: screen.getByLabelText("Max sequence length") as HTMLInputElement,
    starts: () => screen.getAllByRole("button", { name: /Start conversion/ }) as HTMLButtonElement[],
  };
}
const sent = () => JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));

describe("Configure: what Start allows (issue #26)", () => {
  it("needs the custom-code opt-in ticked, and then sends it", async () => {
    const { starts } = open(true);
    starts().forEach((b) => expect(b).toBeDisabled());
    fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed the code/ }));
    starts().forEach((b) => expect(b).toBeEnabled());
    fireEvent.click(starts()[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent().trust_remote_code).toBe(true);
    await waitFor(() => expect(window.location.pathname).toBe(`/jobs/${"f".repeat(32)}`));
  });

  it("never asks for or sends the opt-in when the model has no custom code", async () => {
    const { starts } = open(false);
    expect(screen.queryByRole("checkbox", { name: /I reviewed the code/ })).toBeNull();
    fireEvent.click(starts()[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent().trust_remote_code).toBe(false);
  });

  it.each([["1BAD"], ["HAS!MARK"], [""], ["A".repeat(129)]])("refuses the target name %j", (bad) => {
    const { name, starts } = open();
    fireEvent.change(name, { target: { value: bad } });
    starts().forEach((b) => expect(b).toBeDisabled());
    expect(screen.getByText(/Start with a letter/)).toBeInTheDocument();
  });

  it("uppercases what is typed and accepts Oracle identifier characters", () => {
    const { name, starts } = open();
    fireEvent.change(name, { target: { value: "my_model$1#" } });
    expect(name.value).toBe("MY_MODEL$1#");
    starts().forEach((b) => expect(b).toBeEnabled());
  });

  it.each([["0"], ["8193"], ["12a"], [""], ["-5"]])("refuses the max sequence length %j", (bad) => {
    const { length, starts } = open();
    fireEvent.change(length, { target: { value: bad } });
    starts().forEach((b) => expect(b).toBeDisabled());
    expect(screen.getByText("Enter a whole number from 1 to 8192.")).toBeInTheDocument();
  });

  it("turns a model's own spelling into a name Oracle can take, keeping the cursor", () => {
    const { name } = open();
    fireEvent.change(name, { target: { value: "all-MiniLM-L12.v2 test", selectionStart: 4, selectionEnd: 4 } });
    expect(name).toHaveValue("ALL_MINILM_L12_V2_TEST");
    expect(name.selectionStart).toBe(4);
    expect(screen.queryByText(/Use uppercase letters/)).toBeNull();
  });

  it("accepts lengths at both limits and sends them as numbers", async () => {
    const { length, starts } = open();
    fireEvent.change(length, { target: { value: "1" } });
    starts().forEach((b) => expect(b).toBeEnabled());
    fireEvent.change(length, { target: { value: "8192" } });
    fireEvent.click(starts()[0]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent().max_sequence_length).toBe(8192);
  });
});
