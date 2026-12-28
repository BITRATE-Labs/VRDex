import schemaModule from "../../convex/schema";

export const schema =
  (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
