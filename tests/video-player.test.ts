import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("react-player 3 takes the video link in `src` (a major-version change from `url`)", () => {
  const pkg = JSON.parse(read("../node_modules/react-player/package.json"));
  assert.ok(Number(pkg.version.split(".")[0]) >= 3, `installed ${pkg.version}`);
  const types = read("../node_modules/react-player/dist/types.d.ts");
  assert.match(types, /interface PreviewProps \{[^}]*src\?: string/s, "the library exposes src");
  assert.doesNotMatch(types, /\burl\?: string/, "and has no url prop, so passing url does nothing");
});

test("the lesson page gives the player its link as `src`, never `url`, and does not hide prop errors behind `any`", () => {
  const src = read("../src/components/LessonViewer.tsx");
  assert.match(src, /<Player[\s\S]*?src=\{currentLesson\.videoUrl\}/, "Player receives src");
  assert.doesNotMatch(src, /<Player[^>]*\burl=/, "no url prop on Player");
  assert.doesNotMatch(src, /ReactPlayer as any/, "the player is typed, so a wrong prop is a compile error");
});

test("a video that cannot play shows a way to open it instead of a blank box", () => {
  const src = read("../src/components/LessonViewer.tsx");
  assert.match(src, /onError=\{\(\) => setPlayerError\(true\)\}/);
  assert.match(src, /data-testid="video-error"/);
  assert.match(src, /Watch it on YouTube/);
});
