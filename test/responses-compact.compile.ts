import type { CompactParams, CompactResponse, InputItem } from "../src/index.js";

type Assert<T extends true> = T;
type IsOptional<T, K extends keyof T> = {} extends Pick<T, K> ? true : false;
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type CompactionItem = Extract<CompactResponse["output"][number], { encrypted_content: string }>;

export type CompactModelIsRequired = Assert<
  IsOptional<CompactParams, "model"> extends false ? true : false
>;
export type CompactOutputIsInput = Assert<
  CompactResponse["output"] extends Array<InputItem> ? true : false
>;
export type CompactionItemHasLiteralType = Assert<Equals<CompactionItem["type"], "compaction">>;
export type CompactionItemExtractedByType = Assert<
  Equals<Extract<InputItem, { type: "compaction" }>, CompactionItem>
>;

export const compactExample = {
  model: "grok-released-after-this-sdk",
  input: [
    { type: "compaction", id: "cmp_1", encrypted_content: "enc_1" },
    { role: "user", content: [{ type: "input_image", image: new Blob(["png"]) }] },
  ],
} satisfies CompactParams;

// @ts-expect-error Compaction items only accept `type: "compaction"`.
export const invalidCompactionItem: InputItem = { type: "not_compaction", encrypted_content: "enc_1" };
