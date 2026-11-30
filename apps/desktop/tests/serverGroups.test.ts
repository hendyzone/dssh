import { expect, it } from "vitest";
import { renameFolderPath, renameFolderPaths } from "../src/lib/serverGroups";

it("renames the exact folder and nested paths, keeping similarly named siblings", () => {
  const from = "父/原";
  const to = "父/新";
  expect(renameFolderPath(from, from, to)).toBe(to);
  expect(renameFolderPath(" 父 // 原 / 子 / 孙 ", from, to)).toBe("父/新/子/孙");
  expect(renameFolderPath("父/原有/子", from, to)).toBe("父/原有/子");
  expect(renameFolderPath("其他/原", from, to)).toBe("其他/原");
  expect(renameFolderPath("", from, to)).toBe("");
});

it("moves remembered paths and discards stale state for the available destination", () => {
  expect(renameFolderPaths(["原/子", "新/旧记录", "其他", "原/子"], "原", "新"))
    .toEqual(["新/子", "其他"]);
});
