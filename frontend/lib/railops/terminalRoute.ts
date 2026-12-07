import throat from "./upstream/throat.n6.json";

// R1 is the through route with SW1 normal. Its elements are all tangent.
export const route = throat.routes.find(entry => entry.id === "R1")!;
