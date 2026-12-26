import "@testing-library/jest-dom/vitest";

// jsdom lays nothing out, so it has no scrolling; the screens that scroll to something still call it.
// It returns a promise, as newer browsers do: an effect that returns that by accident then fails its test.
Element.prototype.scrollIntoView ??= (() => Promise.resolve()) as () => void;
