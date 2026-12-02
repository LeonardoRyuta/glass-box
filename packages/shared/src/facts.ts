/**
 * A fact is one value read from one recorded response at one JSON pointer.
 * The model can only cite facts; it never sees a number that is not here.
 * Verifiers re-read `pointer` from the evidence body to confirm `raw`.
 */
export interface Fact {
  id: string; // "f1"
  key: string; // stable machine key, e.g. "JUP.price_usd"
  label: string; // human text
  raw: string | number | boolean | null; // exactly as found in the JSON
  value: number | string | boolean | null; // parsed
  unit?: "usd" | "pct" | "count" | "score" | "bool" | "text";
  evidenceId: string;
  pointer: string; // RFC 6901 JSON pointer into the evidence body
}

export function readPointer(obj: any, pointer: string): any {
  if (pointer === "" || pointer === "/") return obj;
  return pointer
    .split("/")
    .slice(1)
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"))
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
