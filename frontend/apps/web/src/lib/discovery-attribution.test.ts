import { afterEach, describe, expect, it } from "vitest";
import { discoveryItems } from "../../test-fixtures/discovery";
import {
  clearDiscoverySelection,
  consumeDiscoverySelection,
  discoveryDetailsHref,
} from "./discovery-attribution";

const item = discoveryItems[0];
const attribution = { token: "signed-context-kept-in-memory" };
const selectionFrom = (href: string) =>
  new URL(href, "http://web.test").searchParams.get("railSelection") ?? undefined;
afterEach(clearDiscoverySelection);

describe("details discovery attribution", () => {
  it("carries only an opaque selection ID in the URL and consumes the matching selection once", () => {
    const href = discoveryDetailsHref(item.id, attribution, 1000);
    expect(href).not.toContain(attribution.token);
    const selection = selectionFrom(href);
    expect(selection).toMatch(/^[a-f\d-]{36}$/);
    expect(consumeDiscoverySelection(selection, item.id, 1001)).toEqual(attribution);
    expect(consumeDiscoverySelection(selection, item.id, 1002)).toBeUndefined();
  });

  it("does not attribute another title, a direct visit, or an expired selection", () => {
    const wrongTitle = selectionFrom(discoveryDetailsHref(item.id, attribution, 1000));
    expect(consumeDiscoverySelection(wrongTitle, discoveryItems[1].id, 1001)).toBeUndefined();
    discoveryDetailsHref(item.id, attribution, 1000);
    expect(consumeDiscoverySelection(undefined, item.id, 1001)).toBeUndefined();
    const expired = selectionFrom(discoveryDetailsHref(item.id, attribution, 1000));
    expect(consumeDiscoverySelection(expired, item.id, 1000 + 30 * 60 * 1000)).toBeUndefined();
  });

  it("clears previous context for an unrelated play or another details selection", () => {
    const old = selectionFrom(discoveryDetailsHref(item.id, attribution, 1000));
    clearDiscoverySelection();
    expect(consumeDiscoverySelection(old, item.id, 1001)).toBeUndefined();
    const previous = selectionFrom(discoveryDetailsHref(item.id, attribution, 1000));
    expect(discoveryDetailsHref(discoveryItems[1].id)).toBe(`/media/${discoveryItems[1].id}`);
    expect(consumeDiscoverySelection(previous, item.id, 1001)).toBeUndefined();
  });
});
