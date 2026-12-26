import "@testing-library/jest-dom/vitest";

// jsdom lays nothing out, so it has no scrolling; the screens that scroll to something still call it.
Element.prototype.scrollIntoView ??= () => {};
