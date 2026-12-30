jest.mock(
  "@react-native-async-storage/async-storage",
  () =>
    require("@react-native-async-storage/async-storage/jest"),
);

jest.mock(
  "react-native-worklets",
  () => require("react-native-worklets/lib/module/mock"),
);

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

if (typeof globalThis.URLSearchParams === "undefined") {
  globalThis.URLSearchParams = require("url").URLSearchParams;
}