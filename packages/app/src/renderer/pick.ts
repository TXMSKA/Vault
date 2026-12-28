import type { PickOption } from "../shared/api.js";
/** The tallest the list gets in the pick card: five rows of 38 px and four gaps of 4 px; the card is as tall as its content, and from six keys on the list scrolls inside this height. */
export const PICK_LIST_HEIGHT = 206;
/** From this many keys on, the list scrolls and fades at the bottom, and the card has its search. */
export const PICK_ROWS = 6;
/** A text for comparing: without accents, in lower case. */
export const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
/** The keys whose title contains what was typed, in the order they came; nothing typed keeps all. */
export function matching(options: readonly PickOption[], query: string): PickOption[] {
  const wanted = fold(query.trim());
  return wanted ? options.filter(option => fold(option.label).includes(wanted)) : [...options];
}
export type PickDraw = {
  /** The keys are not read yet: the list is blank. */
  loading: boolean;
  /** Vault has no API keys: the empty message and Close, nothing else. */
  empty: boolean;
  /** The rows to draw, after the search. A search that matches nothing draws none and says nothing. */
  rows: PickOption[];
  /** The key chosen, even while the search hides its row. Nothing is chosen until the person chooses. */
  picked: PickOption | undefined;
  /** The chosen key is one the app is not yet allowed for: the card's line then says allowing adds the app to the key. */
  adds: boolean;
  /** Allow works only with a key chosen. */
  canAllow: boolean;
};
export function draw(options: readonly PickOption[] | null, pickedId: string | undefined, query: string): PickDraw {
  const picked = options?.find(option => option.id === pickedId);
  return { loading: options === null, empty: options?.length === 0, rows: options ? matching(options, query) : [], picked, adds: picked !== undefined && !picked.allowed, canAllow: picked !== undefined };
}
