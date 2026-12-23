import { expect, it } from "vitest";
import { briefLengthRefusal, briefLongEnough, countWords } from "../../shared/brief-policy";

it("needs twelve words, however they are spaced", () => {
  const words = (n: number) => Array(n).fill("word").join(" \n\t ");
  expect([0, 1, 11, 12, 13].map((n) => briefLongEnough(words(n)))).toEqual([false, false, false, true, true]);
  expect(countWords("  one\ttwo \n three ")).toBe(3);
  expect(briefLengthRefusal(words(1))).toBe("Too short to break down: 1 word, and at least 12 are needed.");
  // Characters alone never pass: the older rule let 30 through.
  expect(briefLongEnough("x".repeat(200))).toBe(false);
  expect(briefLengthRefusal(words(12))).toBeNull();
});

it("counts briefs in scripts written without spaces", () => {
  const chinese = "这是一个小型展览，入口在左侧，中央放一个三米宽的平台，两侧各有一盏灯，观众从左向右走。";
  const japanese = "小さな展示室です。入口は左側にあり、中央に幅3メートルの台を置き、両側に照明を一つずつ配置します。";
  const thai = "ห้องจัดแสดงขนาดเล็กมีทางเข้าอยู่ด้านซ้ายและมีแท่นกว้างสามเมตรอยู่ตรงกลางพร้อมไฟสองดวง";
  for (const brief of [chinese, japanese, thai]) expect(briefLongEnough(brief), brief).toBe(true);
  for (const brief of ["一个展览", "展示室です。", "ห้องเล็ก"]) expect(briefLengthRefusal(brief), brief).toMatch(/Too short/);
  expect(countWords("舞台 stage 3 m")).toBe(4);
  expect(countWords("舞台，灯光。")).toBe(2);
  expect(countWords("a — b")).toBe(3); // unchanged where words are spaced
});
