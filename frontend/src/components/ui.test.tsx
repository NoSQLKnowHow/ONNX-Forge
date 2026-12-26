import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Login } from "../screens/Login";
import { Callout, Help, JobChip, Segmented, Toggle, VerdictChip } from "./ui";

describe("verdict and job chips", () => {
  it("labels each verdict", () => {
    const { rerender } = render(<VerdictChip verdict="eligible" />);
    expect(screen.getByText("Eligible")).toBeInTheDocument();
    rerender(<VerdictChip verdict="eligible_with_warnings" />);
    expect(screen.getByText("Eligible, review")).toBeInTheDocument();
    rerender(<VerdictChip verdict="not_eligible" />);
    expect(screen.getByText("Not eligible")).toBeInTheDocument();
  });
  it("says the bundle was removed instead of completed when the bundle is gone", () => {
    render(<JobChip status="completed" evicted />);
    expect(screen.getByText("Bundle removed")).toBeInTheDocument();
  });
});

describe("segmented control", () => {
  it("is a radio group, marks the active option and reports changes", () => {
    const onChange = vi.fn();
    render(<Segmented label="Quantization" value="none" onChange={onChange} options={[{ value: "none", label: "None", rec: true }, { value: "int8", label: "Int8" }]} />);
    expect(screen.getByRole("radiogroup", { name: "Quantization" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /None/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Rec")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Int8" }));
    expect(onChange).toHaveBeenCalledWith("int8");
  });
  it("does not fire for a disabled option", () => {
    const onChange = vi.fn();
    render(<Segmented label="x" value="a" onChange={onChange} options={[{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }]} />);
    fireEvent.click(screen.getByRole("radio", { name: "B" }));
    expect(onChange).not.toHaveBeenCalled();
  });
  it("moves with the arrow keys, wraps around, and skips a disabled option", () => {
    const onChange = vi.fn();
    render(<Segmented label="x" value="a" onChange={onChange} options={[{ value: "a", label: "A" }, { value: "b", label: "B", disabled: true }, { value: "c", label: "C" }]} />);
    expect(screen.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([0, -1, -1]); // one Tab stop
    fireEvent.keyDown(screen.getByRole("radio", { name: "A" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("c");
    expect(screen.getByRole("radio", { name: "C" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("radio", { name: "C" }), { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith("a");
  });
});

describe("toggle", () => {
  it("is an accessible switch", () => {
    const onChange = vi.fn();
    render(<Toggle on={false} onChange={onChange} label="Allow database import" />);
    const sw = screen.getByRole("switch", { name: "Allow database import" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("help tooltip", () => {
  it("is keyboard focusable and exposes its text and link safely", () => {
    render(<Help label="Pooling"><p>Mean is fixed.</p><a href="https://docs.oracle.com/x" target="_blank" rel="noopener noreferrer">docs</a></Help>);
    const trigger = screen.getByText("Pooling").closest(".help");
    expect(trigger).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Mean is fixed.");
    const link = screen.getByRole("link", { name: "docs" });
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});

describe("callout", () => {
  it("announces errors as alerts", () => {
    render(<Callout kind="danger" title="Oops">bad</Callout>);
    expect(screen.getByRole("alert")).toHaveTextContent("Oops");
  });
});

describe("login", () => {
  it("submits a trimmed token and never shows it as text", () => {
    const onSubmit = vi.fn();
    render(<Login error={null} onSubmit={onSubmit} />);
    const input = screen.getByLabelText("Access token");
    expect(input).toHaveAttribute("type", "password");
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    fireEvent.change(input, { target: { value: "  abc123  " } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onSubmit).toHaveBeenCalledWith("abc123");
  });
  it("shows the error under the heading it is given", () => {
    render(<Login error={{ title: "That token was not accepted", message: "The access token was not accepted." }} onSubmit={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent("That token was not accepted");
    expect(screen.getByRole("alert")).toHaveTextContent("The access token was not accepted.");
  });
  it("shows the command that prints the sign-in link", () => {
    render(<Login error={null} onSubmit={() => {}} />);
    // The same command the server prints at startup (backend/onnx_forge/__main__.py, LINK_COMMAND).
    expect(screen.getByText("podman compose exec onnx-forge python -m onnx_forge link")).toBeInTheDocument();
  });
});
