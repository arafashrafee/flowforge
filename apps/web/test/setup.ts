import "@testing-library/jest-dom/vitest";

// React 19 testing pragma — RTL renders through `act`.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
