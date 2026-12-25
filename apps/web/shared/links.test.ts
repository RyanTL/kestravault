import { describe, expect, it } from "vitest";
import { embedOf, isVideo, shortAddress, webAddress } from "./links.ts";

const src = (url: string) => embedOf(url)?.src ?? null;

describe("what a link can be shown as", () => {
  it("finds the address made for a frame", () => {
    expect(src("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1m5s")).toBe("https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?rel=0&start=65");
    expect(src("https://youtu.be/jNQXAC9IVRw?si=abc")).toBe("https://www.youtube-nocookie.com/embed/jNQXAC9IVRw?rel=0");
    expect(embedOf("https://www.youtube.com/shorts/jNQXAC9IVRw")?.ratio).toBeLessThan(1);
    expect(src("https://vimeo.com/76979871")).toBe("https://player.vimeo.com/video/76979871");
    expect(src("https://vimeo.com/76979871/0a1b2c3d4e")).toBe("https://player.vimeo.com/video/76979871?h=0a1b2c3d4e");
    expect(src("https://www.loom.com/share/abc123?sid=1")).toBe("https://www.loom.com/embed/abc123");
    expect(src("https://www.figma.com/file/KEY/Name?node-id=1-2")).toBe("https://embed.figma.com/design/KEY/Name?node-id=1-2&embed-host=kestra");
    expect(src("https://www.google.com/maps/place/Mount+Royal/@45.5,-73.6,14.2z/data=!3m1")).toBe("https://maps.google.com/maps?q=Mount+Royal&output=embed&ll=45.5%2C-73.6&z=14");
    expect(src("https://docs.google.com/document/d/ID/edit#heading=h.1")).toBe("https://docs.google.com/document/d/ID/preview");
    expect(src("https://docs.google.com/forms/d/e/FID/viewform")).toBe("https://docs.google.com/forms/d/e/FID/viewform?embedded=true");
    expect(src("https://drive.google.com/file/d/ID/view?usp=sharing")).toBe("https://drive.google.com/file/d/ID/preview");
    expect(src("https://x.com/jack/status/20")).toBe("https://platform.twitter.com/embed/Tweet.html?dnt=true&id=20");
    expect(src("https://open.spotify.com/intl-fr/track/abc")).toBe("https://open.spotify.com/embed/track/abc");
    expect(src("https://codepen.io/ana/pen/xyz")).toBe("https://codepen.io/ana/embed/xyz?default-tab=result");
    expect(src("https://miro.com/app/board/uXj=/")).toBe("https://miro.com/app/live-embed/uXj=/");
  });

  it("knows no other site, and isn't fooled by a name that looks like one", () => {
    for (const url of [
      "https://example.com/watch?v=jNQXAC9IVRw",
      "https://youtube.com.evil.test/watch?v=jNQXAC9IVRw",
      "https://www.youtube.com/@channel",
      "https://www.youtube.com/watch?v=\"><script>",
      "https://user@www.youtube.com/watch?v=jNQXAC9IVRw",
      "https://www.google.com/search?q=maps",
      "https://x.com/jack",
      "javascript:alert(1)",
      "https://www.google.com/maps/place/%E0%A4%A",
    ])
      expect(src(url), url).toBeNull();
  });

  it("tells a video from the rest", () => {
    expect(isVideo(embedOf("https://youtu.be/jNQXAC9IVRw"))).toBe(true);
    expect(isVideo(embedOf("https://docs.google.com/presentation/d/ID/edit"))).toBe(false);
    expect(isVideo(null)).toBe(false);
  });

  it("reads an address and nothing else", () => {
    expect(webAddress(" https://a.test/b ")).toBe("https://a.test/b");
    for (const no of ["see https://a.test", "a.test", "ftp://a.test", "https://", 'https://a.test/"x']) expect(webAddress(no), no).toBeNull();
    expect(shortAddress("https://www.a.test/b/")).toBe("a.test/b");
  });
});
