// Images of option items (docs/OPTION_RULES.md, "Bilder der Optionen"): every option is a product, so its image is the
// photo of that product (docs/PRODUKTFOTOS.md), set and removed with set_product_image_v1. This module is the pure part
// of Sortiment → Extras & Optionen: which products the options of the restaurant stand for, and the assignment of
// several image files at once by file name ("sumak-zwiebel.png" → the option "Sumak-Zwiebel"). A file is assigned only
// when its name matches exactly one option product; every other file is listed with the reason instead of guessing.

// The products the options of the given groups stand for, once each, in the order of the groups and their options.
export type OptionImageTarget = { productId: string; name: string };
export function optionImageTargets(
  groups: readonly { id: string }[],
  items: readonly { group_id: string; linked_product_id: string | null; sort_order?: number }[],
  products: readonly { id: string; name: string }[],
): OptionImageTarget[] {
  const byId = new Map(products.map(p => [p.id, p]));
  const seen = new Set<string>(), targets: OptionImageTarget[] = [];
  for (const g of groups) {
    const inGroup = items.filter(i => i.group_id === g.id && i.linked_product_id)
      .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
    for (const i of inGroup) {
      const p = byId.get(i.linked_product_id!);
      if (p && !seen.has(p.id)) { seen.add(p.id); targets.push({ productId: p.id, name: p.name }); }
    }
  }
  return targets;
}

// The ways a name may be written as a file name: lower case, words joined by "-", ß as "ss", accents dropped
// ("Jalapeño" → "jalapeno"), and umlauts either as ae/oe/ue ("Chili-Öl" → "chili-oel") or without the e ("chili-ol").
// A file name is compared without its extension; "_", spaces and dots count as "-".
const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue' };
function slug(text: string, umlauts: 'e' | 'plain') {
  let t = text.toLowerCase().replace(/ß/g, 'ss');
  if (umlauts === 'e') t = t.replace(/[äöü]/g, c => UMLAUTS[c]);
  return t.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}
export function optionNameKeys(name: string): string[] {
  return [...new Set([slug(name, 'e'), slug(name, 'plain')])].filter(Boolean);
}
export const fileNameKey = (fileName: string) => slug(fileName.replace(/\.[^./\\]*$/, ''), 'plain');
// The file name as the name of an option would be written: "Sumak-Zwiebel" for sumak-zwiebel.png.
export const suggestedFileName = (name: string) => `${optionNameKeys(name)[0] ?? 'bild'}.png`;

export type ImageFileMatch<F> = { file: F; productId: string; name: string };
export type ImageFileMiss<F> = { file: F; reason: string };
// Assigns each file to the one option product whose name it spells. Unassigned: no option of that name, several options
// of that name, another file for the same option, or not an image.
export function matchImageFiles<F extends { name: string; type: string }>(files: readonly F[], targets: readonly OptionImageTarget[]) {
  const byKey = new Map<string, OptionImageTarget[]>();
  for (const t of targets) for (const key of optionNameKeys(t.name)) {
    const list = byKey.get(key) ?? [];
    if (!list.some(x => x.productId === t.productId)) list.push(t);
    byKey.set(key, list);
  }
  const keyOf = (f: F) => fileNameKey(f.name);
  const isImage = (f: F) => !f.type || f.type.startsWith('image/');
  const wanted = new Map<string, number>();
  for (const f of files.filter(isImage)) {
    const found = byKey.get(keyOf(f));
    if (found?.length === 1) wanted.set(found[0].productId, (wanted.get(found[0].productId) ?? 0) + 1);
  }
  const matched: ImageFileMatch<F>[] = [], unmatched: ImageFileMiss<F>[] = [];
  for (const f of files) {
    const found = byKey.get(keyOf(f)) ?? [];
    if (!isImage(f)) unmatched.push({ file: f, reason: 'kein Bild' });
    else if (!found.length) unmatched.push({ file: f, reason: 'keine Option mit diesem Namen' });
    else if (found.length > 1) unmatched.push({ file: f, reason: `passt zu mehreren Optionen: ${found.map(t => t.name).join(', ')}` });
    else if ((wanted.get(found[0].productId) ?? 0) > 1) unmatched.push({ file: f, reason: `mehrere Dateien für „${found[0].name}“` });
    else matched.push({ file: f, productId: found[0].productId, name: found[0].name });
  }
  return { matched, unmatched };
}
