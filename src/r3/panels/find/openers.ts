// Which open page shows a find. Pure: Node runs it directly (tools/r3-places.test.mjs).

export type Opener = { placeId: string; has: (findId: string) => boolean; open: (findId: string) => void };

export function createOpeners() {
  let list: Opener[] = [];
  return {
    /** Returns the function that takes it away again. */
    add(o: Opener): () => void {
      list = [...list, o];
      return () => { list = list.filter((x) => x !== o); };
    },
    /** The newest page that has it opens it. False = none does. */
    open(placeId: string, findId: string): boolean {
      const o = list.findLast((x) => x.placeId === placeId && x.has(findId));
      o?.open(findId);
      return !!o;
    },
  };
}
