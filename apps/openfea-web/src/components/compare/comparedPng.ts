import { outOfRangeKey, resultColorForValue } from "../../resultColorScale";
import { formatResultValue } from "../../resultFields";
import type { ShownComparison } from "../../state/readComparison";
import { displayUnitText } from "../../unitDisplay";
import { resultLegendTicks, resultLegendTitle } from "../viewer/legend/legendMath";
import { SCENE_COLORS } from "../viewer/sceneColors";
import { originOf } from "./comparedView";

const { ground, text, muted } = SCENE_COLORS.light;
const PICTURE_HEIGHT = 900;
const MIN_PANEL = 640;
const EDGE = 32;
const SCALE_WIDTH = 520;

/** One image of both pictures at the same height, each under its name and figures, over the scale they share. */
export async function comparedPng(shown: ShownComparison, pictures: ReadonlyArray<string | null>): Promise<string> {
  await document.fonts?.ready;
  const images = await Promise.all(pictures.map((picture) => (picture ? loaded(picture) : null)));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  const { fontFamily } = getComputedStyle(document.body);
  const font = (size: number, weight = 400) => { context.font = `${weight} ${size}px ${fontFamily}`; };
  const sides = [shown.left, shown.right].map(({ name, caseName, own, figures, under, noPicture }, index) => {
    const image = images[index];
    const words = [[caseName, own, ...figures.map(({ id, text: figure }) => (id === "safety_factor" && under ? `${figure} ${under}` : figure))].filter(Boolean).join(", "), image ? "" : noPicture ?? ""].map(displayUnitText);
    font(24);
    const width = image ? image.width * PICTURE_HEIGHT / image.height : 0;
    return { name, words, image, width, panel: Math.ceil(Math.max(MIN_PANEL, width, ...words.map((line) => context.measureText(line).width))) };
  });
  canvas.width = sides.reduce((sum, { panel }) => sum + panel + 2 * EDGE, 0);
  canvas.height = PICTURE_HEIGHT + 290;
  context.fillStyle = ground;
  context.fillRect(0, 0, canvas.width, canvas.height);

  const write = (line: string, x: number, y: number, size: number, { weight = 400, color = text, align = "left" as CanvasTextAlign } = {}) => {
    font(size, weight);
    [context.fillStyle, context.textAlign] = [color, align];
    context.fillText(line, x, y);
  };
  let left = EDGE;
  for (const { name, words: [figures, missing], image, width, panel } of sides) {
    write(name, left, 48, 32, { weight: 600 });
    write(figures!, left, 86, 24, { color: muted });
    if (image) context.drawImage(image, left + (panel - width) / 2, 112, width, PICTURE_HEIGHT);
    else write(missing!, left, 160, 24);
    left += panel + 2 * EDGE;
  }
  context.fillStyle = muted;
  context.fillRect(sides[0]!.panel + 2 * EDGE, 16, 1, PICTURE_HEIGHT + 96);

  const { scale, mode } = shown;
  const top = PICTURE_HEIGHT + 170;
  const units = [shown.left.picture, shown.right.picture].flatMap((picture) => picture?.fields.find(({ type }) => type === mode)?.units ?? [])[0];
  write([resultLegendTitle(mode, "von_mises"), units].filter(Boolean).map((part) => displayUnitText(part!)).join(", "), EDGE, top - 20, 24, { weight: 600 });
  for (let x = 0; x < SCALE_WIDTH; x += 1) {
    context.fillStyle = resultColorForValue(scale.min + (scale.max - scale.min) * (x + 0.5) / SCALE_WIDTH, scale);
    context.fillRect(EDGE + x, top, 1, 20);
  }
  for (const { position, label } of resultLegendTicks(scale)) write(label, EDGE + position * SCALE_WIDTH, top + 48, 20, { align: position === 0 ? "left" : position === 1 ? "right" : "center" });
  const beside = 2 * EDGE + SCALE_WIDTH;
  write(originOf(shown), beside, top + 18, 22, { color: muted });
  const { above } = outOfRangeKey(scale);
  if (above) {
    context.fillStyle = above;
    context.fillRect(beside, top + 34, 28, 14);
    write(`Above ${formatResultValue(scale.max)}, not judged`, beside + 40, top + 48, 22, { color: muted });
  }
  return canvas.toDataURL("image/png");
}

function loaded(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The picture of one side could not be read."));
    image.src = source;
  });
}
